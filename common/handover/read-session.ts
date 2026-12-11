// Reads a recorded session folder into the `SessionInput` that `buildPackage` consumes.
// Plain `node:fs`, no Electron, so tests and the exporter share it.

import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { NarrationTranscript } from "../narration";
import type { RecEvent, SessionMeta } from "../types";
import { sha256Hex, slugify } from "./canonical";
import { parseEdits } from "./edits";
import { HELPER_FILE, parseHelperStatus } from "./helper";
import type {
  AudioSegmentInput,
  Edit,
  HelperStatus,
  ProcessInfo,
  SessionEnvironment,
  SessionInput,
  ShotEntry,
} from "./types";

export const SHOTS_FILE = "shots.json";
export const SHOTS_DIR = "shots";
export const PROCESS_FILE = "process.json";
export const EDITS_FILE = "edits.jsonl";

async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export function defaultProcessInfo(meta: SessionMeta): ProcessInfo {
  return {
    title: `Recorded process ${meta.id}`,
    goal: "",
    done_when: "",
    trigger: { kind: "unknown", text: "" },
    position: "unknown",
  };
}

/** Merge the optional `process.json` (the start sheet) over the defaults. */
function mergeProcess(meta: SessionMeta, raw: string | null): ProcessInfo {
  const base = defaultProcessInfo(meta);
  if (!raw) return base;
  const p = JSON.parse(raw) as Partial<ProcessInfo>;
  const title = typeof p.title === "string" && p.title.trim() ? p.title.trim() : base.title;
  return {
    title,
    goal: typeof p.goal === "string" ? p.goal : "",
    done_when: typeof p.done_when === "string" ? p.done_when : "",
    trigger: {
      kind: p.trigger?.kind ?? "unknown",
      text: typeof p.trigger?.text === "string" ? p.trigger.text : "",
    },
    position: typeof p.position === "string" && p.position.trim() ? p.position.trim() : "unknown",
  };
}

/** The single audio file of a recording made before audio was saved in segments. */
const LEGACY_AUDIO_FILE = "audio.webm";

/**
 * The narration audio segments listed in `audio.json`, with their place on the session timeline.
 * A segment whose file is missing is skipped; a path that leaves the session's `audio/` folder is
 * ignored. A legacy single-file `audio.json` (no `segments`) is one segment. `startedAt` is
 * `session.json.startedAt`, used when a segment has no `sessionStartMs`.
 */
export async function readSessionAudio(dir: string, startedAt: number): Promise<AudioSegmentInput[]> {
  const raw = await readOptional(path.join(dir, "audio.json"));
  if (!raw) return [];
  const parsed = JSON.parse(raw) as { segments?: unknown } & Record<string, unknown>;
  const list = Array.isArray(parsed.segments) ? (parsed.segments as Record<string, unknown>[]) : [parsed];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const out: AudioSegmentInput[] = [];
  for (const segment of list) {
    const file = segment.file;
    if (typeof file !== "string") continue;
    // A recording made before segments existed (before 28 July) has one audio.webm at the session
    // root. It is that recording's only segment, so it gets the first segment's name.
    const legacy = file === LEGACY_AUDIO_FILE;
    const m = legacy ? null : /^audio\/([A-Za-z0-9._-]+)\.webm$/.exec(file);
    if (!legacy && !m) continue;
    const name = legacy ? "segment-0001" : m![1];
    const startEpoch = num(segment.startEpoch);
    const tStartMs = num(segment.sessionStartMs) ?? (startEpoch !== undefined ? startEpoch - startedAt : undefined);
    const durationMs = num(segment.durationMs);
    const tEndMs = num(segment.sessionEndMs) ?? (tStartMs !== undefined && durationMs !== undefined ? tStartMs + durationMs : undefined);
    // Without a place on the timeline the build cannot tell which parts to silence: leave it out.
    if (tStartMs === undefined || tEndMs === undefined || tEndMs < tStartMs) continue;
    const source = path.join(dir, file);
    try {
      await stat(source);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    out.push({ name, source, tStartMs: Math.round(tStartMs), tEndMs: Math.round(tEndMs) });
  }
  return out;
}

export async function readSessionInput(
  dir: string,
  extras: {
    environment: SessionEnvironment;
    helper: HelperStatus;
    captureBackend: string;
  },
  options: { includeAudio?: boolean } = {},
): Promise<{ session: SessionInput; edits: Edit[]; narrationSha256: string }> {
  const meta = JSON.parse(await readFile(path.join(dir, "session.json"), "utf8")) as SessionMeta;
  const eventsRaw = (await readOptional(path.join(dir, "events.jsonl"))) ?? "";
  const events = eventsRaw
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as RecEvent);
  const shotsRaw = await readOptional(path.join(dir, SHOTS_FILE));
  const shots = shotsRaw ? (JSON.parse(shotsRaw) as ShotEntry[]) : [];
  const files = new Map<string, Uint8Array>();
  for (const s of shots) {
    if (s.file.includes("..") || path.isAbsolute(s.file)) continue; // stay inside the session
    try {
      files.set(s.file, await readFile(path.join(dir, s.file)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  // The exact bytes the build uses are hashed, so the export can check them against what the user reviewed.
  let narrationBytes: Buffer | null = null;
  try {
    narrationBytes = await readFile(path.join(dir, "narration.json"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const narrationRaw = narrationBytes ? narrationBytes.toString("utf8") : null;
  const narrationSha256 = narrationBytes ? `sha256:${sha256Hex(narrationBytes)}` : "absent";
  const narration = narrationRaw
    ? ((JSON.parse(narrationRaw) as NarrationTranscript).segments ?? [])
    : [];
  const process = mergeProcess(meta, await readOptional(path.join(dir, PROCESS_FILE)));
  const edits = parseEdits((await readOptional(path.join(dir, EDITS_FILE))) ?? "");
  // The helper status saved when the recording stopped wins over the caller's fallback.
  const helperRaw = await readOptional(path.join(dir, HELPER_FILE));
  const helper = helperRaw ? parseHelperStatus(helperRaw) : extras.helper;
  const audio = options.includeAudio ? await readSessionAudio(dir, meta.startedAt) : [];
  return {
    session: {
      meta,
      events,
      shots,
      files,
      narration,
      process,
      ...extras,
      helper,
      ...(audio.length > 0 ? { audio } : {}),
    },
    edits,
    narrationSha256,
  };
}

/** The slug used in the exported folder and zip name. */
export function exportSlug(title: string): string {
  return slugify(title);
}
