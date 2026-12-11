import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { createHash } from "node:crypto";

import AdmZip from "adm-zip";

import type { DecodedAudioSink } from "../common/handover/audio-redact";
import { sha256Hex } from "../common/handover/canonical";
import { validatePackage } from "../common/handover/validate";
import { buildPackage } from "../common/handover/build-package";
import { assertEdit, parseEdits } from "../common/handover/edits";
import { readSessionInput } from "../common/handover/read-session";
import { exportPackage, moveWithRetry, newPackageId, packageZipName, suggestedZipName } from "./export";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(here, "../test/fixtures/session-synthetic");

test("exports a validating folder and a zip with the same content", async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const result = await exportPackage({
      sessionDir: FIXTURE,
      destZip: path.join(out, "anything.zip"),
      toolVersion: "0.1.0",
      timezone: "Africa/Johannesburg",
      now: () => new Date(Date.UTC(2026, 10, 24, 7, 30, 0)),
      random: () => new Uint8Array(10).fill(7),
    });
    assert.equal(result.ok, true, JSON.stringify(result.validationErrors ?? result.error));
    assert.match(result.packageId!, /^pkg_[0-9A-HJKMNP-TV-Z]{26}$/);
    assert.equal(result.stepCount, 7); // six recorded steps and the Explain step
    assert.match(path.basename(result.folder!), /^save-the-budget-and-open-mail__pkg_[0-9A-Z]{26}\.handover$/);
    assert.deepEqual((await validatePackage(result.folder!)).errors, []);
    assert.match(path.basename(result.zip!), /^handover-save-the-budget-and-open-mail__pkg_[0-9A-Z]{26}\.zip$/);
    assert.equal(packageZipName("a__pkg_X.handover"), "handover-a__pkg_X.zip");

    const zip = new AdmZip(result.zip!);
    const names = zip.getEntries().map((e) => e.entryName);
    const prefix = `${path.basename(result.folder!)}/`;
    for (const want of ["manifest.json", "steps.jsonl", "annotations.jsonl", "gaps.jsonl", "PROCESS.md", "CLAUDE_HANDOFF.md", "README.txt", "media/S01_before_full.png"]) {
      assert.ok(names.includes(prefix + want), `zip has ${want}`);
    }
    assert.ok(names.every((n) => n.startsWith(prefix)), "everything sits under the package folder");
    // The README carries the test-build banner.
    assert.match(zip.readAsText(prefix + "README.txt"), /TEST BUILD — use test data only/);
    // The zip holds exactly the folder's files.
    const onDisk = (await readdir(result.folder!, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).length;
    assert.equal(names.length, onDisk);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("PKG-8: a package that does not validate leaves nothing behind", async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const result = await exportPackage({
      sessionDir: FIXTURE,
      destZip: path.join(out, "anything.zip"),
      toolVersion: "0.1.0",
      timezone: "Africa/Johannesburg",
      now: () => new Date(Date.UTC(2026, 10, 24, 7, 30, 0)),
      random: () => new Uint8Array(10).fill(7),
      validate: async () => ({ ok: false, errors: ["S01: something is wrong"] }),
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.validationErrors, ["S01: something is wrong"]);
    assert.equal(result.folder, undefined);
    assert.equal(result.zip, undefined);
    assert.deepEqual(await readdir(out), [], "no folder, no zip and no scratch folder");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("PKG-8: an earlier export at the same place is not touched when a new one fails", async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const opts = {
      sessionDir: FIXTURE,
      destZip: path.join(out, "anything.zip"),
      toolVersion: "0.1.0",
      timezone: "Africa/Johannesburg",
      now: () => new Date(Date.UTC(2026, 10, 24, 7, 30, 0)),
      random: () => new Uint8Array(10).fill(7),
    };
    const good = await exportPackage(opts);
    assert.equal(good.ok, true);
    const before = await readdir(out);
    const bad = await exportPackage({ ...opts, validate: async () => ({ ok: false, errors: ["x"] }) });
    assert.equal(bad.ok, false);
    assert.deepEqual(await readdir(out), before);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("N6: a rename blocked by EPERM is retried with backoff, then copied, and a real error is not retried", async () => {
  const busy = () => Object.assign(new Error("busy"), { code: "EPERM" });
  const waits: number[] = [];
  let calls = 0;
  await moveWithRetry("a", "b", {
    rename: async () => { if (++calls < 3) throw busy(); },
    sleep: async (ms) => { waits.push(ms); },
  });
  assert.equal(calls, 3);
  assert.deepEqual(waits, [50, 100]);

  const log: string[] = [];
  await moveWithRetry("a", "b", {
    rename: async () => { throw busy(); },
    cp: async (f, t) => { log.push(`cp ${f} ${t}`); },
    rm: async (p) => { log.push(`rm ${p}`); },
    sleep: async () => undefined,
  });
  assert.deepEqual(log, ["cp a b", "rm a"], "falls back to copy then delete");

  let other = 0;
  await assert.rejects(
    () => moveWithRetry("a", "b", { rename: async () => { other++; throw Object.assign(new Error("gone"), { code: "ENOENT" }); } }),
    /gone/,
  );
  assert.equal(other, 1);
});

test("N6: the previous export is kept until the new one is in place, and restored if placing it fails", async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const opts = {
      sessionDir: FIXTURE,
      destZip: path.join(out, "anything.zip"),
      toolVersion: "0.1.0",
      timezone: "Africa/Johannesburg",
      now: () => new Date(Date.UTC(2026, 10, 24, 7, 30, 0)),
      random: () => new Uint8Array(10).fill(7),
    };
    assert.equal((await exportPackage(opts)).ok, true);
    const before = await readdir(out);
    const { rename: realRename } = await import("node:fs/promises");
    // Placing the new folder always fails with a non-retryable error, after the old one was moved aside.
    const failing = await exportPackage({
      ...opts,
      fsOps: { rename: async (from, to) => { if (from.includes(".handover-export-") && /old-/.test(to) === false && !from.includes("old-")) throw new Error("disk full"); await realRename(from, to); } },
    });
    assert.equal(failing.ok, false);
    assert.deepEqual(await readdir(out), before, "the earlier folder and zip are back, nothing else is left");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("N4: the manifest carries the reviewed_at of the session's reviewed.json, not the export time", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const session = path.join(root, "session");
    await cp(FIXTURE, session, { recursive: true });
    await writeFile(path.join(session, "reviewed.json"), JSON.stringify({ reviewed_at: "2026-11-23T08:15:00.000Z", edit_count: 0, narration_sha256: await narrationSha(session) }));
    const result = await exportPackage({
      sessionDir: session,
      destZip: path.join(root, "out", "x.zip"),
      toolVersion: "0.1.0",
      timezone: "Africa/Johannesburg",
      now: () => new Date(Date.UTC(2026, 10, 24, 7, 30, 0)),
      random: () => new Uint8Array(10).fill(7),
    });
    assert.equal(result.ok, true);
    const manifest = JSON.parse(await readFile(path.join(result.folder!, "manifest.json"), "utf8"));
    assert.equal(manifest.privacy.reviewed_at, "2026-11-23T08:15:00.000Z");
    assert.match(manifest.created_at, /^2026-11-24T/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const EXPORT_OPTS = {
  toolVersion: "0.1.0",
  timezone: "Africa/Johannesburg",
  now: () => new Date(Date.UTC(2026, 10, 24, 7, 30, 0)),
  random: () => new Uint8Array(10).fill(7),
};

async function narrationSha(dir: string): Promise<string> {
  return `sha256:${createHash("sha256").update(await readFile(path.join(dir, "narration.json"))).digest("hex")}`;
}

test("D1: a scratch folder that really cannot be removed does not turn a finished export into a failure", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const { rename: realRename, chmod } = await import("node:fs/promises");
    // After the last move the destination folder becomes read-only, so removing the (empty) scratch
    // folder inside it fails with EACCES. The old code let that error escape from `finally`.
    const result = await exportPackage({
      ...EXPORT_OPTS,
      sessionDir: FIXTURE,
      destZip: path.join(out, "x.zip"),
      fsOps: {
        rename: async (from, to) => {
          await realRename(from, to);
          if (to.endsWith(".zip")) await chmod(out, 0o555);
        },
      },
    });
    await chmod(out, 0o755);
    assert.equal(result.ok, true, result.error);
    assert.ok(result.folder && result.zip);
    assert.deepEqual((await validatePackage(result.folder!)).errors, []);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("N1: a copy fallback that fails midway leaves nothing at the destination", async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const r = await exportPackage({
      ...EXPORT_OPTS,
      sessionDir: FIXTURE,
      destZip: path.join(out, "x.zip"),
      fsOps: {
        rename: async () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); },
        cp: async (from, to) => {
          await cp(from, to, { recursive: true }); // the copy lands ...
          throw new Error("disk full midway"); // ... then fails
        },
        delaysMs: [],
      },
    });
    assert.equal(r.ok, false);
    assert.deepEqual(await readdir(out), [], "leftovers: " + (await readdir(out)).join(", "));
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("D2: an export is refused when the narration bytes are not the ones the user reviewed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const session = path.join(root, "session");
    await cp(FIXTURE, session, { recursive: true });
    const marker = { reviewed_at: "2026-11-23T08:15:00.000Z", edit_count: 0, narration_sha256: await narrationSha(session) };
    await writeFile(path.join(session, "reviewed.json"), JSON.stringify(marker));
    const ok = await exportPackage({ ...EXPORT_OPTS, sessionDir: session, destZip: path.join(root, "out", "a.zip") });
    assert.equal(ok.ok, true, ok.error);
    // The narration is changed after review.
    await writeFile(path.join(session, "narration.json"), JSON.stringify({ segments: [{ atMs: 0, endMs: 1, text: "changed" }] }));
    const refused = await exportPackage({ ...EXPORT_OPTS, sessionDir: session, destZip: path.join(root, "out2", "b.zip") });
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? "", /narration changed after you finished reviewing/);
    assert.deepEqual(await readdir(root), ["out", "session"], "nothing was written for the refused export");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("D3: a failed export removes only what it placed and never an earlier export it did not move", async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const opts = { ...EXPORT_OPTS, sessionDir: FIXTURE, destZip: path.join(out, "x.zip") };
    const first = await exportPackage(opts);
    assert.equal(first.ok, true);
    const before = await readdir(out);
    const { rename: realRename } = await import("node:fs/promises");
    // Moving the earlier zip aside fails: the earlier folder was already moved aside, the zip never was.
    const failed = await exportPackage({
      ...opts,
      fsOps: { rename: async (from, to) => { if (from === first.zip) throw new Error("locked"); await realRename(from, to); } },
    });
    assert.equal(failed.ok, false);
    assert.deepEqual(await readdir(out), before, "earlier folder restored, earlier zip untouched");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("D3: when the earlier export cannot be put back, its copy is kept and its path reported", async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const opts = { ...EXPORT_OPTS, sessionDir: FIXTURE, destZip: path.join(out, "x.zip") };
    const first = await exportPackage(opts);
    const { rename: realRename } = await import("node:fs/promises");
    const failed = await exportPackage({
      ...opts,
      fsOps: {
        rename: async (from, to) => {
          if (path.basename(from) === path.basename(first.zip!) && from.includes(".handover-export-") && !from.includes("old-")) throw new Error("disk full");
          if (from.includes("old-folder")) throw new Error("cannot restore");
          await realRename(from, to);
        },
      },
    });
    assert.equal(failed.ok, false);
    const kept = /kept at (.+old-folder)\./.exec(failed.error ?? "");
    assert.ok(kept, failed.error);
    assert.ok((await readdir(kept![1])).includes("manifest.json"), "the earlier folder is still there");
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("N3: a legacy empty edit_comment in edits.jsonl is read as 'comment removed', not an error", async () => {
  const line = JSON.stringify({ edit_id: "e1", at: "2026-11-24T09:00:00Z", op: "edit_comment", annotation_id: "ann_0002", text: "" });
  const read = parseEdits(`${line}\n`);
  assert.equal(read.length, 1);
  // New edits still refuse it.
  assert.throws(() => assertEdit(JSON.parse(line)), /cannot be empty/);
  const { session } = await readSessionInput(FIXTURE, {
    environment: { os: "macos", os_version: "26.1", arch: "arm64", locale: "en-ZA" },
    helper: { present: true },
    captureBackend: "x",
  });
  const files = await buildPackage(session, read, {
    package_id: "pkg_01KAT8ZJ3Q5R7M9N2B4C6D8E0F", exported_at: "2026-11-24T09:30:00+02:00", timezone: "Africa/Johannesburg", tool_version: "0.1.0",
  });
  const annotations = new TextDecoder().decode(files.get("annotations.jsonl"));
  assert.ok(!annotations.includes('"kind":"comment"'), "the comment is gone");
  assert.ok(!new TextDecoder().decode(files.get("steps.jsonl")).includes('"why"'));
});

test("an unreadable session reports an error instead of throwing", async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const result = await exportPackage({ sessionDir: path.join(out, "missing"), destZip: path.join(out, "x.zip"), toolVersion: "0.1.0" });
    assert.equal(result.ok, false);
    assert.ok(result.error);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("the suggested name is exactly the zip name that is written for the same package id", async () => {
  const id = newPackageId(new Date("2026-11-24T10:00:00Z"), new Uint8Array(10).fill(3));
  assert.match(id, /^pkg_[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.equal(suggestedZipName("Save the Budget", id), `handover-save-the-budget__${id}.zip`);

  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-name-"));
  try {
    const title = "Save the budget and open mail"; // the fixture's process title
    const result = await exportPackage({ sessionDir: FIXTURE, destZip: path.join(out, "typed-name.zip"), toolVersion: "0.1.0", packageId: id });
    assert.equal(result.ok, true, JSON.stringify(result.validationErrors ?? result.error));
    assert.equal(result.packageId, id);
    assert.equal(path.basename(result.zip!), suggestedZipName(title, id));
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

/** A copy of the fixture session with one narration segment (the whole 20 s) saved by the recorder. */
async function sessionWithAudio(root: string): Promise<{ session: string; audio: Buffer }> {
  const session = path.join(root, "session");
  await cp(FIXTURE, session, { recursive: true });
  const audio = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6]); // a WebM header and some bytes
  await mkdir(path.join(session, "audio"), { recursive: true });
  await writeFile(path.join(session, "audio", "segment-0001.webm"), audio);
  await writeFile(
    path.join(session, "audio.json"),
    JSON.stringify({
      version: 2,
      narrationLanguage: "en",
      segments: [{ file: "audio/segment-0001.webm", sessionStartMs: 0, sessionEndMs: 20000, bytes: audio.byteLength }],
    }),
  );
  return { session, audio };
}

/** A stand-in for decode.ts: delivers `samples` to the sink in chunks, as the app's decoder does. */
function decodeSamples(samples: Float32Array, chunk = 256 * 1024) {
  return async (_file: string, sink: DecodedAudioSink) => {
    sink.begin(samples.length);
    for (let offset = 0; offset < samples.length; offset += chunk) sink.chunk(offset, samples.subarray(offset, offset + chunk));
  };
}

/** A stand-in for Chromium's decoder: 20 s of a constant, clearly non-silent level at 16 kHz. */
const fakeDecode = decodeSamples(new Float32Array(20 * 16000).fill(0.5));

/** The 16-bit sample of a mono 16 kHz WAV at `ms`. */
function wavSampleAt(wav: Buffer, ms: number): number {
  return wav.readInt16LE(44 + Math.floor((ms / 1000) * 16000) * 2);
}

test("narration audio stays out of the package unless the person asks for it", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const { session } = await sessionWithAudio(root);
    let decoded = 0;
    const result = await exportPackage({
      ...EXPORT_OPTS,
      sessionDir: session,
      destZip: path.join(root, "out", "x.zip"),
      decodeAudio: async (file, sink) => (decoded++, fakeDecode(file, sink)),
    });
    assert.equal(result.ok, true, JSON.stringify(result.validationErrors ?? result.error));
    assert.equal(decoded, 0, "the audio is not even read");
    const zip = new AdmZip(result.zip!);
    assert.ok(zip.getEntries().every((e) => !e.entryName.includes("/audio/")), "no audio in the zip");
    const prefix = `${path.basename(result.folder!)}/`;
    const manifest = JSON.parse(zip.readAsText(prefix + "manifest.json")) as { media: { audio_included: boolean; audio?: unknown } };
    assert.equal(manifest.media.audio_included, false);
    assert.equal(manifest.media.audio, undefined);
    assert.doesNotMatch(zip.readAsText(prefix + "CLAUDE_HANDOFF.md"), /audio\//);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("includeAudio puts WAV audio in the package with paused time silenced, never the recorded file", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const { session } = await sessionWithAudio(root);
    const result = await exportPackage({
      ...EXPORT_OPTS,
      sessionDir: session,
      destZip: path.join(root, "out", "x.zip"),
      includeAudio: true,
      decodeAudio: fakeDecode,
    });
    assert.equal(result.ok, true, JSON.stringify(result.validationErrors ?? result.error));
    assert.deepEqual((await validatePackage(result.folder!)).errors, []);
    const zip = new AdmZip(result.zip!);
    const prefix = `${path.basename(result.folder!)}/`;
    assert.equal(zip.getEntry(prefix + "audio/segment-0001.webm"), null, "the recorded WebM is not in the package");
    const wav = zip.readFile(prefix + "audio/segment-0001.wav")!;
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.readUInt32LE(24), 16000);
    // The fixture pauses from 13 s to 15 s; silence is padded by 250 ms on each side.
    for (const ms of [12800, 13000, 14000, 14999, 15200]) assert.equal(wavSampleAt(wav, ms), 0, `silent at ${ms} ms`);
    for (const ms of [1000, 12700, 15300, 19000]) assert.notEqual(wavSampleAt(wav, ms), 0, `audible at ${ms} ms`);
    const manifest = JSON.parse(zip.readAsText(prefix + "manifest.json")) as {
      media: {
        audio_included: boolean;
        audio: { format: string; segments: { path: string; t_start_ms: number; t_end_ms: number }[]; silenced: { t_start_ms: number; t_end_ms: number }[] };
      };
      files: { path: string }[];
    };
    assert.equal(manifest.media.audio_included, true);
    assert.equal(manifest.media.audio.format, "wav");
    assert.deepEqual(manifest.media.audio.segments, [{ path: "audio/segment-0001.wav", t_start_ms: 0, t_end_ms: 20000 }]);
    assert.deepEqual(manifest.media.audio.silenced, [{ t_start_ms: 12750, t_end_ms: 15250 }]);
    assert.ok(manifest.files.some((f) => f.path === "audio/segment-0001.wav"), "the manifest lists the audio file");
    const handoff = zip.readAsText(prefix + "CLAUDE_HANDOFF.md");
    assert.match(handoff, /audio\/: the person's narration audio \(WAV, 16 kHz mono\)/);
    assert.match(handoff, /transcript of it is the narration in annotations\.jsonl/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("includeAudio fails closed: no decoder, or a decode error, exports nothing", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const { session } = await sessionWithAudio(root);
    const out = path.join(root, "out");
    const noDecoder = await exportPackage({ ...EXPORT_OPTS, sessionDir: session, destZip: path.join(out, "x.zip"), includeAudio: true });
    assert.equal(noDecoder.ok, false);
    const broken = await exportPackage({
      ...EXPORT_OPTS,
      sessionDir: session,
      destZip: path.join(out, "x.zip"),
      includeAudio: true,
      decodeAudio: async () => {
        throw new Error("Audio decoder returned 10 of 20 samples.");
      },
    });
    assert.equal(broken.ok, false);
    assert.match(broken.error ?? "", /Could not prepare the narration audio \(segment-0001\).*without "Include narration audio"/);
    assert.deepEqual(await readdir(out).catch(() => []), [], "nothing is left at the destination");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("includeAudio on a session with no saved audio exports without audio", async () => {
  const out = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const result = await exportPackage({ ...EXPORT_OPTS, sessionDir: FIXTURE, destZip: path.join(out, "x.zip"), includeAudio: true });
    assert.equal(result.ok, true, JSON.stringify(result.validationErrors ?? result.error));
    const manifest = JSON.parse(await readFile(path.join(result.folder!, "manifest.json"), "utf8")) as { media: { audio_included: boolean } };
    assert.equal(manifest.media.audio_included, false);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test("validate: audio_included must match the audio files in the package", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const { session } = await sessionWithAudio(root);
    const result = await exportPackage({ ...EXPORT_OPTS, sessionDir: session, destZip: path.join(root, "out", "x.zip"), includeAudio: true, decodeAudio: fakeDecode });
    assert.equal(result.ok, true);
    const file = path.join(result.folder!, "manifest.json");
    const manifest = JSON.parse(await readFile(file, "utf8")) as { media: { audio_included: boolean } };
    manifest.media.audio_included = false;
    await writeFile(file, JSON.stringify(manifest));
    assert.ok(
      (await validatePackage(result.folder!)).errors.includes("media: audio_included is false but the package holds audio files"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** Export a package with audio, let `tamper` change it, and return the validation errors. */
type AudioManifest = { media: Record<string, unknown>; files: { path: string; sha256: string; bytes: number }[] };

/** The validator checks the audio files that manifest.files lists, so the tests change that list. */
async function audioPackageErrors(tamper: (folder: string, manifest: AudioManifest) => Promise<void>): Promise<string[]> {
  const root = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const { session } = await sessionWithAudio(root);
    const result = await exportPackage({ ...EXPORT_OPTS, sessionDir: session, destZip: path.join(root, "out", "x.zip"), includeAudio: true, decodeAudio: fakeDecode });
    assert.equal(result.ok, true, JSON.stringify(result.validationErrors ?? result.error));
    const file = path.join(result.folder!, "manifest.json");
    const manifest = JSON.parse(await readFile(file, "utf8")) as AudioManifest;
    await tamper(result.folder!, manifest);
    await writeFile(file, JSON.stringify(manifest));
    return (await validatePackage(result.folder!)).errors;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("validate: audio_included true with no audio files in the package is an error", async () => {
  const errors = await audioPackageErrors(async (folder, manifest) => {
    await rm(path.join(folder, "audio"), { recursive: true, force: true });
    manifest.files = manifest.files.filter((f) => !f.path.startsWith("audio/"));
  });
  assert.ok(errors.includes("media: audio_included is true but the package holds no audio files"), errors.join("\n"));
});

test("validate: audio_included true without media.audio is an error", async () => {
  const errors = await audioPackageErrors(async (_folder, manifest) => {
    delete manifest.media.audio;
  });
  assert.ok(errors.includes("media: audio_included is true but media.audio is missing"), errors.join("\n"));
});

test("validate: media.audio without audio_included true is an error", async () => {
  const errors = await audioPackageErrors(async (folder, manifest) => {
    manifest.media.audio_included = false;
    await rm(path.join(folder, "audio"), { recursive: true, force: true });
    manifest.files = manifest.files.filter((f) => !f.path.startsWith("audio/"));
  });
  assert.ok(errors.includes("media: media.audio is set but audio_included is not true"), errors.join("\n"));
});

test("validate: an audio file that media.audio.segments does not list is an error", async () => {
  const errors = await audioPackageErrors(async (folder, manifest) => {
    const extra = Buffer.alloc(44);
    await writeFile(path.join(folder, "audio", "segment-9999.wav"), extra);
    manifest.files.push({ path: "audio/segment-9999.wav", sha256: sha256Hex(extra), bytes: extra.length });
  });
  assert.ok(errors.includes("media: media.audio.segments does not list exactly the audio files in the package"), errors.join("\n"));
});

test("includeAudio fails closed when the decoded audio is shorter than the segment (a lost chunk)", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const { session } = await sessionWithAudio(root);
    const out = path.join(root, "out");
    const result = await exportPackage({
      ...EXPORT_OPTS,
      sessionDir: session,
      destZip: path.join(out, "x.zip"),
      includeAudio: true,
      // The segment lasted 20 s; 18 s decoded means 2 s of audio is missing somewhere.
      decodeAudio: decodeSamples(new Float32Array(18 * 16000).fill(0.5)),
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /segment-0001.*18000 ms of audio but the segment lasted 20000 ms/);
    assert.deepEqual(await readdir(out).catch(() => []), [], "nothing is left at the destination");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("includeAudio exports the single audio.webm of a recording made before segments existed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "handover-export-"));
  try {
    const session = path.join(root, "session");
    await cp(FIXTURE, session, { recursive: true });
    const { startedAt } = JSON.parse(await readFile(path.join(session, "session.json"), "utf8")) as { startedAt: number };
    const audio = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
    // The old format: one file at the session root and no segments list.
    await writeFile(path.join(session, "audio.webm"), audio);
    await writeFile(
      path.join(session, "audio.json"),
      JSON.stringify({ file: "audio.webm", startEpoch: startedAt, stopEpoch: startedAt + 20000, durationMs: 20000, bytes: audio.byteLength }),
    );
    const result = await exportPackage({ ...EXPORT_OPTS, sessionDir: session, destZip: path.join(root, "out", "x.zip"), includeAudio: true, decodeAudio: fakeDecode });
    assert.equal(result.ok, true, JSON.stringify(result.validationErrors ?? result.error));
    const manifest = JSON.parse(await readFile(path.join(result.folder!, "manifest.json"), "utf8")) as {
      media: { audio_included: boolean; audio?: { segments: { path: string; t_start_ms: number; t_end_ms: number }[] } };
    };
    assert.equal(manifest.media.audio_included, true, "the person asked for the audio, so it must not be left out without a word");
    assert.deepEqual(manifest.media.audio?.segments, [{ path: "audio/segment-0001.wav", t_start_ms: 0, t_end_ms: 20000 }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
