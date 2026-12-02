import assert from "node:assert/strict";
import test from "node:test";

import { permissionsFor, type PermissionReader } from "./diagnostics-permissions";

function reader(micStatus: string): PermissionReader & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    getMediaAccessStatus(kind) {
      calls.push(kind);
      return kind === "microphone" ? micStatus : "granted";
    },
    isTrustedAccessibilityClient() {
      calls.push("accessibility");
      return true;
    },
  };
}

test("win32 diagnostics record the microphone privacy status only", () => {
  const r = reader("denied");
  assert.deepEqual(permissionsFor("win32", r), { microphone: "denied" });
  assert.deepEqual(r.calls, ["microphone"]);
});

test("win32 diagnostics record a reader failure instead of throwing", () => {
  const r = reader("x");
  r.getMediaAccessStatus = () => {
    throw new Error("boom");
  };
  assert.deepEqual(permissionsFor("win32", r), { microphone: { error: "boom" } });
});

test("darwin diagnostics still record screen, microphone and accessibility", () => {
  assert.deepEqual(permissionsFor("darwin", reader("granted")), {
    screenRecording: "granted",
    microphone: "granted",
    accessibility: true,
  });
});

test("other platforms keep the not-applicable note", () => {
  assert.deepEqual(permissionsFor("linux", reader("granted")), {
    note: "not applicable on this platform",
  });
});
