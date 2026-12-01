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

module.exports = { createSendQueue, watchTrackMute };
