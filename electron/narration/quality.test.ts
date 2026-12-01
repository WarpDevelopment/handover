import assert from "node:assert/strict";
import test from "node:test";

import { readNarrationQuality } from "../sessions";
import {
  isTooQuiet,
  mergeQuality,
  selectNarrationSegments,
  signalLevelsDb,
} from "./transcribe";

const silent = [{ start: 0, end: 10 }];

test("a chunk with text that the silence gate drops is counted", () => {
  const raw = [
    { timestamp: [0, 4], text: "open the invoice page" },
    { timestamp: [4, 8], text: "then click save" },
  ];
  const out = selectNarrationSegments(raw, silent, 0, 10);
  assert.equal(out.segments.length, 0);
  assert.equal(out.droppedQuietChunks, 2);
});

test("boilerplate and empty chunks are not counted as dropped speech", () => {
  const raw = [
    { timestamp: [0, 4], text: "Thank you" },
    { timestamp: [4, 8], text: "..." },
  ];
  assert.equal(selectNarrationSegments(raw, silent, 0, 10).droppedQuietChunks, 0);
});

test("kept chunks are not counted as dropped", () => {
  const out = selectNarrationSegments([{ timestamp: [0, 4], text: "hello there" }], [], 0, 10);
  assert.equal(out.segments.length, 1);
  assert.equal(out.droppedQuietChunks, 0);
});

test("too quiet only when text was dropped and nothing was kept", () => {
  assert.equal(isTooQuiet(0, 2), true);
  assert.equal(isTooQuiet(1, 2), false);
  assert.equal(isTooQuiet(0, 0), false);
});

test("signalLevelsDb reports peak and rms in dBFS", () => {
  const samples = new Float32Array(16_000);
  for (let i = 0; i < samples.length; i++) samples[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / 16_000);
  const { peakDb, rmsDb } = signalLevelsDb(samples);
  assert.ok(peakDb !== null && Math.abs(peakDb - -20) < 0.2, `peak ${peakDb}`);
  assert.ok(rmsDb !== null && Math.abs(rmsDb - -23) < 0.2, `rms ${rmsDb}`);
  assert.deepEqual(signalLevelsDb(new Float32Array(100)), { peakDb: null, rmsDb: null });
});

test("mergeQuality adds dropped chunks and keeps the loudest levels", () => {
  const a = { droppedQuietChunks: 1, peakDb: -40, rmsDb: -50 };
  const b = { droppedQuietChunks: 2, peakDb: -30, rmsDb: null };
  assert.deepEqual(mergeQuality(undefined, a), a);
  assert.deepEqual(mergeQuality(a, b), { droppedQuietChunks: 3, peakDb: -30, rmsDb: -50 });
});

test("readNarrationQuality accepts new files and tolerates old or malformed ones", () => {
  assert.equal(readNarrationQuality(undefined), null);
  assert.equal(readNarrationQuality("x"), null);
  assert.equal(readNarrationQuality({ peakDb: -3 }), null);
  assert.deepEqual(readNarrationQuality({ droppedQuietChunks: 2, peakDb: -40, rmsDb: "x" }), {
    droppedQuietChunks: 2,
    peakDb: -40,
    rmsDb: null,
  });
});
