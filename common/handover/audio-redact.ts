// Narration audio for the package: silence the spans the person did not mean to hand over, then
// write 16-bit PCM WAV. Pure code; decoding the recorded WebM happens in the Electron process.

/** The decoder (electron/audio/decode.ts) gives mono samples at this rate. It imports this value. */
export const AUDIO_SAMPLE_RATE = 16_000;

/**
 * The most the decoded audio may differ from the segment's length on the timeline. The silence is
 * placed by sample position, which matches the timeline only when no audio is missing: a chunk lost
 * on the way to disk would move later speech earlier, past the silence meant to hide it.
 */
export const AUDIO_LENGTH_TOLERANCE_MS = 500;

/** Silence starts this much earlier and ends this much later than the span, so no word edge leaks. */
export const SILENCE_PAD_MS = 250;

export interface SpanMs {
  start: number;
  end: number;
}

/** Sort, drop empty spans, and join spans that overlap or touch. */
export function mergeSpans(spans: readonly SpanMs[]): SpanMs[] {
  const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: SpanMs[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/**
 * The session-time spans that fall inside one audio segment, moved to segment time
 * (0 = the first sample of the segment) and clipped to the segment.
 */
export function spansInSegment(spans: readonly SpanMs[], segStartMs: number, segEndMs: number): SpanMs[] {
  const out: SpanMs[] = [];
  for (const s of spans) {
    const start = Math.max(s.start, segStartMs);
    const end = Math.min(s.end, segEndMs);
    if (end > start) out.push({ start: start - segStartMs, end: end - segStartMs });
  }
  return mergeSpans(out);
}

/** Where a decoder delivers its samples: the total length first, then the samples in chunks. */
export interface DecodedAudioSink {
  begin(length: number): void;
  chunk(offset: number, samples: Float32Array): void;
}

/** Decodes one recorded segment into `sink` (electron/audio/decode.ts in the app). */
export type DecodeInto = (sink: DecodedAudioSink) => Promise<void>;

const WAV_HEADER_BYTES = 44;

/**
 * Writes the decoded samples straight into a mono 16-bit PCM WAV, chunk by chunk, with `spans`
 * (segment time, ms) silenced. Only the WAV is held, never a full copy of the decoded samples, and
 * each chunk is a short piece of work, so a long recording does not block the main process.
 */
export class SilencedWavWriter implements DecodedAudioSink {
  private view: DataView | null = null;
  private bytes: Uint8Array | null = null;
  private length = 0;
  private received = 0;
  private readonly silenced: { from: number; to: number }[];

  /** `segmentMs` is the segment's length on the timeline: see {@link AUDIO_LENGTH_TOLERANCE_MS}. */
  constructor(spans: readonly SpanMs[], private readonly segmentMs: number) {
    this.silenced = mergeSpans(spans).map((s) => ({
      from: Math.max(0, Math.floor((s.start / 1000) * AUDIO_SAMPLE_RATE)),
      to: Math.ceil((s.end / 1000) * AUDIO_SAMPLE_RATE),
    }));
  }

  /** Fails closed, before any audio is held, when the decoded length does not match the segment. */
  begin(length: number): void {
    if (this.view) throw new Error("The WAV writer was already started.");
    const decodedMs = Math.round((length / AUDIO_SAMPLE_RATE) * 1000);
    if (!(Math.abs(decodedMs - this.segmentMs) <= AUDIO_LENGTH_TOLERANCE_MS)) {
      throw new Error(
        `The recording holds ${decodedMs} ms of audio but the segment lasted ${this.segmentMs} ms, ` +
          "so the silenced parts cannot be placed safely",
      );
    }
    const dataBytes = length * 2;
    const buf = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
    const v = new DataView(buf);
    const ascii = (at: number, text: string) => {
      for (let i = 0; i < text.length; i++) v.setUint8(at + i, text.charCodeAt(i));
    };
    ascii(0, "RIFF");
    v.setUint32(4, 36 + dataBytes, true);
    ascii(8, "WAVE");
    ascii(12, "fmt ");
    v.setUint32(16, 16, true); // fmt chunk size
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, 1, true); // mono
    v.setUint32(24, AUDIO_SAMPLE_RATE, true);
    v.setUint32(28, AUDIO_SAMPLE_RATE * 2, true); // byte rate
    v.setUint16(32, 2, true); // block align
    v.setUint16(34, 16, true); // bits per sample
    ascii(36, "data");
    v.setUint32(40, dataBytes, true);
    this.view = v;
    this.bytes = new Uint8Array(buf);
    this.length = length;
  }

  /** Writes one chunk as 16-bit samples (clamped to [-1, 1]), with silenced samples set to zero. */
  chunk(offset: number, samples: Float32Array): void {
    const v = this.view;
    if (!v) throw new Error("The WAV writer received audio before its length.");
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + samples.length > this.length) {
      throw new Error("The decoder sent a chunk outside the audio.");
    }
    for (let i = 0; i < samples.length; i++) {
      const x = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(WAV_HEADER_BYTES + (offset + i) * 2, x < 0 ? Math.round(x * 0x8000) : Math.round(x * 0x7fff), true);
    }
    const end = offset + samples.length;
    for (const s of this.silenced) {
      const from = Math.max(s.from, offset);
      const to = Math.min(s.to, end);
      if (to > from) this.bytes!.fill(0, WAV_HEADER_BYTES + from * 2, WAV_HEADER_BYTES + to * 2);
    }
    this.received += samples.length;
  }

  /** The WAV bytes. Fails when the decoder did not deliver every sample. */
  finish(): Uint8Array {
    if (!this.bytes) throw new Error("The decoder delivered no audio.");
    if (this.received !== this.length) {
      throw new Error(`The decoder delivered ${this.received} of ${this.length} samples.`);
    }
    return this.bytes;
  }
}

/**
 * Decode a recorded segment straight into a silenced WAV and return its bytes. Fails closed when the
 * decoded length differs from `segmentMs` (the segment's length on the timeline) by more than
 * {@link AUDIO_LENGTH_TOLERANCE_MS}, because then the silence would not land on the right audio.
 */
export async function renderSilencedWav(
  decode: DecodeInto,
  spans: readonly SpanMs[],
  segmentMs: number,
): Promise<Uint8Array> {
  const writer = new SilencedWavWriter(spans, segmentMs);
  await decode(writer);
  return writer.finish();
}
