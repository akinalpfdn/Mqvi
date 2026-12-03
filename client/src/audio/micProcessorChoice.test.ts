import { describe, it, expect, vi } from "vitest";
import { desiredProcessor, ensureProcessor } from "./micProcessorChoice";

describe("desiredProcessor", () => {
  it.each([
    ["standard", 50, 100, "rnnoise"],
    ["strong", 50, 100, "gtcrn"],
    ["off", 50, 100, "vadgate"],
    ["off", 100, 100, "none"],
  ] as const)("should pick %s/%i/%i → %s", (mode, sensitivity, inputVolume, want) => {
    expect(desiredProcessor(mode, sensitivity, inputVolume)).toBe(want);
  });

  // Input level is applied inside a processor; with nothing attached the slider did nothing.
  it("should attach a gain-only gate when only the input level is set", () => {
    expect(desiredProcessor("off", 100, 150)).toBe("vadgate");
    expect(desiredProcessor("off", 100, 60)).toBe("vadgate");
  });
});

function fakeTrack(attached: unknown = undefined) {
  let processor = attached;
  return {
    getProcessor: () => processor,
    setProcessor: vi.fn(async (p: unknown) => {
      processor = p;
    }),
  };
}

describe("ensureProcessor", () => {
  // LiveKit destroys the processor with the track on a disconnect. The rejoin publishes a new track,
  // and the old decision — "a processor is already applied", read from memory — left it raw.
  it("should attach to a new mic track even though the previous one had a processor", async () => {
    const previous = fakeTrack({ kind: "old" });
    await ensureProcessor(previous, "rnnoise", () => ({ kind: "first" }));
    const afterRejoin = fakeTrack();

    const attached = await ensureProcessor(afterRejoin, "rnnoise", () => ({ kind: "new" }));

    expect(afterRejoin.setProcessor).toHaveBeenCalledTimes(1);
    expect(attached).toEqual({ kind: "new" });
  });

  it("should not attach a second processor to a track that has one", async () => {
    const track = fakeTrack({ kind: "live" });

    const attached = await ensureProcessor(track, "rnnoise", () => ({ kind: "extra" }));

    expect(track.setProcessor).not.toHaveBeenCalled();
    expect(attached).toBeNull();
  });

  it("should attach nothing when the settings call for none", async () => {
    const track = fakeTrack();

    expect(await ensureProcessor(track, "none", () => ({ kind: "x" }))).toBeNull();
    expect(track.setProcessor).not.toHaveBeenCalled();
  });
});
