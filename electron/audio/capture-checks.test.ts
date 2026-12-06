import assert from "node:assert/strict";
import test from "node:test";

import type { AudioSegment } from "../../common/audio";
import {
  CaptureStartError,
  captureErrorName,
  discardedSegmentWarning,
  fallbackNotice,
  keepSegmentAfterCaptureError,
  keptSegmentNotice,
  microphoneErrorMessage,
  narrateBlockedMessage,
  NO_AUDIO_AFTER_MS,
  NO_AUDIO_ERROR,
  noAudioArriving,
  sessionAudioManifest,
  shouldRetryOnDefault,
  shownLevelState,
} from "./capture-checks";

const WINDOWS_BLOCKED =
  "Windows is blocking the microphone. Open Settings > Privacy & security > Microphone and turn on 'Let desktop apps access your microphone'.";

// Item 1 (row 7): a live stream gives a chunk every second, even when silent.
test("item 1: no chunk 5 s after start ends the segment", () => {
  assert.equal(NO_AUDIO_ERROR, "The microphone is on but no audio is arriving.");
  assert.equal(
    noAudioArriving({ elapsedMs: NO_AUDIO_AFTER_MS, chunks: 0, stopRequested: false }),
    true,
  );
});

test("item 1: chunks, an early check or a requested stop never end the segment", () => {
  assert.equal(noAudioArriving({ elapsedMs: 4_999, chunks: 0, stopRequested: false }), false);
  assert.equal(noAudioArriving({ elapsedMs: 60_000, chunks: 1, stopRequested: false }), false);
  assert.equal(noAudioArriving({ elapsedMs: 60_000, chunks: 0, stopRequested: true }), false);
});

test("item 1: a 0-byte segment logs a warning with device and duration, error or not", () => {
  assert.equal(
    discardedSegmentWarning({
      id: "segment-0001",
      deviceLabel: "Realtek Microphone",
      bytes: 0,
      durationMs: 12_345,
      error: null,
    }),
    'microphone segment had no audio: segment-0001 device="Realtek Microphone" durationMs=12345',
  );
  assert.equal(
    discardedSegmentWarning({
      id: "segment-0002",
      deviceLabel: "unknown",
      bytes: 0,
      durationMs: null,
      error: "The microphone disconnected.",
    }),
    'microphone segment had no audio: segment-0002 device="unknown" durationMs=n/a (The microphone disconnected.)',
  );
});

test("item 1: a segment with audio that failed still says why it was discarded", () => {
  assert.equal(
    discardedSegmentWarning({
      id: "segment-0003",
      deviceLabel: "Mic",
      bytes: 9_000,
      durationMs: 3_000,
      error: "disk full",
    }),
    "discarded unusable microphone segment: disk full",
  );
  assert.equal(
    discardedSegmentWarning({ id: "s", deviceLabel: "Mic", bytes: 9_000, durationMs: 3_000, error: null }),
    null,
  );
});

// Item 2 (rows 6, 7): Narrate was on and nothing was saved.
const segment: AudioSegment = {
  file: "audio/segment-0001.webm",
  startEpoch: 1_000,
  stopEpoch: 4_000,
  durationMs: 3_000,
  sessionStartMs: 0,
  sessionEndMs: 3_000,
  videoStartMs: null,
  videoEndMs: null,
  bytes: 9_000,
};

test("item 2: a session that tried the microphone and kept nothing writes a marker and warns", () => {
  const result = sessionAudioManifest({ segments: [], attempted: true, narrationLanguage: "en" });
  assert.deepEqual(result.manifest, {
    version: 2,
    narrationLanguage: "en",
    segments: [],
    attempted: true,
  });
  assert.match(result.warning ?? "", /narration was on but no audio was saved/);
});

test("item 2: Narrate off writes nothing; saved segments write the usual manifest", () => {
  assert.deepEqual(
    sessionAudioManifest({ segments: [], attempted: false, narrationLanguage: "en" }),
    { manifest: null, warning: null },
  );
  assert.deepEqual(
    sessionAudioManifest({ segments: [segment], attempted: true, narrationLanguage: "it" }),
    { manifest: { version: 2, narrationLanguage: "it", segments: [segment] }, warning: null },
  );
});

// Item 4 (row 4): device fallback.
test("item 4: a missing or changed specific device retries once on the system default", () => {
  assert.equal(shouldRetryOnDefault("OverconstrainedError", "usb-1234"), true);
  assert.equal(shouldRetryOnDefault("NotFoundError", "usb-1234"), true);
});

test("item 4: no retry for the default device or for other failures", () => {
  assert.equal(shouldRetryOnDefault("OverconstrainedError", "default"), false);
  assert.equal(shouldRetryOnDefault("NotFoundError", ""), false);
  assert.equal(shouldRetryOnDefault("NotAllowedError", "usb-1234"), false);
  assert.equal(shouldRetryOnDefault("NotReadableError", "usb-1234"), false);
  assert.equal(shouldRetryOnDefault(undefined, "usb-1234"), false);
});

test("item 4: the fallback notice names the device", () => {
  assert.equal(fallbackNotice("Jabra Evolve"), "Jabra Evolve is unavailable. System default is in use.");
});

test("item 4: OverconstrainedError (empty message) gets a real message", () => {
  assert.equal(
    microphoneErrorMessage({
      platform: "darwin",
      errorName: "OverconstrainedError",
      message: "",
      fallback: "Microphone capture failed.",
    }),
    "The selected microphone is not available.",
  );
});

test("item 4: the retry decision can read the error name of a failed start", () => {
  assert.equal(
    captureErrorName(new CaptureStartError("x", "OverconstrainedError")),
    "OverconstrainedError",
  );
  assert.equal(captureErrorName(new Error("x")), undefined);
});

// Item 6 (row 8): a muted track shows "No sound" at once.
test("item 6: a muted track shows the dead state whatever the detector says", () => {
  assert.equal(shownLevelState("quiet", true), "dead");
  assert.equal(shownLevelState("no-data", true), "dead");
  assert.equal(shownLevelState("sound", true), "dead");
});

test("item 6: an unmuted track shows the detector's state", () => {
  assert.equal(shownLevelState("quiet", false), "quiet");
  assert.equal(shownLevelState("no-data", false), "no-data");
  assert.equal(shownLevelState("dead", false), "dead");
});

// Item 9 (row 1): Windows wording.
test("item 9: NotAllowedError on Windows says where to fix it", () => {
  assert.equal(
    microphoneErrorMessage({
      platform: "win32",
      errorName: "NotAllowedError",
      message: "Permission denied",
      fallback: "Microphone capture failed.",
    }),
    WINDOWS_BLOCKED,
  );
});

test("item 9: on Windows a 'denied' access status names the setting whatever the error is", () => {
  // Chromium may report the blocked switch as NotReadableError, not NotAllowedError.
  assert.equal(
    microphoneErrorMessage({
      platform: "win32",
      errorName: "NotReadableError",
      message: "Could not start audio source",
      fallback: "Microphone capture failed.",
      accessStatus: "denied",
    }),
    WINDOWS_BLOCKED,
  );
  assert.equal(
    microphoneErrorMessage({
      platform: "win32",
      errorName: "NotReadableError",
      message: "Could not start audio source",
      fallback: "x",
      accessStatus: "granted",
    }),
    "Could not start audio source",
  );
});

test("item 9: other platforms and other errors keep the browser's message", () => {
  assert.equal(
    microphoneErrorMessage({
      platform: "darwin",
      errorName: "NotAllowedError",
      message: "Permission denied",
      fallback: "x",
    }),
    "Permission denied",
  );
  assert.equal(
    microphoneErrorMessage({
      platform: "win32",
      errorName: "NotFoundError",
      message: "Requested device not found",
      fallback: "x",
    }),
    "Requested device not found",
  );
  assert.equal(
    microphoneErrorMessage({ platform: "win32", errorName: "", message: "", fallback: "Fallback." }),
    "Fallback.",
  );
});

test("item 9: Windows status 'denied' blocks Narrate before the probe", () => {
  assert.equal(narrateBlockedMessage("win32", "denied"), WINDOWS_BLOCKED);
  assert.equal(narrateBlockedMessage("win32", "granted"), null);
  assert.equal(narrateBlockedMessage("win32", null), null);
  assert.equal(narrateBlockedMessage("darwin", "denied"), null);
});

// Tester round 2, 4 Dec: a USB microphone disconnected 27 s into a recording and the
// segment that already held 27 s of speech (80 KB, peak 0 dB) was deleted.
test("a capture error after audio was written keeps the segment", () => {
  assert.equal(keepSegmentAfterCaptureError({ bytes: 80_190 }), true);
});

test("a capture error before any audio arrived still discards the empty segment", () => {
  assert.equal(keepSegmentAfterCaptureError({ bytes: 0 }), false);
});

test("a kept segment says in the log why it ended early", () => {
  assert.equal(
    keptSegmentNotice({ id: "segment-0001", bytes: 80_190, error: "The microphone disconnected." }),
    "kept partial microphone segment: segment-0001 bytes=80190 (The microphone disconnected.)",
  );
});
