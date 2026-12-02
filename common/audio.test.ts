import assert from "node:assert/strict";
import test from "node:test";

import {
  AUDIO_MANIFEST_VERSION,
  alignAudioSegmentsToVideo,
  isAudioManifestV2,
  readAudioNarrationLanguage,
  readAudioSources,
  type AudioSegment,
} from "./audio";

test("segmented audio manifests are distinguished from legacy metadata", () => {
  assert.equal(
    isAudioManifestV2({
      version: AUDIO_MANIFEST_VERSION,
      segments: [],
    }),
    true,
  );
  assert.equal(
    isAudioManifestV2({
      file: "audio.webm",
      startEpoch: 100,
      stopEpoch: 200,
      durationMs: 100,
      bytes: 12,
    }),
    false,
  );
});

test("audio segments retain signed offsets against the real video start", () => {
  const segment: AudioSegment = {
    file: "audio/segment-0001.webm",
    startEpoch: 950.4,
    stopEpoch: 1_250.6,
    durationMs: 300.2,
    sessionStartMs: 150,
    sessionEndMs: 450,
    videoStartMs: null,
    videoEndMs: null,
    bytes: 40,
  };
  const [aligned] = alignAudioSegmentsToVideo([segment], 1_000.2);
  assert.equal(aligned.videoStartMs, -50);
  assert.equal(aligned.videoEndMs, 250);
  assert.equal(aligned.sessionStartMs, segment.sessionStartMs);
});

test("legacy and segmented metadata normalize to timestamped transcription sources", () => {
  assert.deepEqual(
    readAudioSources({
      file: "audio.webm",
      startEpoch: 1_100,
      stopEpoch: 1_500,
      durationMs: 400,
      bytes: 12,
    }),
    [{ file: "audio.webm", startEpoch: 1_100, durationMs: 400 }],
  );

  const first = {
    file: "audio/segment-0001.webm",
    startEpoch: 1_200,
    stopEpoch: 1_400,
    durationMs: 200,
    sessionStartMs: 200,
    sessionEndMs: 400,
    videoStartMs: 100,
    videoEndMs: 300,
    bytes: 20,
  };
  const second = { ...first, file: "audio/segment-0002.webm", startEpoch: 1_800 };
  assert.deepEqual(
    readAudioSources({ version: AUDIO_MANIFEST_VERSION, segments: [first, second] }),
    [
      { file: first.file, startEpoch: first.startEpoch, durationMs: first.durationMs },
      { file: second.file, startEpoch: second.startEpoch, durationMs: second.durationMs },
    ],
  );
  assert.throws(() => readAudioSources({ version: AUDIO_MANIFEST_VERSION, segments: [{}] }));
});

test("audio metadata preserves a supported language and defaults legacy recordings to English", () => {
  assert.equal(
    readAudioNarrationLanguage({
      version: AUDIO_MANIFEST_VERSION,
      narrationLanguage: "haw",
      segments: [],
    }),
    "haw",
  );
  assert.equal(
    readAudioNarrationLanguage({
      version: AUDIO_MANIFEST_VERSION,
      segments: [],
    }),
    "en",
  );
  assert.equal(
    readAudioNarrationLanguage({
      file: "audio.webm",
      startEpoch: 1_100,
      durationMs: 400,
    }),
    "en",
  );
  assert.throws(
    () =>
      readAudioNarrationLanguage({
        version: AUDIO_MANIFEST_VERSION,
        narrationLanguage: "xx",
        segments: [],
      }),
    /unsupported transcription language/i,
  );
});

test("audio.json round-trips with and without capture diagnostics", () => {
  const base = {
    file: "audio/segment-0001.webm",
    startEpoch: 1_000,
    stopEpoch: 2_000,
    durationMs: 1_000,
    sessionStartMs: 0,
    sessionEndMs: 1_000,
    videoStartMs: null,
    videoEndMs: null,
    bytes: 40,
  };
  const withDiag = { ...base, peakDb: -20.5, rmsDb: -35, chunks: 3 };
  for (const segments of [[base], [withDiag], [base, withDiag]]) {
    const manifest = { version: AUDIO_MANIFEST_VERSION, segments };
    const parsed = JSON.parse(JSON.stringify(manifest));
    assert.equal(isAudioManifestV2(parsed), true);
    assert.equal(readAudioSources(parsed).length, segments.length);
  }
  const [aligned] = alignAudioSegmentsToVideo([withDiag], 1_000);
  assert.equal(aligned.peakDb, -20.5);
  assert.equal(aligned.chunks, 3);
});
