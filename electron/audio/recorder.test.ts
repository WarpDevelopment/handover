import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AudioRecorder } from "./recorder";

/**
 * A stand-in for the hidden capture window. It answers "audio:start" with a start and one chunk
 * of audio, and "audio:stop" with a stop, through the recorder's own IPC handlers.
 */
function fakeCaptureWindow(recorder: AudioRecorder, chunkBytes = 80_190) {
  // The handlers are private; the test drives them the way ipcMain would.
  const handlers = recorder as unknown as Record<string, (...args: unknown[]) => void>;
  const sent: string[] = [];
  const webContents = {
    send(channel: string, payload: { id: string }) {
      sent.push(channel);
      const event = { sender: webContents };
      if (channel === "audio:start") {
        queueMicrotask(() => {
          handlers.onStarted(event, payload.id, Date.now(), { id: "default", label: "Test microphone" });
          if (chunkBytes > 0) handlers.onChunk(event, payload.id, new Uint8Array(chunkBytes).fill(1));
        });
      } else if (channel === "audio:stop") {
        queueMicrotask(() => handlers.onStopped(event, payload.id, Date.now()));
      }
    },
  };
  const win = { isDestroyed: () => false, webContents };
  const internals = recorder as unknown as { win: unknown; readyTask: Promise<void> };
  internals.win = win;
  internals.readyTask = Promise.resolve();
  return { event: { sender: webContents }, sent, handlers };
}

test("a microphone error after audio arrived keeps the segment and lists it in audio.json", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "handover-audio-"));
  try {
    const recorder = new AudioRecorder();
    const capture = fakeCaptureWindow(recorder);
    const ended: unknown[] = [];
    const session = recorder.createSession((event) => ended.push(event));
    await session.start(dir, Date.now(), "en");
    await session.enable();

    // The device is pulled out: the capture window reports an error for the active segment.
    capture.handlers.onError(capture.event, "segment-0001", "The device was disconnected.", "NotReadableError");
    // finishUnexpected → disable() runs without being awaited; wait for it to report the end.
    for (let i = 0; i < 100 && ended.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(ended.length, 1, "the recorder reports that capture ended");
    assert.ok(capture.sent.includes("audio:stop"), "disable() asked the capture window to stop");

    const manifest = await session.finish(null);
    assert.ok(manifest, "the session keeps an audio manifest");
    const onDisk = JSON.parse(await readFile(path.join(dir, "audio.json"), "utf8")) as {
      segments: { file: string; bytes: number }[];
    };
    assert.deepEqual(
      onDisk.segments.map((s) => [s.file, s.bytes]),
      [["audio/segment-0001.webm", 80_190]],
      "the audio recorded before the error is kept",
    );
    assert.ok(existsSync(path.join(dir, "audio", "segment-0001.webm")), "the segment file stays on disk");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a microphone error before any audio arrived discards the empty segment", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "handover-audio-"));
  try {
    const recorder = new AudioRecorder();
    // This window starts the segment but sends no audio.
    const capture = fakeCaptureWindow(recorder, 0);
    const ended: unknown[] = [];
    const session = recorder.createSession((event) => ended.push(event));
    await session.start(dir, Date.now(), "en");
    await session.enable();

    capture.handlers.onError(capture.event, "segment-0001", "The device was disconnected.", "NotReadableError");
    for (let i = 0; i < 100 && ended.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(ended.length, 1);

    await session.finish(null);
    assert.ok(!existsSync(path.join(dir, "audio", "segment-0001.webm")), "an empty segment is removed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
