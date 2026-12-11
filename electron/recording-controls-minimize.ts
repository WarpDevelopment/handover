// How the recording bar behaves when the person minimizes it (right-click > Minimize).
// Kept apart from main.ts so the rules can be tested without Electron.

import type { RecorderStatus } from "../common/ipc";

/** The window options that make the bar minimizable; window.ts spreads them into the bar. */
export const RECORDING_CONTROLS_WINDOW_FLAGS = {
  // The bar has no taskbar button while shown. wireRecordingControlsTaskbar gives it one
  // while it is minimized, so it can be restored from the taskbar.
  minimizable: true,
  skipTaskbar: true,
} as const;

/** The part of a BrowserWindow these rules use. */
export interface RecordingControlsWindowLike {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  setSkipTaskbar(skip: boolean): void;
  on(event: "minimize" | "restore", listener: () => void): unknown;
}

/** Minimized, the bar needs a taskbar button, or there is no way to bring it back. */
export function wireRecordingControlsTaskbar(bar: RecordingControlsWindowLike): void {
  bar.on("minimize", () => {
    if (!bar.isDestroyed()) bar.setSkipTaskbar(false);
  });
  bar.on("restore", () => {
    if (!bar.isDestroyed()) bar.setSkipTaskbar(true);
  });
}

/**
 * Prepare the bar to be shown. A bar the person minimized stays minimized on routine status
 * updates (returns false: do not show it); `restore` brings it back, for a moment that needs
 * the person. Returns true when the caller may show the bar.
 */
export function revealRecordingControls(
  bar: RecordingControlsWindowLike,
  options: { restore?: boolean } = {},
): boolean {
  if (!bar.isMinimized()) return true;
  if (!options.restore) return false;
  bar.restore();
  return true;
}

/**
 * Send an error to the bar. A minimized bar is restored first: the bar clears an error after
 * 8 s, so an error sent to a minimized bar would never be seen.
 */
export function alertRecordingControls(bar: RecordingControlsWindowLike, send: () => void): void {
  if (bar.isDestroyed()) return;
  revealRecordingControls(bar, { restore: true });
  send();
}

/**
 * True when the microphone has just gone into an error. Only this change restores the bar,
 * so a person who minimizes the bar again while the error lasts is not interrupted.
 */
export function microphoneErrorStarted(
  previous: RecorderStatus["microphone"]["state"] | undefined,
  next: RecorderStatus["microphone"]["state"],
): boolean {
  return next === "error" && previous !== "error";
}
