import assert from "node:assert/strict";
import test from "node:test";

import {
  AUDIO_LENGTH_TOLERANCE_MS,
  SilencedWavWriter,
  mergeSpans,
  renderSilencedWav,
  spansInSegment,
  type DecodeInto,
} from "./audio-redact";

test("mergeSpans sorts, drops empty spans and joins overlapping or touching ones", () => {
  assert.deepEqual(
    mergeSpans([
      { start: 50, end: 60 },
      { start: 5, end: 5 },
      { start: 0, end: 10 },
      { start: 10, end: 20 },
      { start: 55, end: 70 },
    ]),
    [
      { start: 0, end: 20 },
      { start: 50, end: 70 },
    ],
  );
});

test("spansInSegment clips to the segment and moves to segment time", () => {
  const spans = [
    { start: 0, end: 1500 },
    { start: 4000, end: 6000 },
    { start: 9000, end: 12000 },
  ];
  assert.deepEqual(spansInSegment(spans, 1000, 10000), [
    { start: 0, end: 500 },
    { start: 3000, end: 5000 },
    { start: 8000, end: 9000 },
  ]);
  assert.deepEqual(spansInSegment(spans, 20000, 30000), []);
});

/** A decoder stand-in that delivers `samples` in chunks of `chunk`, the way decode.ts does. */
function decodeFrom(samples: Float32Array, chunk = samples.length): DecodeInto {
  return async (sink) => {
    sink.begin(samples.length);
    for (let offset = 0; offset < samples.length; offset += chunk) {
      sink.chunk(offset, samples.subarray(offset, offset + chunk));
    }
  };
}

const ms = (n: number) => (n * 16000) / 1000;

test("the WAV writer writes a mono 16-bit PCM header and clamped little-endian samples", () => {
  const writer = new SilencedWavWriter([], 0);
  writer.begin(5);
  writer.chunk(0, new Float32Array([0, 1, -1, 2, -0.5]));
  const wav = Buffer.from(writer.finish());
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(4), 36 + 10);
  assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(28), 32000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString("ascii", 36, 40), "data");
  assert.equal(wav.readUInt32LE(40), 10);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => wav.readInt16LE(44 + i * 2)), [0, 32767, -32768, 32767, -16384]);
});

test("the WAV writer silences exactly the samples in each span, across chunk edges, clamped to the audio", () => {
  // 10 ms of audio = 160 samples, sent in chunks of 50; spans 2-4 ms and 8-50 ms.
  const writer = new SilencedWavWriter([{ start: 2, end: 4 }, { start: 8, end: 50 }], 10);
  writer.begin(160);
  const all = new Float32Array(160).fill(0.5);
  for (let offset = 0; offset < 160; offset += 50) writer.chunk(offset, all.subarray(offset, offset + 50));
  const wav = Buffer.from(writer.finish());
  const silent = Array.from({ length: 160 }, (_u, i) => wav.readInt16LE(44 + i * 2) === 0);
  const expected = Array.from({ length: 160 }, (_u, i) => (i >= ms(2) && i < ms(4)) || i >= ms(8));
  assert.deepEqual(silent, expected);
  assert.equal(wav.length, 44 + 160 * 2, "nothing is written past the audio");
});

test("the WAV writer refuses a decoded length that does not match the segment, before it holds any audio", () => {
  // 10 s decoded for a segment that lasted 12 s: a lost chunk would move later speech earlier,
  // so the silence would land after the speech it must hide.
  assert.throws(() => new SilencedWavWriter([], 12_000).begin(ms(10_000)), /10000 ms of audio.*12000 ms/);
  assert.throws(() => new SilencedWavWriter([], 8_000).begin(ms(10_000)), /10000 ms of audio.*8000 ms/);
  new SilencedWavWriter([], 10_000 + AUDIO_LENGTH_TOLERANCE_MS).begin(ms(10_000));
  new SilencedWavWriter([], 10_000 - AUDIO_LENGTH_TOLERANCE_MS).begin(ms(10_000));
  assert.equal(AUDIO_LENGTH_TOLERANCE_MS, 500);
});

test("the WAV writer fails when a chunk falls outside the audio or not every sample arrived", () => {
  const writer = new SilencedWavWriter([], 0);
  writer.begin(10);
  assert.throws(() => writer.chunk(8, new Float32Array(5)), /outside/);
  writer.chunk(0, new Float32Array(5));
  assert.throws(() => writer.finish(), /5 of 10 samples/);
});

test("renderSilencedWav silences the audio a chunked decoder delivers", async () => {
  const wav = Buffer.from(
    await renderSilencedWav(decodeFrom(new Float32Array(16000).fill(0.5), 4096), [{ start: 500, end: 1000 }], 1000),
  );
  assert.notEqual(wav.readInt16LE(44 + 7999 * 2), 0);
  assert.equal(wav.readInt16LE(44 + 8000 * 2), 0);
  assert.equal(wav.readInt16LE(44 + 15999 * 2), 0);
});

test("renderSilencedWav fails closed when the decoded audio is shorter or longer than the segment", async () => {
  const tenSeconds = decodeFrom(new Float32Array(ms(10_000)).fill(0.5));
  await assert.rejects(renderSilencedWav(tenSeconds, [], 12_000), /10000 ms of audio.*12000 ms/);
  await assert.rejects(renderSilencedWav(tenSeconds, [], 8_000), /10000 ms of audio.*8000 ms/);
});
