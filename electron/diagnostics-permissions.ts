/** The slice of Electron's systemPreferences that diagnostics reads. */
export interface PermissionReader {
  getMediaAccessStatus(kind: "screen" | "microphone"): string;
  isTrustedAccessibilityClient(prompt: boolean): boolean;
}

type Safe<T> = T | { error: string };

function safe<T>(fn: () => T): Safe<T> {
  try {
    return fn();
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** OS permission state for the diagnostics zip. Platform and reader are injected for tests. */
export function permissionsFor(
  platform: NodeJS.Platform,
  reader: PermissionReader,
): Record<string, unknown> {
  // Electron reports the Windows 10+ "Let desktop apps access your microphone" setting too.
  if (platform === "win32") {
    return { microphone: safe(() => reader.getMediaAccessStatus("microphone")) };
  }
  if (platform !== "darwin") return { note: "not applicable on this platform" };
  return {
    screenRecording: safe(() => reader.getMediaAccessStatus("screen")),
    microphone: safe(() => reader.getMediaAccessStatus("microphone")),
    accessibility: safe(() => reader.isTrustedAccessibilityClient(false)),
  };
}
