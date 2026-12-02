import assert from "node:assert/strict";
import test from "node:test";

import {
  FLOOR_DB,
  LevelDetector,
  LevelWatchdog,
  SegmentLevelStats,
  Throttle,
  formatDb,
  meterFraction,
  meterRowNote,
  toDb,
} from "./audio-level";

test("toDb maps linear amplitude to dBFS and floors silence", () => {
  assert.equal(toDb(1), 0);
  assert.ok(Math.abs(toDb(0.1) - -20) < 1e-9);
  assert.equal(toDb(0), FLOOR_DB);
  assert.equal(toDb(Number.NaN), FLOOR_DB);
  assert.equal(toDb(-1), FLOOR_DB);
  assert.equal(toDb(1e-30), FLOOR_DB);
});

test("meterFraction: -60 dBFS is empty, 0 dBFS is full, clamped", () => {
  assert.equal(meterFraction(-60), 0);
  assert.equal(meterFraction(0), 1);
  assert.equal(meterFraction(-30), 0.5);
  assert.equal(meterFraction(-120), 0);
  assert.equal(meterFraction(6), 1);
  assert.equal(meterFraction(Number.NaN), 0);
});

test("SegmentLevelStats keeps max peak, mean and max RMS, and count", () => {
  const stats = new SegmentLevelStats();
  assert.equal(stats.summary().count, 0);
  assert.equal(stats.summary().peakDb, FLOOR_DB);
  stats.add(0.1, 0.01);
  stats.add(0.5, 0.03);
  const s = stats.summary();
  assert.equal(s.count, 2);
  assert.ok(Math.abs(s.peakDb - toDb(0.5)) < 1e-9);
  assert.ok(Math.abs(s.meanRmsDb - toDb(0.02)) < 1e-9);
  assert.ok(Math.abs(s.maxRmsDb - toDb(0.03)) < 1e-9);
});

test("detector is no-data until a reading arrives", () => {
  const d = new LevelDetector();
  assert.equal(d.state, "no-data");
  d.update(0, 0.2);
  assert.equal(d.state, "sound");
});

test("detector goes dead after 3 s below -80 dBFS and clears on sound", () => {
  const d = new LevelDetector();
  assert.equal(d.update(0, 0), "quiet");
  assert.equal(d.update(1000, 0), "quiet");
  assert.equal(d.update(2900, 0), "quiet");
  assert.equal(d.update(3000, 0), "dead");
  assert.equal(d.update(3500, 0), "dead");
  assert.equal(d.update(3600, 0.05), "sound");
  assert.equal(d.update(3700, 0), "quiet");
  assert.ok(d.deadSeconds >= 0.6);
});

test("detector is never dead while quiet but non-zero", () => {
  const d = new LevelDetector();
  // -70 dBFS peak, well above the -80 dead line.
  for (let t = 0; t <= 20000; t += 100) {
    assert.notEqual(d.update(t, 10 ** (-70 / 20)), "dead");
  }
  assert.equal(d.state, "quiet");
});

test("a new detector per segment starts clean", () => {
  const a = new LevelDetector();
  for (let t = 0; t <= 4000; t += 100) a.update(t, 0);
  assert.equal(a.state, "dead");
  const b = new LevelDetector();
  assert.equal(b.state, "no-data");
  assert.equal(b.deadSeconds, 0);
});

test("throttle lets 10 per second through", () => {
  const th = new Throttle(100);
  let passed = 0;
  for (let t = 0; t < 1000; t += 10) if (th.allow(t)) passed++;
  assert.equal(passed, 10);
  th.reset();
  assert.equal(th.allow(5), true);
});

test("watchdog fires once when no reading arrives for 1 s, and re-arms on a reading", () => {
  const w = new LevelWatchdog();
  assert.equal(w.check(5000), false, "nothing to be stale before the first reading");
  w.reading(0);
  assert.equal(w.check(900), false);
  assert.equal(w.check(1000), true);
  assert.equal(w.check(1500), false, "only once per gap");
  w.reading(2000);
  assert.equal(w.check(2500), false);
  assert.equal(w.check(3000), true);
});

test("a stale gap resets the detector to no-data and stops the dead timer", () => {
  const d = new LevelDetector();
  for (let t = 0; t <= 3000; t += 100) d.update(t, 0);
  assert.equal(d.state, "dead");
  d.markNoData();
  assert.equal(d.state, "no-data");
  const deadBefore = d.deadSeconds;
  // The gap is not counted as dead time, and the 3 s clock starts again.
  assert.equal(d.update(10_000, 0), "quiet");
  assert.equal(d.update(12_900, 0), "quiet");
  assert.equal(d.update(13_000, 0), "dead");
  assert.equal(d.deadSeconds, deadBefore);
});

test("meterRowNote says what the settings meter is doing and offers a retry when it stopped", () => {
  const live = (state: "no-data" | "sound" | "quiet" | "dead") => ({ level: 0, state });
  assert.deepEqual(meterRowNote(live("no-data")), { text: "Speak to test", canRetry: false });
  assert.deepEqual(meterRowNote(live("sound")), { text: "", canRetry: false });
  assert.deepEqual(meterRowNote(live("quiet")), { text: "", canRetry: false });
  assert.deepEqual(meterRowNote(live("dead")), { text: "No sound", canRetry: false });
  assert.deepEqual(
    meterRowNote({ level: 0, state: "stopped", stopReason: "timeout" }),
    { text: "Test stopped after 60 seconds", canRetry: true },
  );
  assert.deepEqual(
    meterRowNote({ level: 0, state: "stopped", stopReason: "error", message: "Permission denied" }),
    { text: "Test failed: Permission denied", canRetry: true },
  );
  assert.deepEqual(
    meterRowNote({ level: 0, state: "stopped", stopReason: "error" }),
    { text: "Test failed", canRetry: true },
  );
  assert.deepEqual(
    meterRowNote({ level: 0, state: "stopped", stopReason: "interrupted" }),
    { text: "Test stopped", canRetry: true },
  );
});

test("formatDb", () => {
  assert.equal(formatDb(FLOOR_DB), "-inf");
  assert.equal(formatDb(-12.34), "-12.3");
});
