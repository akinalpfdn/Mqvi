import { describe, it, expect, vi } from "vitest";
import { desiredProcessor, reconcileProcessor, type ProcessorKind } from "./micProcessorChoice";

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

class Proc {
  kind: Exclude<ProcessorKind, "none">;
  sensitivity = 0;
  inputVolume = 0;
  constructor(kind: Exclude<ProcessorKind, "none">) {
    this.kind = kind;
  }
  setMicSensitivity(v: number) {
    this.sensitivity = v;
  }
  setInputVolume(v: number) {
    this.inputVolume = v;
  }
}

function fakeTrack(attached?: Proc) {
  let processor = attached;
  return {
    getProcessor: () => processor,
    setProcessor: vi.fn(async (p: Proc) => {
      processor = p;
    }),
    stopProcessor: vi.fn(async () => {
      processor = undefined;
    }),
  };
}

const levels = { sensitivity: 70, inputVolume: 120 };
const kindOf = (p: Proc | null): ProcessorKind => p?.kind ?? "none";
const create = (kind: Exclude<ProcessorKind, "none">) => new Proc(kind);

describe("reconcileProcessor", () => {
  // LiveKit destroys the processor with the track on a disconnect. The rejoin publishes a new track,
  // and the old decision — "a processor is already applied", read from memory — left it raw.
  it("should attach to a new mic track even though the previous one had a processor", async () => {
    await reconcileProcessor(fakeTrack(new Proc("rnnoise")), "rnnoise", levels, create, kindOf);
    const afterRejoin = fakeTrack();

    const attached = await reconcileProcessor(afterRejoin, "rnnoise", levels, create, kindOf);

    expect(afterRejoin.setProcessor).toHaveBeenCalledTimes(1);
    expect(attached?.kind).toBe("rnnoise");
  });

  it("should adjust a processor of the right kind instead of attaching another", async () => {
    const live = new Proc("rnnoise");
    const track = fakeTrack(live);

    const attached = await reconcileProcessor(track, "rnnoise", levels, create, kindOf);

    expect(track.setProcessor).not.toHaveBeenCalled();
    expect(attached).toBe(live);
    expect(live.sensitivity).toBe(70);
    expect(live.inputVolume).toBe(120);
  });

  it("should replace a processor of another kind", async () => {
    const track = fakeTrack(new Proc("rnnoise"));

    const attached = await reconcileProcessor(track, "vadgate", levels, create, kindOf);

    expect(track.stopProcessor).toHaveBeenCalledTimes(1);
    expect(attached?.kind).toBe("vadgate");
  });

  it("should remove the processor when the settings call for none", async () => {
    const track = fakeTrack(new Proc("vadgate"));

    expect(await reconcileProcessor(track, "none", levels, create, kindOf)).toBeNull();
    expect(track.getProcessor()).toBeUndefined();
    expect(track.setProcessor).not.toHaveBeenCalled();
  });
});
