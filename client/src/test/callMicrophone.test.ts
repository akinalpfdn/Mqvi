/** A call is answered whether or not the app may use the microphone: only the page asks, and only the engine waits for it. */
import { describe, expect, it } from "vitest";

const sources = import.meta.glob<string>([
  "../../ios/App/App/NativeVoicePlugin.swift", "../../ios/App/App/P2PCallPlugin.swift",
  "../../android/app/src/main/java/net/mqvi/app/P2PCallPlugin.kt", "../../android/app/src/main/AndroidManifest.xml",
  "../../android/app/src/main/java/net/mqvi/app/voice/MicAccess.kt",
], { query: "?raw", import: "default", eager: true, exhaustive: true });
const source = (name: string) => Object.entries(sources).find(([path]) => path.endsWith(name))?.[1] ?? "";

/** From its declaration to the next one at the same depth. */
function body(name: string, start: string, end: RegExp): string {
  const text = source(name);
  const from = text.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  const rest = text.slice(from + start.length);
  return rest.slice(0, rest.search(end));
}

describe("the microphone permission and calls", () => {
  it("should not keep CallKit's answer from the server", () => {
    expect(body("NativeVoicePlugin.swift", "func answer(_ ring: RingAction", /\n {4}func /)).not.toMatch(/ecordPermission/);
  });

  it("should keep the engine from publishing without it, on iOS", () => {
    expect(body("NativeVoicePlugin.swift", "private final class RoomMic", /\n {4}\}\n/)).toMatch(/recordPermission == \.granted/);
  });

  it("should not keep a call from the phone's call list from being dialled", () => {
    expect(body("P2PCallPlugin.swift", "@objc func takeRedial", /\n {4}@objc func /)).not.toMatch(/recordPermission/);
    expect(body("P2PCallPlugin.kt", "fun takeRedial", /\n {4}@PluginMethod/)).not.toMatch(/RECORD_AUDIO/);
  });

  it("should keep what was asked out of Android's backup, which outlives the permission", () => {
    expect(source("MicAccess.kt")).toMatch(/noBackupFilesDir/);
    expect(source("MicAccess.kt")).not.toMatch(/getSharedPreferences/);
  });

  it("should keep Android's answer window while its question is open and the device turns", () => {
    expect(body("AndroidManifest.xml", '".voice.AnswerCallActivity"', /\/>/)).toMatch(/configChanges="[^"]*orientation[^"]*screenSize/);
  });
});
