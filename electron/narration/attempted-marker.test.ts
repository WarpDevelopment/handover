import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { NarrationManager } from "./manager";

// Item 2 (rows 6, 7): a session whose audio.json only marks that the microphone
// was tried has nothing to transcribe, so Analyze must not try (and warn).
test("item 2: analysis skips transcription for an attempted-but-empty narration", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "handover-marker-"));
  const previousRoot = process.env.HANDOVER_SESSIONS_DIR;
  process.env.HANDOVER_SESSIONS_DIR = root;
  try {
    const id = "attempted";
    const dir = path.join(root, id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "session.json"), JSON.stringify({ id, startedAt: 1_000, stoppedAt: 2_000 }));
    await writeFile(
      path.join(dir, "audio.json"),
      JSON.stringify({ version: 2, narrationLanguage: "en", segments: [], attempted: true }),
    );
    const manager = new NarrationManager(() => undefined);
    assert.deepEqual(await manager.ensureTranscribedForAnalysis(id), { ok: true });
  } finally {
    if (previousRoot === undefined) delete process.env.HANDOVER_SESSIONS_DIR;
    else process.env.HANDOVER_SESSIONS_DIR = previousRoot;
    await rm(root, { recursive: true, force: true });
  }
});
