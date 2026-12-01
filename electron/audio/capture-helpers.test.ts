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
