import assert from "node:assert/strict";
import test from "node:test";

import {
  RECORDING_CONTROLS_WINDOW_FLAGS,
  alertRecordingControls,
  microphoneErrorStarted,
  revealRecordingControls,
  wireRecordingControlsTaskbar,
  type RecordingControlsWindowLike,
} from "./recording-controls-minimize";

class FakeBar implements RecordingControlsWindowLike {
  minimized = false;
  destroyed = false;
  skipTaskbar = true;
  calls: string[] = [];
  private handlers = new Map<string, () => void>();
  isDestroyed() { return this.destroyed; }
  isMinimized() { return this.minimized; }
  restore() {
    this.calls.push("restore");
    this.minimized = false;
    this.handlers.get("restore")?.();
  }
  minimize() {
    this.minimized = true;
    this.handlers.get("minimize")?.();
  }
  setSkipTaskbar(skip: boolean) { this.skipTaskbar = skip; }
  on(event: "minimize" | "restore", cb: () => void) { this.handlers.set(event, cb); }
}

test("the bar window can be minimized and has no taskbar button while shown", () => {
  assert.equal(RECORDING_CONTROLS_WINDOW_FLAGS.minimizable, true);
  assert.equal(RECORDING_CONTROLS_WINDOW_FLAGS.skipTaskbar, true);
});

test("a minimized bar gets a taskbar button, and loses it again on restore", () => {
  const bar = new FakeBar();
  wireRecordingControlsTaskbar(bar);
  bar.minimize();
  assert.equal(bar.skipTaskbar, false, "a minimized bar needs a taskbar button to come back");
  bar.restore();
  assert.equal(bar.skipTaskbar, true);
});

test("a routine status update leaves a minimized bar minimized", () => {
  const bar = new FakeBar();
  bar.minimized = true;
  assert.equal(revealRecordingControls(bar), false);
  assert.equal(bar.minimized, true);
  assert.deepEqual(bar.calls, []);
});

test("a request with restore brings a minimized bar back", () => {
  const bar = new FakeBar();
  bar.minimized = true;
  assert.equal(revealRecordingControls(bar, { restore: true }), true);
  assert.equal(bar.minimized, false);
});

test("a bar that is not minimized is shown without a restore", () => {
  const bar = new FakeBar();
  assert.equal(revealRecordingControls(bar), true);
  assert.deepEqual(bar.calls, []);
});

test("an error for the bar restores a minimized bar before the error is sent", () => {
  const bar = new FakeBar();
  bar.minimized = true;
  alertRecordingControls(bar, () => bar.calls.push("send"));
  assert.deepEqual(bar.calls, ["restore", "send"], "the error clears after 8 s, so the person must see it");
});

test("an error for a destroyed bar sends nothing", () => {
  const bar = new FakeBar();
  bar.destroyed = true;
  alertRecordingControls(bar, () => bar.calls.push("send"));
  assert.deepEqual(bar.calls, []);
});

test("only the change into a microphone error restores the bar, not each later status", () => {
  assert.equal(microphoneErrorStarted("on", "error"), true);
  assert.equal(microphoneErrorStarted(undefined, "error"), true);
  assert.equal(microphoneErrorStarted("error", "error"), false, "a person who minimizes it again keeps it minimized");
  assert.equal(microphoneErrorStarted("error", "on"), false);
  assert.equal(microphoneErrorStarted("on", "on"), false);
});
