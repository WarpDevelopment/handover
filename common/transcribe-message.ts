/** Shown when the bundled voice model is not on disk, so narration cannot be transcribed. */
export const MODEL_MISSING_MESSAGE =
  "The voice model is missing from this install, so narration cannot be transcribed.";

export const GENERIC_TRANSCRIBE_ERROR = "Could not transcribe this recording.";

/**
 * The text to show for a failed transcribe call. An explicit error wins. The main process always sets
 * an error with `model-missing`, so the outcome-only branch is a fallback for a result without one.
 */
export function transcribeFailureText(result: { error?: string; outcome?: string }): string {
  if (result.error) return result.error;
  if (result.outcome === "model-missing") return MODEL_MISSING_MESSAGE;
  return GENERIC_TRANSCRIBE_ERROR;
}
