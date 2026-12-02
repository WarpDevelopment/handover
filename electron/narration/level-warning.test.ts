import assert from "node:assert/strict";
import test from "node:test";

import { narrationLevelLog } from "./transcribe";

// Item 3 (row 6): decided from the decoded samples, never from the level tap.
test("item 3: decoded audio below the dead line logs a silence warning", () => {
  assert.deepEqual(narrationLevelLog(0, 0, { peakDb: null, rmsDb: null }), {
    level: "warn",
    text: "narration segment is silent: decoded peak -inf dBFS, rms -inf dBFS (dead line -80 dBFS)",
  });
  assert.equal(narrationLevelLog(0, 0, { peakDb: -92.5, rmsDb: -101 })?.level, "warn");
  assert.match(narrationLevelLog(0, 2, { peakDb: -92.5, rmsDb: -101 })?.text ?? "", /is silent/);
});

test("item 3: the existing too-quiet and dropped-chunk lines are unchanged", () => {
  assert.deepEqual(narrationLevelLog(0, 2, { peakDb: -40, rmsDb: -48 }), {
    level: "warn",
    text: "narration looks too quiet: 2 chunks with text dropped, peak -40.0 dBFS, rms -48.0 dBFS",
  });
  assert.deepEqual(narrationLevelLog(3, 1, { peakDb: -20, rmsDb: -30 }), {
    level: "info",
    text: "silence gate dropped 1 chunks with text, peak -20.0 dBFS, rms -30.0 dBFS",
  });
  assert.equal(narrationLevelLog(3, 0, { peakDb: -20, rmsDb: -30 }), null);
  assert.equal(narrationLevelLog(0, 0, { peakDb: -80, rmsDb: -90 }), null);
});
