/**
 * The mic is turned back on when the publish permission comes back (a server unmute can arrive before
 * LiveKit grants it). A move takes the permission away in the old room until the room is swapped, and
 * turning the mic on then was a refused publish and a console error on every move.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../i18n", () => ({ default: { t: (k: string) => k } }));

import { micAfterPermissionChange } from "./useMicHealthReport";

const MICROPHONE = 2; // livekit protocol TrackSource.MICROPHONE

describe("the mic after a permission change", () => {
  it("should come back on with the permission", () => {
    expect(micAfterPermissionChange(true, { canPublish: true, canPublishSources: [] })).toBe(true);
    expect(micAfterPermissionChange(true, { canPublish: true, canPublishSources: [MICROPHONE] })).toBe(true);
  });

  it("should be left alone when the permission was taken away", () => {
    expect(micAfterPermissionChange(true, { canPublish: false, canPublishSources: [] })).toBeNull();
    expect(micAfterPermissionChange(true, { canPublish: true, canPublishSources: [3] })).toBeNull();
  });

  it("should still go off when the user does not want it", () => {
    expect(micAfterPermissionChange(false, { canPublish: false, canPublishSources: [] })).toBe(false);
  });
});
