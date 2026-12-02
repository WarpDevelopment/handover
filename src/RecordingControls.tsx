import { useCallback, useEffect, useRef, useState } from "react";

import type {
  MicrophoneLevelUpdate,
  MicrophoneSettingsStatus,
  RecorderStatus,
} from "../common/ipc";
import type { TerminalStatus } from "../common/terminal";
import {
  DEFAULT_NARRATION_LANGUAGE,
  narrationLanguageLabel,
} from "../common/narration";
import { FULL_CAPTURE } from "../common/config";
import { shortBarError } from "./bar-error";
import { formatMs } from "./format";
import { TestBanner } from "./TestBanner";

export function RecordingControls() {
  const [status, setStatus] = useState<RecorderStatus | null>(null);
  const [microphoneSettings, setMicrophoneSettings] =
    useState<MicrophoneSettingsStatus | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showMicrophoneMenu, setShowMicrophoneMenu] = useState(false);
  const [micLevel, setMicLevel] = useState<MicrophoneLevelUpdate>({
    level: 0,
    state: "no-data",
  });
  const [microphonePending, setMicrophonePending] = useState(false);
  const [devicePending, setDevicePending] = useState(false);
  const [finishPending, setFinishPending] = useState<"done" | "discard" | null>(null);
  const [terminalStatus, setTerminalStatus] = useState<TerminalStatus | null>(null);
  const [terminalPending, setTerminalPending] = useState(false);
  const [terminalConfirm, setTerminalConfirm] = useState<"done" | "discard" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [explainPending, setExplainPending] = useState(false);
  const [pausePending, setPausePending] = useState(false);
  const [explainHotkey, setExplainHotkey] = useState<string | null>(null);
  const keepRecordingRef = useRef<HTMLButtonElement>(null);
  const microphoneControlRef = useRef<HTMLDivElement>(null);
  const microphoneMenuRef = useRef<HTMLElement>(null);

  useEffect(() => {
    void window.handover.status().then(setStatus);
    void window.handover.microphoneSettings().then(setMicrophoneSettings);
    void window.handover.terminalStatus().then(setTerminalStatus);
    void window.handover.explainHotkey().then(setExplainHotkey);
    const offStatus = window.handover.onStatusChanged(setStatus);
    const offMicrophones =
      window.handover.onMicrophoneSettingsChanged(setMicrophoneSettings);
    const offLevel = window.handover.onMicrophoneLevel(setMicLevel);
    const offTerminal =
      window.handover.onTerminalStatusChanged(setTerminalStatus);
    const offTerminalFinish =
      window.handover.onTerminalFinishConfirmationRequested(() => {
        setConfirmDiscard(false);
        setShowMicrophoneMenu(false);
        setTerminalConfirm("done");
      });
    // A failure of something started from a hotkey, shown on the bar (APP-5).
    const offActionError = window.handover.onActionError(setActionError);
    return () => {
      offStatus();
      offMicrophones();
      offLevel();
      offTerminal();
      offTerminalFinish();
      offActionError();
    };
  }, []);

  const recording = status?.state === "recording";
  // The Explain hotkey is held only while recording (APP-8), so ask again when a recording starts.
  useEffect(() => {
    if (recording) void window.handover.explainHotkey().then(setExplainHotkey);
  }, [recording]);
  // A failure message on the bar clears itself, so it never hides the timer for good.
  useEffect(() => {
    if (!actionError) return;
    const timer = setTimeout(() => setActionError(null), 8000);
    return () => clearTimeout(timer);
  }, [actionError]);
  const startedAt = status?.startedAt ?? null;
  useEffect(() => {
    if (!recording || startedAt == null) {
      setElapsed(0);
      return;
    }
    const update = () => setElapsed(Math.max(0, Date.now() - startedAt));
    update();
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [recording, startedAt]);

  useEffect(() => {
    if (recording) return;
    if (confirmDiscard) setConfirmDiscard(false);
    if (showMicrophoneMenu) setShowMicrophoneMenu(false);
    setMicrophonePending(false);
    setDevicePending(false);
    setFinishPending(null);
    setTerminalConfirm(null);
    setTerminalPending(false);
  }, [confirmDiscard, recording, showMicrophoneMenu]);

  useEffect(() => {
    void window.handover.setRecordingControlsExpanded(
      confirmDiscard || showMicrophoneMenu || terminalConfirm !== null,
    );
  }, [confirmDiscard, showMicrophoneMenu, terminalConfirm]);

  useEffect(() => {
    if (!confirmDiscard) return;
    keepRecordingRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmDiscard(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmDiscard]);

  useEffect(() => {
    if (!showMicrophoneMenu) return;
    microphoneMenuRef.current
      ?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      ?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowMicrophoneMenu(false);
    };
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        microphoneMenuRef.current?.contains(target) ||
        microphoneControlRef.current?.contains(target)
      ) {
        return;
      }
      setShowMicrophoneMenu(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [showMicrophoneMenu]);

  useEffect(() => {
    if (
      recording &&
      (status?.microphone.state === "error" ||
        microphoneSettings?.preferredDeviceUnavailable)
    ) {
      setConfirmDiscard(false);
      setShowMicrophoneMenu(true);
    }
  }, [
    microphoneSettings?.preferredDeviceUnavailable,
    recording,
    status?.microphone.state,
  ]);

  const toggleMicrophone = useCallback(async () => {
    if (!status) return;
    setMicrophonePending(true);
    setActionError(null);
    const enable = status.microphone.state !== "on";
    const result = await window.handover.setMicrophoneEnabled(enable);
    if (!result.ok) setActionError(result.error ?? "Could not change the microphone.");
    setMicrophonePending(false);
  }, [status]);

  const selectMicrophone = useCallback(async (deviceId: string) => {
    setDevicePending(true);
    setActionError(null);
    const result = await window.handover.selectMicrophone(deviceId);
    setMicrophoneSettings(result.status);
    if (!result.ok) {
      setActionError(result.error ?? "Could not switch microphones.");
    } else {
      setShowMicrophoneMenu(false);
    }
    setDevicePending(false);
  }, []);

  const done = useCallback(async (forceTerminal = false) => {
    setFinishPending("done");
    setActionError(null);
    const result = await window.handover.stop(forceTerminal);
    if (result.requiresTerminalConfirmation) {
      setTerminalConfirm("done");
      setFinishPending(null);
      return;
    }
    if (!result.ok) {
      setActionError(result.error ?? "Could not stop the recording.");
      setFinishPending(null);
    }
  }, []);

  const discard = useCallback(async (forceTerminal = false) => {
    setFinishPending("discard");
    setActionError(null);
    const result = await window.handover.discard(forceTerminal);
    if (result.requiresTerminalConfirmation) {
      setConfirmDiscard(false);
      setTerminalConfirm("discard");
      setFinishPending(null);
      return;
    }
    if (!result.ok) {
      const error = result.error ?? "Could not discard the recording.";
      setActionError(error);
      setFinishPending(null);
      window.alert(error);
    }
  }, []);

  const openTerminal = useCallback(async () => {
    setTerminalPending(true);
    setActionError(null);
    setConfirmDiscard(false);
    setShowMicrophoneMenu(false);
    const result = await window.handover.openTerminal();
    if (!result.ok) setActionError(result.error);
    setTerminalPending(false);
  }, []);

  const paused = status?.paused === true;
  const explaining = status?.explaining === true;
  const startExplain = useCallback(async () => {
    setExplainPending(true);
    setActionError(null);
    setConfirmDiscard(false);
    setShowMicrophoneMenu(false);
    const result = await window.handover.explain();
    if (!result.ok) setActionError(result.error ?? "Could not freeze the screen.");
    setExplainPending(false);
  }, []);
  const togglePause = useCallback(async () => {
    setPausePending(true);
    setActionError(null);
    const result = paused ? await window.handover.resume() : await window.handover.pause();
    if (!result.ok) setActionError(result.error ?? "Could not change the pause.");
    setPausePending(false);
  }, [paused]);

  const transitionBusy = status?.transition !== "none";
  const microphoneBusy =
    microphonePending ||
    devicePending ||
    status?.microphone.state === "starting" ||
    status?.microphone.state === "stopping";
  const lifecycleBusy = finishPending !== null || transitionBusy || !recording;
  const microphoneOn = status?.microphone.state === "on";
  const microphoneError = status?.microphone.state === "error";
  const noSound = microphoneOn && micLevel.state === "dead";
  const narrationLanguage = narrationLanguageLabel(
    status?.narrationLanguage ?? DEFAULT_NARRATION_LANGUAGE,
  );
  const activeMicrophoneLabel =
    status?.microphone.activeDevice?.label ??
    microphoneSettings?.selectedDeviceLabel ??
    "System default";
  const microphoneLabel =
    status?.microphone.state === "starting"
      ? "Starting"
      : status?.microphone.state === "stopping"
        ? "Stopping"
        : microphoneOn
          ? "On"
          : microphoneError
            ? "Retry"
            : "Off";
  const error =
    actionError ??
    status?.microphone.error ??
    microphoneSettings?.error ??
    microphoneSettings?.fallback ??
    null;
  const captureLabel =
    status?.transition === "starting"
      ? "Starting"
      : status?.transition === "stopping"
        ? "Saving"
        : status?.transition === "discarding"
          ? "Discarding"
          : paused
            ? "Paused"
            : explaining
              ? "Explaining"
              : "Capturing";
  const hotkeyLabel = explainHotkey
    ? explainHotkey
        .replace("CommandOrControl", /Mac/i.test(navigator.platform) ? "⌘" : "Ctrl")
        .replace("Shift", /Mac/i.test(navigator.platform) ? "⇧" : "Shift")
        .replace(/\+/g, /Mac/i.test(navigator.platform) ? "" : "+")
    : null;

  return (
    <div
      className={`recording-controls ${
        confirmDiscard || showMicrophoneMenu || terminalConfirm ? "expanded" : ""
      } ${paused ? "paused" : ""}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && confirmDiscard) setConfirmDiscard(false);
      }}
    >
      {confirmDiscard && (
        <section
          className="recording-discard-confirm"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="recording-discard-title"
          aria-describedby="recording-discard-description"
        >
          <div>
            <h2 id="recording-discard-title">Discard this recording?</h2>
            <p id="recording-discard-description">
              Screen video, activity, recorded-terminal output, and voice segments will be permanently deleted.
            </p>
          </div>
          <div className="recording-discard-actions">
            <button
              ref={keepRecordingRef}
              className="recording-keep"
              disabled={finishPending === "discard"}
              onClick={() => setConfirmDiscard(false)}
            >
              Keep recording
            </button>
            <button
              className="recording-confirm-discard"
              disabled={finishPending === "discard"}
              onClick={() => void discard()}
            >
              {finishPending === "discard" ? "Discarding..." : "Discard recording"}
            </button>
          </div>
        </section>
      )}

      {terminalConfirm && (
        <section
          className="recording-terminal-confirm"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="recording-terminal-title"
          aria-describedby="recording-terminal-description"
        >
          <div>
            <h2 id="recording-terminal-title">A terminal command is still running</h2>
            <p id="recording-terminal-description">
              Closing the recording will stop the command and save its output as interrupted.
            </p>
          </div>
          <div className="recording-discard-actions">
            <button
              className="recording-keep"
              onClick={() => setTerminalConfirm(null)}
            >
              Keep recording
            </button>
            <button
              className={
                terminalConfirm === "discard"
                  ? "recording-confirm-discard"
                  : "recording-close-terminal"
              }
              onClick={() => {
                const intent = terminalConfirm;
                setTerminalConfirm(null);
                if (intent === "discard") void discard(true);
                else void done(true);
              }}
            >
              {terminalConfirm === "discard"
                ? "Close terminal and discard"
                : "Close terminal and save"}
            </button>
          </div>
        </section>
      )}

      {showMicrophoneMenu && (
        <section
          ref={microphoneMenuRef}
          className="recording-microphone-menu"
          aria-label="Choose microphone"
        >
          <header>
            <strong>Microphone</strong>
            <span>
              {microphoneOn
                ? `Using ${activeMicrophoneLabel}`
                : `Next: ${microphoneSettings?.selectedDeviceLabel ?? "System default"}`}
            </span>
          </header>
          <div
            className="recording-microphone-options"
            role="radiogroup"
            aria-label="Audio input"
          >
            {microphoneSettings?.devices.map((device) => {
              const selected =
                device.id === microphoneSettings.selectedDeviceId;
              return (
                <button
                  key={device.id}
                  className={selected ? "selected" : ""}
                  role="radio"
                  aria-checked={selected}
                  aria-pressed={selected}
                  disabled={devicePending || finishPending !== null}
                  onClick={() => void selectMicrophone(device.id)}
                >
                  <span>{device.label}</span>
                  {selected && (
                    <span className="recording-microphone-selected">
                      Selected
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {error && (
            <p
              className={
                actionError ||
                status?.microphone.error ||
                microphoneSettings?.error
                  ? "error"
                  : "warn"
              }
              role={
                actionError ||
                status?.microphone.error ||
                microphoneSettings?.error
                  ? "alert"
                  : undefined
              }
            >
              {error}
            </p>
          )}
        </section>
      )}

      <div className="recording-bar-wrap">
        <TestBanner />
        <div className="recording-bar">
          <div className="recording-live" role="status" aria-label={`${captureLabel} ${formatMs(elapsed)}`}>
            <span className="recording-live-dot" aria-hidden />
            <span className="recording-live-copy">
              {actionError && !showMicrophoneMenu ? (
                // A visible slot for a failed Explain or Pause (APP-5); the full text is the tooltip.
                <strong role="alert" title={actionError} style={{ color: "#E5484D" }}>
                  {shortBarError(actionError)}
                </strong>
              ) : (
                <strong>{captureLabel}</strong>
              )}
              <span>{formatMs(elapsed)}</span>
            </span>
          </div>

          <span className="recording-divider" aria-hidden />

          <div
            ref={microphoneControlRef}
            className={`recording-microphone-split ${
              microphoneOn ? "on" : ""
            } ${microphoneError ? "error" : ""} ${noSound ? "no-sound" : ""}`}
          >
            <button
              className="recording-microphone"
              disabled={lifecycleBusy || microphoneBusy}
              aria-label={
                microphoneOn
                  ? `Mute ${activeMicrophoneLabel}. Narration is transcribed in ${narrationLanguage}.`
                  : microphoneError
                    ? `Retry microphone. ${status?.microphone.error ?? ""}`
                    : `Unmute ${microphoneSettings?.selectedDeviceLabel ?? "System default"} for ${narrationLanguage} narration`
              }
              aria-pressed={microphoneOn}
              title={
                noSound
                  ? `No sound from ${activeMicrophoneLabel}. Check that it is not muted, or choose another microphone.`
                  : microphoneOn
                  ? `Mute ${activeMicrophoneLabel} · ${narrationLanguage} transcript`
                  : `Unmute ${microphoneSettings?.selectedDeviceLabel ?? "System default"} · ${narrationLanguage} transcript`
              }
              onClick={() => void toggleMicrophone()}
            >
              <MicrophoneIcon off={!microphoneOn} />
              <span>{noSound ? "No sound" : microphoneLabel}</span>
              {microphoneOn &&
                micLevel.state !== "no-data" &&
                micLevel.state !== "stopped" && (
                <span className="recording-microphone-meter" aria-hidden="true">
                  <span
                    className="recording-microphone-meter-fill"
                    style={{ transform: `scaleX(${micLevel.level})` }}
                  />
                </span>
              )}
            </button>
            <span className="recording-visually-hidden" role="status" aria-live="polite">
              {noSound ? "No sound from the microphone" : ""}
            </span>
            <button
              className="recording-microphone-menu-toggle"
              disabled={lifecycleBusy || microphoneBusy}
              aria-label="Choose microphone"
              aria-haspopup="dialog"
              aria-expanded={showMicrophoneMenu}
              title="Choose microphone"
              onClick={() => {
                setActionError(null);
                setConfirmDiscard(false);
                setShowMicrophoneMenu((open) => !open);
              }}
            >
              <ChevronIcon open={showMicrophoneMenu} />
            </button>
          </div>

          <button
            className="recording-explain"
            disabled={lifecycleBusy || explainPending || paused || explaining}
            aria-label="Explain: freeze the screen, then highlight and comment on it"
            title={
              hotkeyLabel
                ? `Freeze the screen to highlight and comment on it (${hotkeyLabel})`
                : "Freeze the screen to highlight and comment on it"
            }
            onClick={() => void startExplain()}
          >
            <ExplainIcon />
            <span>Explain</span>
          </button>

          <button
            className={`recording-pause ${paused ? "on" : ""}`}
            disabled={lifecycleBusy || pausePending || explaining}
            aria-pressed={paused}
            aria-label={paused ? "Resume recording" : "Pause recording"}
            title={paused ? "Resume recording" : "Pause: nothing is captured until you resume"}
            onClick={() => void togglePause()}
          >
            <PauseIcon resume={paused} />
            <span>{paused ? "Resume" : "Pause"}</span>
          </button>

          {FULL_CAPTURE.terminal && (
          <button
            className={`recording-terminal ${
              terminalStatus?.state !== "closed" ? "active" : ""
            } ${terminalStatus?.state === "error" ? "error" : ""}`}
            disabled={lifecycleBusy || terminalPending}
            aria-label={
              terminalStatus?.state === "closed"
                ? "Open recorded terminal"
                : `Focus recorded terminal. ${terminalStatus?.state ?? ""}`
            }
            title="Open a terminal captured only with this recording"
            onClick={() => void openTerminal()}
          >
            <TerminalIcon />
            <span>{terminalPending ? "Opening" : "Terminal"}</span>
            {terminalStatus?.state !== "closed" && (
              <span
                className={`recording-terminal-dot ${
                  terminalStatus?.state ?? "closed"
                }`}
                aria-hidden
              />
            )}
          </button>
          )}

          <button
            className="recording-discard"
            disabled={lifecycleBusy}
            onClick={() => {
              setActionError(null);
              setShowMicrophoneMenu(false);
              setConfirmDiscard(true);
            }}
          >
            Discard
          </button>
          <button className="recording-done" disabled={lifecycleBusy} onClick={() => void done(false)}>
            {finishPending === "done" || status?.transition === "stopping" ? "Saving..." : "Done"}
          </button>
        </div>
        <span className="recording-drag-handle" aria-hidden />
      </div>

      <span className="recording-controls-live" aria-live="polite">
        {error ?? ""}
      </span>
    </div>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden
    >
      <path
        d={open ? "m3 7.5 3-3 3 3" : "m3 4.5 3 3 3-3"}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ExplainIcon() {
  return (
    <svg width="17" height="16" viewBox="0 0 18 16" fill="none" aria-hidden>
      <rect x="1.5" y="2" width="15" height="12" rx="2" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5 10.5 8.2 5.8m0 0H5.6m2.6 0v2.6M10.5 10.5h2.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PauseIcon({ resume }: { resume: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden>
      {resume ? (
        <path d="M4 2.6v8.8L11 7 4 2.6Z" fill="currentColor" />
      ) : (
        <path d="M4.5 2.5v9M9.5 2.5v9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      )}
    </svg>
  );
}

function TerminalIcon() {
  return (
    <svg width="17" height="16" viewBox="0 0 18 16" fill="none" aria-hidden>
      <rect x="1.5" y="2" width="15" height="12" rx="2" stroke="currentColor" strokeWidth="1.4" />
      <path d="m4.5 6 2 2-2 2M9 10h4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MicrophoneIcon({ off }: { off: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden>
      <rect x="7.5" y="2.5" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M5 9.2a5 5 0 0 0 8.9 3.1M10 14.2v3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      {!off && (
        <path
          d="M15 9.2c0 .7-.14 1.36-.4 1.96"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      )}
      {off && (
        <path
          d="M3.2 3.2 16.8 16.8"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}
