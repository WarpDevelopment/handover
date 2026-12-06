/**
 * Decisions about a microphone capture, kept out of recorder.ts so they can be
 * tested without Electron. Rule: a segment is only ever ended or discarded on
 * evidence from the recorded data (chunks, bytes); the level tap only drives
 * what the bar shows, because it may not run on some PCs.
 */
import type { MicrophoneLevelState } from "../../common/audio-level";
import {
  AUDIO_MANIFEST_VERSION,
  type AudioManifestV2,
  type AudioSegment,
} from "../../common/audio";
import type { NarrationLanguage } from "../../common/narration";
import { SYSTEM_DEFAULT_MICROPHONE_ID } from "../../common/microphone";

/** MediaRecorder delivers a chunk every second, even from a silent live stream. */
export const NO_AUDIO_AFTER_MS = 5_000;
export const NO_AUDIO_ERROR = "The microphone is on but no audio is arriving.";

export const WINDOWS_MICROPHONE_BLOCKED =
  "Windows is blocking the microphone. Open Settings > Privacy & security > Microphone and turn on 'Let desktop apps access your microphone'.";

const DEVICE_UNAVAILABLE = "The selected microphone is not available.";

/**
 * True when the segment has been capturing long enough that a chunk must have
 * arrived and none has: the device opened but delivers no frames.
 */
export function noAudioArriving(segment: {
  elapsedMs: number;
  chunks: number;
  stopRequested: boolean;
}): boolean {
  return (
    !segment.stopRequested &&
    segment.chunks === 0 &&
    segment.elapsedMs >= NO_AUDIO_AFTER_MS
  );
}

/** The WARN line for a segment that is being discarded, or null when there is nothing to say. */
export function discardedSegmentWarning(segment: {
  id: string;
  deviceLabel: string;
  bytes: number;
  durationMs: number | null;
  error: string | null;
}): string | null {
  if (segment.bytes === 0) {
    return (
      `microphone segment had no audio: ${segment.id} device="${segment.deviceLabel}" ` +
      `durationMs=${segment.durationMs ?? "n/a"}` +
      (segment.error ? ` (${segment.error})` : "")
    );
  }
  return segment.error ? `discarded unusable microphone segment: ${segment.error}` : null;
}

/**
 * A capture error after the segment started (for example the microphone disconnected) ends
 * the segment. The chunks already written are a valid WebM stream, so keep them whenever any
 * arrived: deleting them loses everything the person said before the error.
 */
export function keepSegmentAfterCaptureError(segment: { bytes: number }): boolean {
  return segment.bytes > 0;
}

/** The WARN line for a segment kept after a capture error ended it early. */
export function keptSegmentNotice(segment: { id: string; bytes: number; error: string }): string {
  return `kept partial microphone segment: ${segment.id} bytes=${segment.bytes} (${segment.error})`;
}

/**
 * The session's `audio.json`, or null when none should be written. When the
 * microphone was tried and no segment survived, a marker with no segments is
 * kept so the session does not look like one recorded with Narrate off.
 */
export function sessionAudioManifest(input: {
  segments: AudioSegment[];
  attempted: boolean;
  narrationLanguage: NarrationLanguage;
}): { manifest: AudioManifestV2 | null; warning: string | null } {
  if (input.segments.length === 0) {
    if (!input.attempted) return { manifest: null, warning: null };
    return {
      manifest: {
        version: AUDIO_MANIFEST_VERSION,
        narrationLanguage: input.narrationLanguage,
        segments: [],
        attempted: true,
      },
      warning:
        "narration was on but no audio was saved: every microphone segment was empty or failed",
    };
  }
  return {
    manifest: {
      version: AUDIO_MANIFEST_VERSION,
      narrationLanguage: input.narrationLanguage,
      segments: input.segments,
    },
    warning: null,
  };
}

/**
 * What the bar shows. A track the system muted delivers silence, so it is
 * "No sound" at once rather than after the detector's 3 s. Display only:
 * nothing ends a recording because of it.
 */
export function shownLevelState(
  state: MicrophoneLevelState,
  muted: boolean,
): MicrophoneLevelState {
  return muted ? "dead" : state;
}

/** Retry once on the system default when the requested device itself failed. */
export function shouldRetryOnDefault(
  errorName: string | undefined,
  requestedDeviceId: string,
): boolean {
  if (!requestedDeviceId || requestedDeviceId === SYSTEM_DEFAULT_MICROPHONE_ID) {
    return false;
  }
  return errorName === "OverconstrainedError" || errorName === "NotFoundError";
}

/** The notice shown when capture fell back to the system default. */
export function fallbackNotice(requestedLabel: string): string {
  return `${requestedLabel || "Selected microphone"} is unavailable. System default is in use.`;
}

/** The message the person sees for a failed microphone request. */
export function microphoneErrorMessage(input: {
  platform: NodeJS.Platform;
  errorName?: string;
  message?: string;
  fallback: string;
  /** Electron's microphone access status; on Windows the reliable signal. */
  accessStatus?: string | null;
}): string {
  if (
    input.platform === "win32" &&
    (input.errorName === "NotAllowedError" || input.accessStatus === "denied")
  ) {
    return WINDOWS_MICROPHONE_BLOCKED;
  }
  // Chromium's OverconstrainedError carries an empty message.
  if (input.errorName === "OverconstrainedError") {
    return input.message || DEVICE_UNAVAILABLE;
  }
  return input.message || input.fallback;
}

/**
 * Checked before the permission probe when Narrate is switched on. Returns the
 * message to show when the OS says the microphone is blocked, otherwise null.
 * `accessStatus` is Electron's `getMediaAccessStatus("microphone")`, which on
 * Windows reflects "Let desktop apps access your microphone".
 */
export function narrateBlockedMessage(
  platform: NodeJS.Platform,
  accessStatus: string | null,
): string | null {
  return platform === "win32" && accessStatus === "denied"
    ? WINDOWS_MICROPHONE_BLOCKED
    : null;
}

/** A getUserMedia failure that keeps the DOMException name for the retry decision. */
export class CaptureStartError extends Error {
  constructor(
    message: string,
    readonly errorName: string | undefined,
  ) {
    super(message);
  }
}

export function captureErrorName(error: unknown): string | undefined {
  return error instanceof CaptureStartError ? error.errorName : undefined;
}
