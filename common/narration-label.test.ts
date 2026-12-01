import assert from "node:assert/strict";
import test from "node:test";

import { narrationResultLabel } from "./narration";

const base = { hasNarration: true, hasAudio: true, segmentCount: 3 };

test("a transcript with segments shows the count", () => {
  assert.equal(narrationResultLabel(base), "transcribed (3 segments)");
});

test("an empty transcript says no speech was found", () => {
  assert.equal(
    narrationResultLabel({ ...base, segmentCount: 0 }),
    "No speech found in the recording",
  );
  assert.equal(
    narrationResultLabel({ ...base, segmentCount: 0, quality: { droppedQuietChunks: 0, peakDb: -50, rmsDb: -60 } }),
    "No speech found in the recording",
  );
});

test("an empty transcript with dropped quiet text says the recording is too quiet", () => {
  assert.equal(
    narrationResultLabel({
      ...base,
      segmentCount: 0,
      quality: { droppedQuietChunks: 2, peakDb: -40, rmsDb: -48 },
    }),
    "The recording is too quiet to transcribe",
  );
});

test("dropped chunks do not hide a transcript that has segments", () => {
  assert.equal(
    narrationResultLabel({ ...base, quality: { droppedQuietChunks: 2, peakDb: -20, rmsDb: -30 } }),
    "transcribed (3 segments)",
  );
});

test("untranscribed and absent audio keep their labels", () => {
  assert.equal(
    narrationResultLabel({ hasNarration: false, hasAudio: true, segmentCount: null }),
    "recorded, not transcribed yet",
  );
  assert.equal(
    narrationResultLabel({ hasNarration: false, hasAudio: false, segmentCount: null }),
    "none",
  );
});
