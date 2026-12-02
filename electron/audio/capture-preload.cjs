// Narration capture preload — CommonJS, runs in the hidden capture window's
// isolated world. It has both Web APIs (navigator.mediaDevices, MediaRecorder)
// and ipcRenderer, so it does the whole microphone capture here and streams webm
// chunks back to the main process, which writes them to disk. Channel names
// mirror electron/audio/recorder.ts.
const { ipcRenderer } = require("electron");
const { readFile } = require("node:fs/promises");
const { createSendQueue, watchTrackMute, openGuarded } = require("./capture-helpers.cjs");

/** @type {MediaRecorder | null} */
let recorder = null;
/** @type {MediaStream | null} */
let stream = null;
/** @type {string | null} */
let captureId = null;
let requestedStopEpoch = 0;
// Serialises chunk sends so the final blob (dispatched just before `stop`) is
// fully forwarded before we tell main the recording stopped — otherwise the last
// cluster is lost and the webm ends prematurely.
let sendQueue = createSendQueue(() => undefined);

function microphoneConstraints(deviceId) {
  return {
    echoCancellation: true,
    noiseSuppression: true,
    channelCount: 1,
    ...(typeof deviceId === "string" && deviceId && deviceId !== "default"
      ? { deviceId: { exact: deviceId } }
      : {}),
  };
}

function serializeError(error) {
  return {
    message: error instanceof Error ? error.message : String(error),
    name: error && typeof error.name === "string" ? error.name : "",
  };
}

async function enumerateMicrophones() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((device) => device.kind === "audioinput")
    .map((device) => ({
      id: device.deviceId,
      label: device.label,
      groupId: device.groupId,
    }));
}

async function publishMicrophones() {
  try {
    ipcRenderer.send("audio:devices", await enumerateMicrophones());
  } catch (error) {
    const detail = serializeError(error);
    ipcRenderer.send("audio:devices", []);
    ipcRenderer.send("audio:device-error", detail.message, detail.name);
  }
}

if (navigator.mediaDevices) {
  navigator.mediaDevices.addEventListener("devicechange", () => {
    void publishMicrophones();
  });
  void publishMicrophones();
}

/** @type {AudioContext | null} */
let levelContext = null;
let levelTimer = null;

function stopLevelTap() {
  if (levelTimer) clearInterval(levelTimer);
  levelTimer = null;
  const ctx = levelContext;
  levelContext = null;
  if (ctx) {
    try {
      void ctx.close().catch(() => undefined);
    } catch {
      // ignore
    }
  }
}

// Side-branch level meter. Never touches what MediaRecorder records: it reads
// the same stream through an AnalyserNode that is connected to nothing. The
// preload only samples; the logic that interprets the numbers is in
// common/audio-level.ts (main side).
function startLevelTap(id, mediaStream) {
  try {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) throw new Error("AudioContext is unavailable.");
    const ctx = new AudioContextClass();
    levelContext = ctx;
    const source = ctx.createMediaStreamSource(mediaStream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    if (ctx.state !== "running") {
      ipcRenderer.send("audio:level-unavailable", id, "context not running", ctx.state);
      stopLevelTap();
      return;
    }
    let reportedNotRunning = false;
    levelTimer = setInterval(() => {
      try {
        if (captureId !== id) return;
        if (ctx.state !== "running") {
          // Tell main once; it resets the meter when readings stop.
          if (!reportedNotRunning) {
            reportedNotRunning = true;
            ipcRenderer.send(
              "audio:level-unavailable",
              id,
              "context left running",
              ctx.state,
            );
          }
          return;
        }
        reportedNotRunning = false;
        analyser.getFloatTimeDomainData(data);
        let peak = 0;
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = data[i];
          const a = v < 0 ? -v : v;
          if (a > peak) peak = a;
          sum += v * v;
        }
        ipcRenderer.send("audio:level", id, peak, Math.sqrt(sum / data.length));
      } catch {
        // a failing reading must never affect the recording
      }
    }, 100);
    ipcRenderer.send("audio:level-state", id, ctx.state);
  } catch (error) {
    const detail = serializeError(error);
    try {
      ipcRenderer.send(
        "audio:level-unavailable",
        id,
        detail.message || detail.name || "tap failed",
        levelContext ? levelContext.state : "none",
      );
    } catch {
      // ignore
    }
    stopLevelTap();
  }
}

// Settings-panel test meter: a stream and an analyser, no MediaRecorder. Stopping
// it stops every track, so the OS microphone indicator goes off.
let meterToken = 0;
let meterStream = null;
let meterContext = null;
let meterTimer = null;

function stopMeter() {
  meterToken++;
  if (meterTimer) clearInterval(meterTimer);
  meterTimer = null;
  try {
    if (meterStream) for (const track of meterStream.getTracks()) track.stop();
  } catch {
    // ignore
  }
  meterStream = null;
  const ctx = meterContext;
  meterContext = null;
  if (ctx) {
    try {
      void ctx.close().catch(() => undefined);
    } catch {
      // ignore
    }
  }
}

ipcRenderer.on("audio:meter-stop", () => stopMeter());

ipcRenderer.on("audio:meter-start", async (_event, opts) => {
  stopMeter();
  const token = meterToken;
  const { deviceId } = opts || {};
  if (recorder && recorder.state !== "inactive") return;
  await openGuarded({
    open: () =>
      navigator.mediaDevices.getUserMedia({
        audio: microphoneConstraints(deviceId),
        video: false,
      }),
    // A late answer for a device the user already left is dropped, not reported.
    isCurrent: () => token === meterToken,
    onReady: (nextStream) => startMeterAnalyser(token, nextStream),
    onError: (error) => {
      stopMeter();
      const detail = serializeError(error);
      ipcRenderer.send("audio:meter-error", detail.message, detail.name);
    },
  });
});

function startMeterAnalyser(token, nextStream) {
  meterStream = nextStream;
  try {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) throw new Error("AudioContext is unavailable.");
    const ctx = new AudioContextClass();
    meterContext = ctx;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(nextStream).connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    meterTimer = setInterval(() => {
      try {
        if (token !== meterToken || ctx.state !== "running") return;
        analyser.getFloatTimeDomainData(data);
        let peak = 0;
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = data[i];
          const a = v < 0 ? -v : v;
          if (a > peak) peak = a;
          sum += v * v;
        }
        ipcRenderer.send("audio:meter-level", peak, Math.sqrt(sum / data.length));
      } catch {
        // ignore
      }
    }, 100);
  } catch (error) {
    // Called synchronously after the currency check, so this meter is current.
    stopMeter();
    const detail = serializeError(error);
    ipcRenderer.send("audio:meter-error", detail.message, detail.name);
  }
}

function cleanup() {
  stopLevelTap();
  try {
    if (stream) for (const track of stream.getTracks()) track.stop();
  } catch {
    // ignore
  }
  stream = null;
  recorder = null;
  captureId = null;
  requestedStopEpoch = 0;
}

ipcRenderer.on("audio:start", async (_event, opts) => {
  const { id, bitsPerSecond, deviceId } = opts || {};
  if (typeof id !== "string" || !id) {
    ipcRenderer.send("audio:error", "", "Invalid microphone segment id.");
    return;
  }
  if (recorder && recorder.state !== "inactive") {
    ipcRenderer.send("audio:error", id, "Microphone capture is already active.");
    return;
  }
  stopMeter();
  try {
    captureId = id;
    requestedStopEpoch = 0;
    sendQueue = createSendQueue((error) => {
      const detail = serializeError(error);
      ipcRenderer.send("audio:chunk-error", id, detail.message, detail.name);
    });
    // A plain microphone request. Echo cancellation / noise suppression keep the
    // narration clean for the transcriber without us touching the samples.
    const nextStream = await navigator.mediaDevices.getUserMedia({
      audio: microphoneConstraints(deviceId),
      video: false,
    });
    if (captureId !== id) {
      for (const track of nextStream.getTracks()) track.stop();
      return;
    }
    stream = nextStream;
    void publishMicrophones();
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", () => {
        if (!requestedStopEpoch) {
          ipcRenderer.send("audio:error", id, "The microphone disconnected.");
        }
      }, { once: true });
      // A track the system mutes keeps delivering silence: tell main at once.
      watchTrackMute(track, (muted) => {
        if (captureId === id) ipcRenderer.send("audio:track-mute", id, muted);
      });
    }

    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : "audio/webm";
    recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: bitsPerSecond });

    recorder.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      const segmentId = id;
      // Preserve order and completion; Uint8Array survives IPC structured clone.
      sendQueue.push(async () => {
        const buf = await e.data.arrayBuffer();
        ipcRenderer.send("audio:chunk", segmentId, new Uint8Array(buf));
      });
    };
    recorder.onstart = () => {
      const track = stream && stream.getAudioTracks()[0];
      const settings = track ? track.getSettings() : {};
      ipcRenderer.send("audio:started", id, epochNow(), {
        id: settings.deviceId || deviceId || "default",
        label: (track && track.label) || "Microphone",
        groupId: settings.groupId || "",
      });
    };
    recorder.onstop = () => {
      // Wait for every queued chunk (including the final one) to be sent.
      sendQueue.whenIdle().then(() => {
        const stopEpoch = requestedStopEpoch || epochNow();
        cleanup();
        ipcRenderer.send("audio:stopped", id, stopEpoch);
      });
    };
    recorder.onerror = (e) => {
      const detail = serializeError((e && e.error) || e);
      ipcRenderer.send("audio:error", id, detail.message, detail.name);
    };

    // Emit a chunk every second so long sessions stream to disk incrementally.
    recorder.start(1000);
  } catch (err) {
    if (captureId === id) cleanup();
    const detail = serializeError(err);
    ipcRenderer.send("audio:error", id, detail.message, detail.name);
    ipcRenderer.send("audio:stopped", id, epochNow());
    return;
  }
  // Own try/catch (inside startLevelTap): a tap failure cannot abort capture.
  if (captureId === id && stream) startLevelTap(id, stream);
});

ipcRenderer.on("audio:probe", async (_event, opts) => {
  const { requestId, deviceId } = opts || {};
  if (typeof requestId !== "string" || !requestId) return;
  let probeStream = null;
  stopMeter();
  try {
    if (recorder && recorder.state !== "inactive") {
      throw new Error("The microphone is already recording.");
    }
    probeStream = await navigator.mediaDevices.getUserMedia({
      audio: microphoneConstraints(deviceId),
      video: false,
    });
    for (const track of probeStream.getTracks()) track.stop();
    probeStream = null;
    const devices = await enumerateMicrophones();
    ipcRenderer.send("audio:probe-result", requestId, { ok: true, devices });
    ipcRenderer.send("audio:devices", devices);
  } catch (error) {
    if (probeStream) {
      for (const track of probeStream.getTracks()) track.stop();
    }
    const detail = serializeError(error);
    ipcRenderer.send("audio:probe-result", requestId, {
      ok: false,
      error: detail.message,
      errorName: detail.name,
    });
  }
});

ipcRenderer.on("audio:stop", (_event, opts) => {
  const id = opts && opts.id;
  if (typeof id !== "string" || id !== captureId) return;
  try {
    if (recorder && recorder.state !== "inactive") {
      requestedStopEpoch = epochNow();
      recorder.requestData();
      recorder.stop();
    } else {
      const stopEpoch = requestedStopEpoch || epochNow();
      cleanup();
      ipcRenderer.send("audio:stopped", id, stopEpoch);
    }
  } catch (err) {
    const stopEpoch = requestedStopEpoch || epochNow();
    cleanup();
    const detail = serializeError(err);
    ipcRenderer.send("audio:error", id, detail.message, detail.name);
    ipcRenderer.send("audio:stopped", id, stopEpoch);
  }
});

function epochNow() {
  return performance.timeOrigin + performance.now();
}

ipcRenderer.on("audio:decode", async (_event, opts) => {
  const { id, audioPath, sampleRate, chunkSamples } = opts || {};
  let context = null;
  try {
    if (
      typeof id !== "string" ||
      typeof audioPath !== "string" ||
      !Number.isSafeInteger(sampleRate) ||
      !Number.isSafeInteger(chunkSamples)
    ) {
      throw new Error("Invalid audio decode request.");
    }
    const encoded = await readFile(audioPath);
    const input = encoded.buffer.slice(
      encoded.byteOffset,
      encoded.byteOffset + encoded.byteLength,
    );
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) throw new Error("Chromium AudioContext is unavailable.");
    // Let Chromium's audio pipeline perform the band-limited resample. Linear
    // interpolation here would alias frequencies above the 8 kHz Nyquist limit.
    context = new AudioContextClass({ sampleRate });
    const decoded = await context.decodeAudioData(input);
    if (decoded.sampleRate !== sampleRate) {
      throw new Error(
        `Chromium decoded narration at ${decoded.sampleRate} Hz instead of ${sampleRate} Hz.`,
      );
    }
    const outputLength = decoded.length;
    if (outputLength <= 0) throw new Error("Narration audio decoded to zero samples.");

    const channels = Array.from(
      { length: decoded.numberOfChannels },
      (_unused, index) => decoded.getChannelData(index),
    );
    ipcRenderer.send("audio:decode-meta", id, outputLength);
    for (let offset = 0; offset < outputLength; offset += chunkSamples) {
      const length = Math.min(chunkSamples, outputLength - offset);
      const output = new Float32Array(length);
      for (let index = 0; index < length; index++) {
        let value = 0;
        for (const channel of channels) {
          value += channel[offset + index];
        }
        output[index] = value / channels.length;
      }
      ipcRenderer.send("audio:decode-chunk", id, offset, output);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    ipcRenderer.send("audio:decode-done", id);
  } catch (err) {
    ipcRenderer.send(
      "audio:decode-error",
      id,
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    if (context) await context.close().catch(() => undefined);
  }
});
