/** Apple refuses an upload whose code calls these without a reason in the app's privacy manifest. */
import { describe, expect, it } from "vitest";

const swift = import.meta.glob<string>([
  "../../ios/App/App/*.swift", "../../ios/CallSupport/Sources/CallSupport/*.swift",
  // Built into the app, with no manifest of its own.
  "../../node_modules/@capawesome/capacitor-file-picker/ios/Plugin/*.swift",
], { query: "?raw", import: "default", eager: true, exhaustive: true });
const project = import.meta.glob<string>([
  "../../ios/App/App/PrivacyInfo.xcprivacy", "../../ios/App/App.xcodeproj/project.pbxproj",
], { query: "?raw", import: "default", eager: true });
const fileNamed = (name: string) => Object.entries(project).find(([path]) => path.endsWith(name))?.[1] ?? "";

/** From "Describing use of required reason API". */
const WATCHED = {
  NSPrivacyAccessedAPICategoryDiskSpace: /volumeAvailableCapacity|volumeTotalCapacity|systemFreeSize|systemSize|\bf?statv?fs\(/,
  NSPrivacyAccessedAPICategoryUserDefaults: /\bUserDefaults\b/,
  NSPrivacyAccessedAPICategorySystemBootTime: /systemUptime|mach_absolute_time/,
  NSPrivacyAccessedAPICategoryFileTimestamp: /\.(?:creationDate|modificationDate|contentModificationDateKey|creationDateKey)\b|\b[fl]?stat\(/,
  NSPrivacyAccessedAPICategoryActiveKeyboards: /activeInputModes/,
};

const code = Object.values(swift).join("\n");

describe("the iOS app's privacy manifest", () => {
  it("should give a reason for every watched call, and for no other", () => {
    expect(Object.keys(swift).some((path) => path.includes("capacitor-file-picker"))).toBe(true);
    const declared = [...fileNamed("PrivacyInfo.xcprivacy").matchAll(/<string>(NSPrivacyAccessedAPICategory\w+)<\/string>/g)].map(([, name]) => name);
    const used = Object.entries(WATCHED).filter(([, call]) => call.test(code)).map(([name]) => name);
    expect(declared.sort()).toEqual(used.sort());
  });

  it("should be in the app that is built", () => {
    const text = fileNamed("project.pbxproj");
    const resources = text.slice(text.indexOf("Begin PBXResourcesBuildPhase"), text.indexOf("End PBXResourcesBuildPhase"));
    expect(resources).toContain("PrivacyInfo.xcprivacy in Resources");
  });
});
