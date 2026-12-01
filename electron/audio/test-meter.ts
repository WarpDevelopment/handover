/**
 * Rules for the settings-panel "test meter": a live level for the chosen
 * microphone with no recording and no MediaRecorder. Pure (timers and the send
 * function are injected) so the rules can be tested without Electron.
 *
 * - refused while a narration segment is active;
 * - starting again (a device change) stops the previous meter first;
 * - stops by itself after `maxMs`;
 * - `stop()` is idempotent and only messages the capture window when running,
 *   so the OS microphone indicator is released as soon as the panel closes.
 */
export const TEST_METER_MAX_MS = 60_000;

export type TestMeterMessage =
  | { type: "start"; deviceId: string }
  | { type: "stop" };

/** `requested`: the panel (or a device change) asked. The rest ended it from main. */
export type TestMeterStopReason = "requested" | "timeout" | "error" | "interrupted";

export type TestMeterStart = { ok: true } | { ok: false; error: string };

export interface TestMeterDeps {
  segmentActive(): boolean;
  send(message: TestMeterMessage): void;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** Called after every stop, including the automatic one, with the reason. */
  onStopped?(reason: TestMeterStopReason, message?: string): void;
  maxMs?: number;
}

export class TestMeterController {
  private running = false;
  private timer: unknown = null;

  constructor(private readonly deps: TestMeterDeps) {}

  get isRunning(): boolean {
    return this.running;
  }

  start(deviceId: string): TestMeterStart {
    if (this.deps.segmentActive()) {
      return {
        ok: false,
        error: "The meter is not available while the microphone is recording.",
      };
    }
    if (this.running) this.stop();
    this.running = true;
    this.deps.send({ type: "start", deviceId });
    this.timer = this.deps.setTimer(
      () => this.stop("timeout"),
      this.deps.maxMs ?? TEST_METER_MAX_MS,
    );
    return { ok: true };
  }

  stop(reason: TestMeterStopReason = "requested", message?: string): void {
    if (this.timer !== null) {
      this.deps.clearTimer(this.timer);
      this.timer = null;
    }
    if (!this.running) return;
    this.running = false;
    this.deps.send({ type: "stop" });
    this.deps.onStopped?.(reason, message);
  }
}
