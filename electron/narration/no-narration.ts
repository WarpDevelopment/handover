import { MODEL_MISSING_MESSAGE } from "../../common/transcribe-message";

/**
 * A recording made with Narrate off has no audio. That is normal, not a
 * failure, so it must not be logged as a warning after every recording.
 */
export const NO_NARRATION_ERROR = "This recording has no saved narration.";

/** The error text for a missing voice model; names the folder so a tester can see where it looked. */
export function MODEL_MISSING_ERROR(modelDir: string): string {
  return `${MODEL_MISSING_MESSAGE} Looked in ${modelDir}.`;
}

export interface CachedTranscriptionResult {
  ok: boolean;
  error?: string;
  outcome?: string;
}

export interface CachedTranscriptionDeps {
  modelCached(): boolean;
  modelDir?(): string;
  /** True when the session folder has narration audio to transcribe (audio.json lists segments). */
  hasAudio(dir: string): boolean;
  isValidSessionId(id: string): boolean;
  transcribe(id: string): Promise<CachedTranscriptionResult>;
  warn(...args: unknown[]): void;
}

/**
 * Transcribe a just-finished recording when the voice model is already on disk, and warn only about a
 * real failure. `dir` is the session folder; its name is the session id.
 */
export async function transcribeIfCachedWith(deps: CachedTranscriptionDeps, dir: string): Promise<void> {
  const id = dir.split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (!deps.isValidSessionId(id)) return;
  if (!deps.modelCached()) {
    // Only a session with narration to transcribe is worth a warning; Narrate-off recordings stay quiet.
    if (deps.hasAudio(dir)) {
      deps.warn(
        `voice model missing${deps.modelDir ? ` at ${deps.modelDir()}` : ""}: narration was not transcribed after the recording`,
      );
    }
    return;
  }
  const result = await deps.transcribe(id);
  if (shouldWarnCachedTranscriptionFailure(result)) {
    deps.warn("cached narration transcription failed:", result.error);
  }
}

/** True only for a real failure of the post-recording transcription. */
export function shouldWarnCachedTranscriptionFailure(result: CachedTranscriptionResult): boolean {
  if (result.ok) return false;
  if (result.outcome === "model-missing") return false;
  if (result.error === NO_NARRATION_ERROR) return false;
  return true;
}
