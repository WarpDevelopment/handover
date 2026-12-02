// Small pieces of the narration capture preload, kept apart so the unit tests
// can drive them without a browser. CommonJS: the preload requires this file
// at runtime from the same folder (vite.config.ts copies both).

/**
 * Serialises chunk sends so the final blob (dispatched just before `stop`) is
 * fully forwarded before main is told the recording stopped. Each task's
 * failure is caught and reported on its own, so one bad chunk can never skip
 * the chunks after it or the final `audio:stopped`.
 * @param {(error: unknown) => void} onError
 */
function createSendQueue(onError) {
  let chain = Promise.resolve();
  return {
    /** @param {() => Promise<void> | void} task */
    push(task) {
      chain = chain.then(task).catch((error) => {
        try {
          onError(error);
        } catch {
          // reporting must never break the queue
        }
      });
    },
    whenIdle() {
      return chain;
    },
  };
}

/**
 * Reports a track's mute state: at once when it is already muted (an endpoint
 * the system blocks can hand over a muted track, and then no `mute` event
 * fires), then on every `mute` / `unmute`.
 * @param {{ muted: boolean, addEventListener(type: string, listener: () => void): void }} track
 * @param {(muted: boolean) => void} onChange
 */
function watchTrackMute(track, onChange) {
  if (track.muted) onChange(true);
  track.addEventListener("mute", () => onChange(true));
  track.addEventListener("unmute", () => onChange(false));
}

/**
 * Opens a stream for the settings test meter and drops the answer when it is
 * out of date: the user may have switched devices (or closed the panel) while
 * getUserMedia was pending. A stale stream is released and never becomes the
 * meter; a stale rejection is not reported, so it cannot stop the meter that
 * now runs on another device.
 * @template S
 * @param {{
 *   open: () => Promise<S>,
 *   isCurrent: () => boolean,
 *   onReady: (stream: S) => void,
 *   onError: (error: unknown) => void,
 * }} options
 */
async function openGuarded({ open, isCurrent, onReady, onError }) {
  /** @type {any} */
  let stream = null;
  try {
    stream = await open();
    if (!isCurrent()) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    onReady(stream);
  } catch (error) {
    if (!isCurrent()) {
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
      }
      return;
    }
    onError(error);
  }
}

module.exports = { createSendQueue, watchTrackMute, openGuarded };
