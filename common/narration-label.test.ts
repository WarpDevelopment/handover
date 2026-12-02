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

// Item 2 (rows 6, 7): Narrate was on but no usable audio was saved.
test("item 2: a session that tried the microphone and kept nothing says so", () => {
  assert.equal(
    narrationResultLabel({
      hasNarration: false,
      hasAudio: false,
      segmentCount: null,
      narrationAttempted: true,
    }),
    "Voice was on but nothing was recorded",
  );
  assert.equal(
    narrationResultLabel({
      hasNarration: false,
      hasAudio: false,
      segmentCount: null,
      narrationAttempted: false,
    }),
    "none",
  );
});

// Item 3 (row 6): the decoded audio itself is silent (dead stream).
test("item 3: an empty transcript of silent decoded audio says only silence was recorded", () => {
  for (const peakDb of [null, -95, -80.1]) {
    assert.equal(
      narrationResultLabel({
        ...base,
        segmentCount: 0,
        quality: { droppedQuietChunks: 0, peakDb, rmsDb: null },
      }),
      "Voice was on but only silence was recorded",
      `peakDb ${peakDb}`,
    );
  }
});

test("item 3: silence wins over 'too quiet' (Whisper can invent text over zeros)", () => {
  assert.equal(
    narrationResultLabel({
      ...base,
      segmentCount: 0,
      quality: { droppedQuietChunks: 3, peakDb: null, rmsDb: null },
    }),
    "Voice was on but only silence was recorded",
  );
});

test("item 3: audio above the dead line, or no quality data, keeps the old labels", () => {
  assert.equal(
    narrationResultLabel({
      ...base,
      segmentCount: 0,
      quality: { droppedQuietChunks: 0, peakDb: -80, rmsDb: -90 },
    }),
    "No speech found in the recording",
  );
  assert.equal(
    narrationResultLabel({ ...base, segmentCount: 0 }),
    "No speech found in the recording",
  );
  assert.equal(
    narrationResultLabel({
      ...base,
      segmentCount: 2,
      quality: { droppedQuietChunks: 0, peakDb: null, rmsDb: null },
    }),
    "transcribed (2 segments)",
  );
});
