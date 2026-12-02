/**
 * Pure maths for the microphone level meter. The hidden capture window only
 * reads the analyser and sends (peak, rms); everything that decides what those
 * numbers mean lives here so it can be tested without Electron.
 */

/** Lowest level the meter and the logs report (digital silence reads as this). */
export const FLOOR_DB = -120;
/** Level shown as an empty meter. */
export const METER_MIN_DB = -60;
/** Peak below this, for `DEAD_AFTER_MS`, means no sound is arriving. */
export const DEAD_PEAK_DB = -80;
export const DEAD_AFTER_MS = 3000;
/** The UI hears about a level at most this often. */
export const LEVEL_EMIT_INTERVAL_MS = 100;

export type MicrophoneLevelState = "no-data" | "sound" | "quiet" | "dead";

/** Why the settings test meter stopped on its own (not because the panel asked). */
export type MeterStopReason = "timeout" | "error" | "interrupted";

/** What main broadcasts on `microphone:level`. */
export interface MicrophoneLevelUpdate {
  /** 0..1, ready to draw. */
  level: number;
  /**
   * `stopped` is only sent for the settings test meter, when main ended it
   * (open error, 60 s limit, permission check): the panel can then say so and
   * offer to run it again instead of looking like it is still listening.
   */
  state: MicrophoneLevelState | "stopped";
  stopReason?: MeterStopReason;
  /** Error text for `stopReason: "error"`. */
  message?: string;
}

/** The note beside the settings test meter, and whether to offer "Test again". */
export function meterRowNote(update: MicrophoneLevelUpdate): {
  text: string;
  canRetry: boolean;
} {
  switch (update.state) {
    case "stopped":
      if (update.stopReason === "timeout") {
        return { text: "Test stopped after 60 seconds", canRetry: true };
      }
      if (update.stopReason === "error") {
        return {
          text: update.message ? `Test failed: ${update.message}` : "Test failed",
          canRetry: true,
        };
      }
      return { text: "Test stopped", canRetry: true };
    case "dead":
      return { text: "No sound", canRetry: false };
    case "no-data":
      return { text: "Speak to test", canRetry: false };
    default:
      return { text: "", canRetry: false };
  }
}

/** Linear amplitude (0..1) to dBFS, floored so silence is finite. */
export function toDb(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0) return FLOOR_DB;
  return Math.max(FLOOR_DB, 20 * Math.log10(linear));
}

/** dBFS to 0..1 for drawing: METER_MIN_DB (or lower) is 0, 0 dBFS is 1. */
export function meterFraction(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.min(1, Math.max(0, (db - METER_MIN_DB) / -METER_MIN_DB));
}

export interface SegmentLevelSummary {
  count: number;
  peakDb: number;
  meanRmsDb: number;
  maxRmsDb: number;
}

/** Accumulates one segment's readings for the end-of-segment log line. */
export class SegmentLevelStats {
  private count = 0;
  private maxPeak = 0;
  private maxRms = 0;
  private rmsSum = 0;

  add(peak: number, rms: number): void {
    const p = Number.isFinite(peak) && peak > 0 ? peak : 0;
    const r = Number.isFinite(rms) && rms > 0 ? rms : 0;
    this.count++;
    if (p > this.maxPeak) this.maxPeak = p;
    if (r > this.maxRms) this.maxRms = r;
    this.rmsSum += r;
  }

  summary(): SegmentLevelSummary {
    return {
      count: this.count,
      peakDb: toDb(this.maxPeak),
      meanRmsDb: toDb(this.count ? this.rmsSum / this.count : 0),
      maxRmsDb: toDb(this.maxRms),
    };
  }
}

/**
 * Decides whether sound is arriving. `dead` only after readings keep arriving
 * with a peak below `deadPeakDb` for `deadAfterMs`; it clears on the first
 * reading above. A quiet-but-nonzero room is `quiet`, never a fault. With no
 * readings (tap not running) the state stays `no-data`: no meter, no warning.
 */
export class LevelDetector {
  private seen = false;
  private belowSince: number | null = null;
  private lastAt: number | null = null;
  private lastState: MicrophoneLevelState = "no-data";
  private deadMs = 0;

  constructor(
    private readonly deadPeakDb = DEAD_PEAK_DB,
    private readonly deadAfterMs = DEAD_AFTER_MS,
  ) {}

  update(nowMs: number, peak: number): MicrophoneLevelState {
    const peakDb = toDb(peak);
    // Time spent in `dead` is counted between readings while the state was dead.
    if (this.lastState === "dead" && this.lastAt !== null) {
      this.deadMs += Math.max(0, nowMs - this.lastAt);
    }
    this.seen = true;
    this.lastAt = nowMs;
    if (peakDb < this.deadPeakDb) {
      if (this.belowSince === null) this.belowSince = nowMs;
      this.lastState =
        nowMs - this.belowSince >= this.deadAfterMs ? "dead" : "quiet";
    } else {
      this.belowSince = null;
      this.lastState = peakDb < METER_MIN_DB ? "quiet" : "sound";
    }
    return this.lastState;
  }

  /**
   * Readings stopped arriving (the tap's context left `running`, say): forget
   * the level and the dead clock so the UI shows nothing rather than a stale
   * level or "No sound". The gap is not counted as dead time.
   */
  markNoData(): void {
    this.belowSince = null;
    this.lastAt = null;
    this.lastState = "no-data";
  }

  get state(): MicrophoneLevelState {
    return this.seen ? this.lastState : "no-data";
  }

  /** Seconds spent in `dead` so far, for the log line. */
  get deadSeconds(): number {
    return Math.round(this.deadMs / 100) / 10;
  }
}

/** No reading for this long means the tap has stopped delivering. */
export const STALE_AFTER_MS = 1000;

/**
 * Notices a gap in readings. `check` returns true once per gap (so the caller
 * sends `no-data` once); the next `reading` re-arms it. Silent before the first
 * reading: that is `no-data` already.
 */
export class LevelWatchdog {
  private last: number | null = null;
  private stale = false;
  constructor(private readonly staleAfterMs = STALE_AFTER_MS) {}

  reading(nowMs: number): void {
    this.last = nowMs;
    this.stale = false;
  }

  check(nowMs: number): boolean {
    if (this.last === null || this.stale) return false;
    if (nowMs - this.last < this.staleAfterMs) return false;
    this.stale = true;
    return true;
  }
}

/** Lets at most one event through per `intervalMs`. */
export class Throttle {
  private last = -Infinity;
  constructor(private readonly intervalMs = LEVEL_EMIT_INTERVAL_MS) {}
  allow(nowMs: number): boolean {
    if (nowMs - this.last < this.intervalMs) return false;
    this.last = nowMs;
    return true;
  }
  reset(): void {
    this.last = -Infinity;
  }
}

/** Formats a dBFS value for the log (`-72.4`, or `-inf` at the floor). */
export function formatDb(db: number): string {
  return db <= FLOOR_DB ? "-inf" : db.toFixed(1);
}
