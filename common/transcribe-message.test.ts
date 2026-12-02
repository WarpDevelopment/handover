import assert from "node:assert/strict";
import test from "node:test";

import {
  GENERIC_TRANSCRIBE_ERROR,
  MODEL_MISSING_MESSAGE,
  transcribeFailureText,
} from "./transcribe-message";

test("a missing model without error text says the voice model is missing", () => {
  assert.equal(transcribeFailureText({ outcome: "model-missing" }), MODEL_MISSING_MESSAGE);
  assert.match(MODEL_MISSING_MESSAGE, /voice model is missing/);
});

test("an explicit error is shown as is, and an unknown failure gets the generic text", () => {
  assert.equal(transcribeFailureText({ error: "boom", outcome: "model-missing" }), "boom");
  assert.equal(transcribeFailureText({}), GENERIC_TRANSCRIBE_ERROR);
});
