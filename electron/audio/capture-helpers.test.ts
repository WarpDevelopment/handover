import assert from "node:assert/strict";
import test from "node:test";

import * as helpers from "./capture-helpers.cjs";

// Item 7 (row 10): one failed chunk must not skip later chunks or `audio:stopped`.
test("item 7: a failed chunk is reported and later chunks and the stop still go out", async () => {
  const errors: unknown[] = [];
  const sent: string[] = [];
  const queue = helpers.createSendQueue((error) => errors.push(error));
  queue.push(async () => {
    sent.push("chunk 1");
  });
  queue.push(async () => {
    throw new Error("arrayBuffer failed");
  });
  queue.push(async () => {
    sent.push("chunk 3");
  });
  await queue.whenIdle().then(() => sent.push("stopped"));
  assert.deepEqual(sent, ["chunk 1", "chunk 3", "stopped"]);
  assert.equal(errors.length, 1);
  assert.equal((errors[0] as Error).message, "arrayBuffer failed");
});

test("item 7: chunks still go out in order", async () => {
  const sent: number[] = [];
  const queue = helpers.createSendQueue(() => undefined);
  for (const n of [1, 2, 3]) {
    queue.push(async () => {
      await new Promise((resolve) => setTimeout(resolve, 4 - n));
      sent.push(n);
    });
  }
  await queue.whenIdle();
  assert.deepEqual(sent, [1, 2, 3]);
});

class FakeTrack extends EventTarget {
  constructor(public muted: boolean) {
    super();
  }
}

// Item 6 (row 8): the track's mute state reaches main.
test("item 6: mute and unmute events are forwarded", () => {
  const seen: boolean[] = [];
  const track = new FakeTrack(false);
  helpers.watchTrackMute(track, (muted) => seen.push(muted));
  assert.deepEqual(seen, []);
  track.muted = true;
  track.dispatchEvent(new Event("mute"));
  track.muted = false;
  track.dispatchEvent(new Event("unmute"));
  assert.deepEqual(seen, [true, false]);
});

test("item 6: a track that is already muted at start is reported at once", () => {
  const seen: boolean[] = [];
  helpers.watchTrackMute(new FakeTrack(true), (muted) => seen.push(muted));
  assert.deepEqual(seen, [true]);
});

// Test meter: a late getUserMedia answer for a device the user already left
// must not report an error or stop the meter that now runs on another device.
function fakeStream() {
  const stopped: boolean[] = [];
  return { stopped, getTracks: () => [{ stop: () => stopped.push(true) }] };
}

test("meter open: a stale rejection reports nothing", async () => {
  const errors: unknown[] = [];
  await helpers.openGuarded({
    open: async () => {
      throw new Error("device A is gone");
    },
    isCurrent: () => false,
    onReady: () => assert.fail("not ready"),
    onError: (error: unknown) => errors.push(error),
  });
  assert.deepEqual(errors, []);
});

test("meter open: a current rejection is reported", async () => {
  const errors: unknown[] = [];
  await helpers.openGuarded({
    open: async () => {
      throw new Error("denied");
    },
    isCurrent: () => true,
    onReady: () => assert.fail("not ready"),
    onError: (error: unknown) => errors.push((error as Error).message),
  });
  assert.deepEqual(errors, ["denied"]);
});

test("meter open: a stale stream is released and never becomes the meter", async () => {
  const stream = fakeStream();
  let ready = 0;
  await helpers.openGuarded({
    open: async () => stream,
    isCurrent: () => false,
    onReady: () => {
      ready++;
    },
    onError: () => assert.fail("no error"),
  });
  assert.equal(ready, 0);
  assert.deepEqual(stream.stopped, [true]);
});

test("meter open: a current stream is handed over untouched", async () => {
  const stream = fakeStream();
  let got: unknown = null;
  await helpers.openGuarded({
    open: async () => stream,
    isCurrent: () => true,
    onReady: (s: unknown) => {
      got = s;
    },
    onError: () => assert.fail("no error"),
  });
  assert.equal(got, stream);
  assert.deepEqual(stream.stopped, []);
});
