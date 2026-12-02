import { DEAD_PEAK_DB } from "../../common/audio-level";
import {
  isSilentRecording,
  type NarrationLanguage,
  type NarrationQuality,
  type NarrationSegment,
} from "../../common/narration";
import { decodeAudioFile } from "../audio/decode";
import { createLogger } from "../logger";
import { detectSilence, type SilenceSpan } from "./audio-analysis";
import { narrationModelId, type AsrPipeline } from "./whisper";

const log = createLogger("Narration/transcribe");

// Whisper is trained on 16 kHz mono audio.
const SAMPLE_RATE = 16_000;

/**
 * Transcribe one session's narration webm into session-clock segments.
 *
 * @param audioPath  absolute path to `audio.webm`
 * @param anchorDeltaMs  `audio.startEpoch - session.startedAt` — added to every
 *   audio-local timestamp so segments land on the same clock as step offsets.
 * @param durationMs  recorded narration duration, used to close the final chunk.
 */
export async function transcribeNarration(
  audioPath: string,
  anchorDeltaMs: number,
  durationMs: number,
  language: NarrationLanguage,
  pipe: AsrPipeline,
  signal?: AbortSignal,
): Promise<{ model: string; segments: NarrationSegment[]; quality: NarrationQuality }> {
  const samples = await decodeAudioFile(audioPath, signal);
  signal?.throwIfAborted();
  if (samples.length === 0) {
    throw new Error("Narration audio decoded to zero samples.");
  }

  const silences = detectSilence(samples);

  const result = await pipe(samples, narrationTranscriptionOptions(language));
  signal?.throwIfAborted();

  const durationSec = durationMs > 0 ? durationMs / 1000 : samples.length / SAMPLE_RATE;
  const raw = result.chunks?.length
    ? result.chunks
    : [{ timestamp: [0, durationSec] as [number, number | null], text: result.text ?? "" }];

  const { segments, droppedQuietChunks } = selectNarrationSegments(
    raw,
    silences,
    anchorDeltaMs,
    durationSec,
  );
  const levels = signalLevelsDb(samples);
  const quality: NarrationQuality = { droppedQuietChunks, ...levels };
  log.info(`transcribed ${raw.length} chunks -> ${segments.length} narration segments`);
  const levelLog = narrationLevelLog(segments.length, droppedQuietChunks, levels);
  if (levelLog?.level === "warn") log.warn(levelLog.text);
  else if (levelLog) log.info(levelLog.text);
  return { model: narrationModelId(), segments, quality };
}

/**
 * The log line about one segment's decoded level, or null when there is
 * nothing to say. Silence below the level tap's dead line comes first: it is
 * decided from the decoded samples, so a broken tap can never cause it.
 */
export function narrationLevelLog(
  keptSegments: number,
  droppedQuietChunks: number,
  levels: { peakDb: number | null; rmsDb: number | null },
): { level: "warn" | "info"; text: string } | null {
  const levelText = `peak ${fmtDb(levels.peakDb)} dBFS, rms ${fmtDb(levels.rmsDb)} dBFS`;
  if (isSilentRecording({ droppedQuietChunks, ...levels })) {
    return {
      level: "warn",
      text: `narration segment is silent: decoded ${levelText} (dead line ${DEAD_PEAK_DB} dBFS)`,
    };
  }
  if (isTooQuiet(keptSegments, droppedQuietChunks)) {
    return {
      level: "warn",
      text: `narration looks too quiet: ${droppedQuietChunks} chunks with text dropped, ${levelText}`,
    };
  }
  if (droppedQuietChunks > 0) {
    return {
      level: "info",
      text: `silence gate dropped ${droppedQuietChunks} chunks with text, ${levelText}`,
    };
  }
  return null;
}

export interface RawChunk {
  timestamp?: [number, number | null] | number[];
  text?: string;
}

/**
 * Keep meaningful chunks that are not mostly silence. `droppedQuietChunks` counts the
 * chunks with real text that the silence gate removed.
 */
export function selectNarrationSegments(
  raw: RawChunk[],
  silences: SilenceSpan[],
  anchorDeltaMs: number,
  durationSec: number,
): { segments: NarrationSegment[]; droppedQuietChunks: number } {
  const segments: NarrationSegment[] = [];
  let droppedQuietChunks = 0;
  for (const chunk of raw) {
    const text = (chunk.text ?? "").trim();
    if (!isMeaningfulNarrationText(text)) continue;

    const startSec = chunk.timestamp?.[0] ?? 0;
    const endSec = chunk.timestamp?.[1] ?? Math.min(durationSec, startSec + 2);
    if (isMostlySilent(startSec, endSec, silences)) {
      droppedQuietChunks += 1;
      continue;
    }

    segments.push({
      atMs: Math.max(0, Math.round(startSec * 1000 + anchorDeltaMs)),
      endMs: Math.max(0, Math.round(endSec * 1000 + anchorDeltaMs)),
      text,
    });
  }
  segments.sort((a, b) => a.atMs - b.atMs);
  return { segments, droppedQuietChunks };
}

/** True when real words were heard but every one of them was dropped by the silence gate. */
export function isTooQuiet(keptSegments: number, droppedQuietChunks: number): boolean {
  return keptSegments === 0 && droppedQuietChunks > 0;
}

/** Combine per-segment gate numbers: dropped chunks add up, levels keep the loudest. */
export function mergeQuality(a: NarrationQuality | undefined, b: NarrationQuality): NarrationQuality {
  if (!a) return { ...b };
  const max = (x: number | null, y: number | null) =>
    x === null ? y : y === null ? x : Math.max(x, y);
  return {
    droppedQuietChunks: a.droppedQuietChunks + b.droppedQuietChunks,
    peakDb: max(a.peakDb, b.peakDb),
    rmsDb: max(a.rmsDb, b.rmsDb),
  };
}

function toDb(linear: number): number | null {
  return linear > 0 ? Math.round(20 * Math.log10(linear) * 10) / 10 : null;
}

function fmtDb(db: number | null): string {
  return db === null ? "-inf" : db.toFixed(1);
}

/** Peak and RMS of decoded samples in dBFS; null when the signal is exactly zero. */
export function signalLevelsDb(samples: Float32Array): { peakDb: number | null; rmsDb: number | null } {
  let peak = 0;
  let energy = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
    energy += v * v;
  }
  const rms = samples.length > 0 ? Math.sqrt(energy / samples.length) : 0;
  return { peakDb: toDb(peak), rmsDb: toDb(rms) };
}

/**
 * A chunk is dropped only when almost its entire span is silence, i.e. it is a
 * Whisper hallucination over near-silent audio (see `BOILERPLATE`/`isMeaningful`).
 *
 * We measure the fraction of `[startSec, endSec]` covered by detected silence and
 * treat the chunk as silent at >= 0.85 coverage. The earlier midpoint test dropped
 * long real-speech chunks whenever a natural mid-sentence pause happened to land
 * near the temporal center — a single 16s chunk of clear speech could vanish. A
 * coverage test keeps those chunks while still catching all-silence hallucinations.
 *
 * `detectSilence` returns non-overlapping ascending spans, so summing the clipped
 * overlaps never double-counts. A zero/negative span can't have a fraction, so it
 * falls back to a point-in-silence test.
 */
export function isMostlySilent(startSec: number, endSec: number, silences: SilenceSpan[]): boolean {
  const span = endSec - startSec;
  if (span <= 0) return silences.some((s) => startSec >= s.start && startSec <= s.end);
  let covered = 0;
  for (const s of silences) {
    const lo = Math.max(startSec, s.start);
    const hi = Math.min(endSec, s.end);
    if (hi > lo) covered += hi - lo;
  }
  return covered / span >= 0.85;
}

// Whisper hallucinates stock phrases over silence/noise; drop the usual suspects
// (and anything that carries no letters) so they never reach the analysis.
const BOILERPLATE = new Set([
  "you",
  "thank you",
  "thanks",
  "thanks for watching",
  "please subscribe",
  "subtitles by the amara org community",
  "bye",
  "grazie",
  "grazie per aver guardato",
  "iscriviti al canale",
  "ciao",
  "merci",
  "merci d avoir regardé",
  "abonnez vous",
  "au revoir",
  "gracias",
  "gracias por ver",
  "suscríbete",
  "adiós",
]);

export function narrationTranscriptionOptions(language: NarrationLanguage) {
  return {
    return_timestamps: true,
    chunk_length_s: 30,
    stride_length_s: 5,
    language,
    task: "transcribe",
  } as const;
}

export function isMeaningfulNarrationText(text: string): boolean {
  if (text.length < 2) return false;
  if (!/\p{L}/u.test(text)) return false;
  const normalized = text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return !BOILERPLATE.has(normalized);
}
