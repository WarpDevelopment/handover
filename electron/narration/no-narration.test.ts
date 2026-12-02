import assert from "node:assert/strict";
import test from "node:test";

import {
  MODEL_MISSING_ERROR,
  NO_NARRATION_ERROR,
  shouldWarnCachedTranscriptionFailure,
  transcribeIfCachedWith,
  type CachedTranscriptionResult,
} from "./no-narration";

async function runWith(result: CachedTranscriptionResult, modelCached = true): Promise<unknown[][]> {
  const warnings: unknown[][] = [];
  await transcribeIfCachedWith(
    {
      modelCached: () => modelCached,
      hasAudio: () => true,
      isValidSessionId: () => true,
      transcribe: async () => result,
      warn: (...args) => warnings.push(args),
    },
    "/sessions/20261124-143433",
  );
  return warnings;
}

test("the call site: a session with no audio.json logs no warning, a real failure logs one", async () => {
  assert.deepEqual(await runWith({ ok: false, error: NO_NARRATION_ERROR }), []);
  assert.deepEqual(await runWith({ ok: false, outcome: "model-missing" }), []);
  assert.deepEqual(await runWith({ ok: true }), []);
  assert.deepEqual(await runWith({ ok: false, error: "Could not read narration metadata: boom" }), [
    ["cached narration transcription failed:", "Could not read narration metadata: boom"],
  ]);
});

async function missingModelRun(hasAudio: boolean, validId = true): Promise<{ warnings: unknown[][]; called: boolean }> {
  const warnings: unknown[][] = [];
  let called = false;
  await transcribeIfCachedWith(
    {
      modelCached: () => false,
      modelDir: () => "/app/resources/models",
      hasAudio: () => hasAudio,
      isValidSessionId: () => validId,
      transcribe: async () => { called = true; return { ok: true }; },
      warn: (...args) => warnings.push(args),
    },
    "/sessions/20261124-143433",
  );
  return { warnings, called };
}

test("a session with audio and no model logs one warning naming the model folder", async () => {
  const { warnings, called } = await missingModelRun(true);
  assert.equal(called, false);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0].join(" ")), /\/app\/resources\/models/);
});

test("a Narrate-off session (no audio) or an invalid id logs nothing when the model is missing", async () => {
  assert.deepEqual((await missingModelRun(false)).warnings, []);
  assert.deepEqual((await missingModelRun(true, false)).warnings, []);
});

test("a model-missing result from the transcriber carries the clear error text", () => {
  assert.match(MODEL_MISSING_ERROR("/m"), /voice model is missing/);
  assert.match(MODEL_MISSING_ERROR("/m"), /\/m/);
});

test("the call site never transcribes when the model is not cached or the id is invalid", async () => {
  let called = false;
  const deps = {
    modelCached: () => false,
    hasAudio: () => true,
    isValidSessionId: () => true,
    transcribe: async () => { called = true; return { ok: true }; },
    warn: () => undefined,
  };
  await transcribeIfCachedWith(deps, "/s/20261124-143433");
  await transcribeIfCachedWith({ ...deps, modelCached: () => true, isValidSessionId: () => false }, "/s/bad");
  assert.equal(called, false);
});

test("a recording with no narration does not warn", () => {
  assert.equal(
    shouldWarnCachedTranscriptionFailure({ ok: false, error: NO_NARRATION_ERROR }),
    false,
  );
});

test("a missing model and a success do not warn", () => {
  assert.equal(shouldWarnCachedTranscriptionFailure({ ok: false, outcome: "model-missing" }), false);
  assert.equal(shouldWarnCachedTranscriptionFailure({ ok: true }), false);
});

test("a real transcription failure still warns", () => {
  assert.equal(
    shouldWarnCachedTranscriptionFailure({ ok: false, error: "Could not read narration metadata: boom" }),
    true,
  );
  assert.equal(
    shouldWarnCachedTranscriptionFailure({ ok: false, error: "One or more saved narration segments are missing." }),
    true,
  );
});
