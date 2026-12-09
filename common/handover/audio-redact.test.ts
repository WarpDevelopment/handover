import assert from "node:assert/strict";
import test from "node:test";

import { encodeWav16, mergeSpans, renderSilencedWav, silenceSpans, spansInSegment } from "./audio-redact";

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

test("silenceSpans zeroes exactly the samples in each span and clamps to the buffer", () => {
  const s = new Float32Array(10).fill(1); // 10 samples at 1 kHz = 10 ms
  silenceSpans(s, 1000, [
    { start: 2, end: 4 },
    { start: 8, end: 50 },
  ]);
  assert.deepEqual([...s], [1, 1, 0, 0, 1, 1, 1, 1, 0, 0]);
});

test("encodeWav16 writes a mono 16-bit PCM header and clamped little-endian samples", () => {
  const wav = Buffer.from(encodeWav16(new Float32Array([0, 1, -1, 2, -0.5]), 16000));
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

test("renderSilencedWav silences before it encodes", async () => {
  const wav = Buffer.from(await renderSilencedWav(async () => new Float32Array(16000).fill(0.5), [{ start: 500, end: 1000 }]));
  assert.notEqual(wav.readInt16LE(44 + 7999 * 2), 0);
  assert.equal(wav.readInt16LE(44 + 8000 * 2), 0);
  assert.equal(wav.readInt16LE(44 + 15999 * 2), 0);
});
