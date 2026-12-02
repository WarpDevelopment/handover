import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { narrationResultLabel } from "../common/narration";
import { deleteSession, listSessions } from "./sessions";

test("session size includes every artifact and deletion removes the whole directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "handover-sessions-"));
  const previousRoot = process.env.HANDOVER_SESSIONS_DIR;
  process.env.HANDOVER_SESSIONS_DIR = root;

  try {
    const id = "storage-test";
    const dir = path.join(root, id);
    await mkdir(path.join(dir, "video-frames"), { recursive: true });
    await mkdir(path.join(dir, "frames"), { recursive: true });
    await mkdir(path.join(dir, "audio"), { recursive: true });

    const artifacts: [string, string | Uint8Array][] = [
      ["session.json", JSON.stringify({ id, startedAt: 1_000, stoppedAt: 2_000 })],
      ["video.webm", Buffer.alloc(17, 1)],
      [
        "audio.json",
        JSON.stringify({
          version: 2,
          segments: [{ file: "audio/segment-0001.webm" }, { file: "audio/segment-0002.webm" }],
        }),
      ],
      [path.join("audio", "segment-0001.webm"), Buffer.alloc(19, 2)],
      [path.join("audio", "segment-0002.webm"), Buffer.alloc(13, 2)],
      [path.join("video-frames", "frame_000001.jpg"), Buffer.alloc(23, 3)],
      [path.join("frames", "event_1000.jpg"), Buffer.alloc(29, 4)],
    ];
    for (const [file, data] of artifacts) await writeFile(path.join(dir, file), data);

    const [summary] = await listSessions();
    const expectedBytes = artifacts.reduce(
      (sum, [, data]) => sum + (typeof data === "string" ? Buffer.byteLength(data) : data.byteLength),
      0,
    );
    assert.equal(summary?.sizeBytes, expectedBytes);
    assert.equal(summary?.hasAudio, true);
    assert.equal(summary?.narrationLanguage, "en");
    assert.equal(summary?.reviewed, false, "SEC-2: a recording nobody reviewed cannot be exported");
    // The summary carries only recording facts: no analysis/skill/automation/import state.
    assert.deepEqual(Object.keys(summary ?? {}).sort(), [
      "durationMs",
      "hasAudio",
      "hasNarration",
      "hasVideo",
      "id",
      "narrationAttempted",
      "narrationLanguage",
      "narrationQuality",
      "narrationSegmentCount",
      "narrationUpdatedAt",
      "processed",
      "reviewed",
      "sizeBytes",
      "startedAt",
      "stoppedAt",
    ]);

    await deleteSession(id);
    await assert.rejects(access(dir), { code: "ENOENT" });
  } finally {
    if (previousRoot === undefined) delete process.env.HANDOVER_SESSIONS_DIR;
    else process.env.HANDOVER_SESSIONS_DIR = previousRoot;
    await rm(root, { recursive: true, force: true });
  }
});

// Item 2 (rows 6, 7): the marker a session leaves when Narrate was on and nothing was saved.
test("item 2: an attempted-but-empty narration is not shown as audio waiting for transcription", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "handover-sessions-"));
  const previousRoot = process.env.HANDOVER_SESSIONS_DIR;
  process.env.HANDOVER_SESSIONS_DIR = root;
  try {
    const write = async (id: string, audio: unknown) => {
      const dir = path.join(root, id);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "session.json"), JSON.stringify({ id, startedAt: 1_000, stoppedAt: 2_000 }));
      if (audio !== undefined) await writeFile(path.join(dir, "audio.json"), JSON.stringify(audio));
    };
    await write("attempted", { version: 2, narrationLanguage: "en", segments: [], attempted: true });
    await write("narrate-off", undefined);

    const byId = new Map((await listSessions()).map((s) => [s.id, s]));
    const attempted = byId.get("attempted");
    assert.equal(attempted?.hasAudio, false, "nothing to transcribe: no Transcribe button");
    assert.equal(attempted?.narrationAttempted, true);
    assert.equal(
      narrationResultLabel({
        hasNarration: attempted?.hasNarration ?? false,
        hasAudio: attempted?.hasAudio ?? false,
        segmentCount: attempted?.narrationSegmentCount ?? null,
        narrationAttempted: attempted?.narrationAttempted,
      }),
      "Voice was on but nothing was recorded",
    );
    const off = byId.get("narrate-off");
    assert.equal(off?.hasAudio, false);
    assert.equal(off?.narrationAttempted, false);
  } finally {
    if (previousRoot === undefined) delete process.env.HANDOVER_SESSIONS_DIR;
    else process.env.HANDOVER_SESSIONS_DIR = previousRoot;
    await rm(root, { recursive: true, force: true });
  }
});
