// Narration audio for the package: silence the spans the person did not mean to hand over, then
// write 16-bit PCM WAV. Pure code; decoding the recorded WebM happens in the Electron process.

/** The decoder (electron/audio/decode.ts) gives mono samples at this rate. */
export const AUDIO_SAMPLE_RATE = 16_000;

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

/** Set the samples inside each span (segment time, ms) to zero. Changes `samples` in place. */
export function silenceSpans(samples: Float32Array, sampleRate: number, spans: readonly SpanMs[]): Float32Array {
  for (const s of spans) {
    const from = Math.max(0, Math.floor((s.start / 1000) * sampleRate));
    const to = Math.min(samples.length, Math.ceil((s.end / 1000) * sampleRate));
    if (to > from) samples.fill(0, from, to);
  }
  return samples;
}

/** Mono 16-bit little-endian PCM WAV. Samples outside [-1, 1] are clamped. */
export function encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  v.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? Math.round(x * 0x8000) : Math.round(x * 0x7fff), true);
  }
  return new Uint8Array(buf);
}

/** Decode a recorded segment, silence `spans` (segment time) and return WAV bytes. */
export async function renderSilencedWav(
  decode: () => Promise<Float32Array>,
  spans: readonly SpanMs[],
): Promise<Uint8Array> {
  const samples = await decode();
  return encodeWav16(silenceSpans(samples, AUDIO_SAMPLE_RATE, spans), AUDIO_SAMPLE_RATE);
}
