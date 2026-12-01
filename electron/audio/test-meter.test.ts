import assert from "node:assert/strict";
import test from "node:test";

import {
  TEST_METER_MAX_MS,
  TestMeterController,
  type TestMeterMessage,
} from "./test-meter";

function harness(segmentActive = false) {
  const sent: TestMeterMessage[] = [];
  const timers = new Map<number, { cb: () => void; ms: number }>();
  let nextTimer = 1;
  let stopped = 0;
  const state = { segmentActive };
  const meter = new TestMeterController({
    segmentActive: () => state.segmentActive,
    send: (message) => sent.push(message),
    setTimer: (cb, ms) => {
      const handle = nextTimer++;
      timers.set(handle, { cb, ms });
      return handle;
    },
    clearTimer: (handle) => timers.delete(handle as number),
    onStopped: () => {
      stopped++;
    },
  });
  return { meter, sent, timers, state, stopped: () => stopped };
}

test("start asks the capture window to open the device", () => {
  const h = harness();
  assert.deepEqual(h.meter.start("mic-1"), { ok: true });
  assert.deepEqual(h.sent, [{ type: "start", deviceId: "mic-1" }]);
  assert.equal(h.meter.isRunning, true);
});

test("start is refused while a segment is active", () => {
  const h = harness(true);
  const result = h.meter.start("mic-1");
  assert.equal(result.ok, false);
  assert.deepEqual(h.sent, []);
  assert.equal(h.meter.isRunning, false);
});

test("a second start (device change) stops the previous meter first", () => {
  const h = harness();
  h.meter.start("a");
  h.meter.start("b");
  assert.deepEqual(h.sent, [
    { type: "start", deviceId: "a" },
    { type: "stop" },
    { type: "start", deviceId: "b" },
  ]);
  assert.equal(h.timers.size, 1);
});

test("stop (panel closed or recording started) releases the device once", () => {
  const h = harness();
  h.meter.start("a");
  h.meter.stop();
  h.meter.stop();
  assert.deepEqual(h.sent, [{ type: "start", deviceId: "a" }, { type: "stop" }]);
  assert.equal(h.stopped(), 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.meter.isRunning, false);
});

test("stop without a running meter sends nothing", () => {
  const h = harness();
  h.meter.stop();
  assert.deepEqual(h.sent, []);
});

test("the meter stops itself after 60 seconds", () => {
  const h = harness();
  h.meter.start("a");
  const [timer] = [...h.timers.values()];
  assert.equal(timer.ms, TEST_METER_MAX_MS);
  assert.equal(TEST_METER_MAX_MS, 60_000);
  timer.cb();
  assert.deepEqual(h.sent.at(-1), { type: "stop" });
  assert.equal(h.meter.isRunning, false);
});
