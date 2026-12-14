/** The hold ends where the finger lifts, even when iOS hands the touch to something else. */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";

const recorder = vi.hoisted(() => ({
  state: "idle" as "idle" | "recording",
  start: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("../../hooks/useVoiceRecorder", () => ({
  useVoiceRecorder: () => ({ ...recorder, elapsedMs: 0, levels: [0, 32, 65, 96] }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import VoiceRecordButton from "./VoiceRecordButton";

// jsdom has no PointerEvent.
class FakePointerEvent extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
    super(type, { bubbles: true, cancelable: true, ...init });
    this.pointerId = init.pointerId ?? 1;
  }
}
Object.defineProperty(window, "PointerEvent", { value: FakePointerEvent, configurable: true });

const clip = new File(["x"], "voice.webm");
let now = 0;

beforeEach(() => {
  recorder.state = "idle";
  recorder.start.mockReset().mockImplementation(async () => {
    recorder.state = "recording";
    return true;
  });
  recorder.stop.mockReset().mockResolvedValue(clip);
  recorder.cancel.mockReset();
  now = 10_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

async function hold(onRecorded = vi.fn(), phone = false) {
  const view = render(<VoiceRecordButton phone={phone} onRecorded={onRecorded} />);
  const mic = screen.getByTitle("voiceMessageHold");
  await act(async () => {
    fireEvent(mic, new FakePointerEvent("pointerdown", { clientX: 300, clientY: 500 }));
  });
  view.rerender(<VoiceRecordButton phone={phone} onRecorded={onRecorded} />);
  return { onRecorded, view };
}

function pointer(type: string, clientX: number, clientY = 500, pointerId = 1) {
  fireEvent(window, new FakePointerEvent(type, { clientX, clientY, pointerId }));
}

describe("phone recording gestures", () => {
  it.each([true, false])("keeps live input visible in hands-free mode (phone %s)", async (phone) => {
    const { view } = await hold(vi.fn(), phone);
    const wave = view.container.querySelector<SVGSVGElement>(".voice-rec-overlay .voice-wave");
    expect(wave).toBeInTheDocument();
    pointer("pointermove", 300, 380);
    pointer("pointerup", 300, 380);
    expect(view.container.querySelector(".voice-rec-overlay.locked")).toContainElement(wave);
  });

  it("follows the active finger and discards only on release past the left threshold", async () => {
    const { onRecorded } = await hold(vi.fn(), true);
    now += 1200;
    pointer("pointermove", 215, 430, 2);
    expect(screen.queryByText("voiceMessageRelease")).toBeNull();
    pointer("pointermove", 216, 430);
    expect(screen.queryByText("voiceMessageRelease")).toBeNull();
    pointer("pointermove", 215, 430);
    expect(screen.getByRole("status")).toHaveTextContent("voiceMessageRelease");
    expect(recorder.cancel).not.toHaveBeenCalled();
    pointer("pointerup", 215, 430);
    expect(recorder.cancel).toHaveBeenCalledOnce();
    expect(recorder.stop).not.toHaveBeenCalled();
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("allows moving back from cancel to stage the clip normally", async () => {
    const { onRecorded } = await hold(vi.fn(), true);
    now += 1000;
    pointer("pointermove", 190);
    pointer("pointermove", 260);
    expect(screen.getByRole("status")).toHaveTextContent("voiceMessageCancel");
    await act(async () => pointer("pointerup", 260));
    expect(recorder.cancel).not.toHaveBeenCalled();
    expect(onRecorded).toHaveBeenCalledWith(clip);
  });

  it("keeps an upward lock through sideways movement and stages only on Done", async () => {
    const { onRecorded } = await hold(vi.fn(), true);
    pointer("pointermove", 285, 401);
    expect(screen.queryByRole("button", { name: "voiceMessageDone" })).toBeNull();
    pointer("pointermove", 285, 400);
    pointer("pointermove", 180);
    pointer("pointerup", 180);
    expect(recorder.cancel).not.toHaveBeenCalled();
    expect(recorder.stop).not.toHaveBeenCalled();
    now += 1500;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "voiceMessageDone" })); });
    expect(onRecorded).toHaveBeenCalledOnce();
  });

  it("discards a locked clip with the cancel icon", async () => {
    const { onRecorded } = await hold(vi.fn(), true);
    pointer("pointermove", 300, 400);
    pointer("pointerup", 300, 400);
    now += 1500;
    fireEvent.click(screen.getByRole("button", { name: "voiceMessageCancel" }));
    expect(recorder.cancel).toHaveBeenCalledOnce();
    expect(recorder.stop).not.toHaveBeenCalled();
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("discards after capture loss and ignores a later release", async () => {
    const { onRecorded } = await hold(vi.fn(), true);
    now += 1000;
    pointer("lostpointercapture", 280);
    pointer("pointerup", 280);
    expect(recorder.cancel).toHaveBeenCalledOnce();
    expect(recorder.stop).not.toHaveBeenCalled();
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("does not stage a short tap", async () => {
    const { onRecorded } = await hold(vi.fn(), true);
    now += 499;
    await act(async () => pointer("pointerup", 300));
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("leaves horizontal desktop drags unchanged", async () => {
    const { onRecorded } = await hold();
    now += 900;
    pointer("pointermove", 160);
    await act(async () => pointer("pointerup", 160));
    expect(onRecorded).toHaveBeenCalledWith(clip);
  });
});

describe("holding the mic", () => {
  it("stages the clip when the finger lifts outside the button", async () => {
    const { onRecorded } = await hold();
    now += 2000;

    await act(async () => {
      window.dispatchEvent(new FakePointerEvent("pointerup"));
    });

    expect(recorder.stop).toHaveBeenCalledTimes(1);
    expect(onRecorded).toHaveBeenCalledWith(clip);
  });

  it("drops the recording when the system cancels the touch", async () => {
    await hold();

    await act(async () => {
      window.dispatchEvent(new FakePointerEvent("pointercancel"));
    });

    expect(recorder.cancel).toHaveBeenCalledTimes(1);
    expect(recorder.stop).not.toHaveBeenCalled();
  });

  it("locks when the finger slides up anywhere, and lifting then keeps recording", async () => {
    const { view } = await hold();

    await act(async () => {
      window.dispatchEvent(new FakePointerEvent("pointermove", { clientY: 430 }));
    });
    view.rerender(<VoiceRecordButton onRecorded={vi.fn()} />);
    await act(async () => {
      window.dispatchEvent(new FakePointerEvent("pointerup"));
    });

    expect(recorder.stop).not.toHaveBeenCalled();
    expect(screen.getByText("voiceMessageDone")).toBeTruthy();
  });

  it("shows where to slide while held", async () => {
    const { view } = await hold();
    expect(view.container.querySelector(".voice-rec-lock")).not.toBeNull();
  });

  it("ignores another finger lifting", async () => {
    await hold();

    await act(async () => {
      window.dispatchEvent(new FakePointerEvent("pointerup", { pointerId: 2 }));
    });

    expect(recorder.stop).not.toHaveBeenCalled();
  });

  describe("pressed again while the recorder is still starting", () => {
    function deferredStarts() {
      const pending: ((ok: boolean) => void)[] = [];
      recorder.start.mockImplementation(
        () =>
          new Promise<boolean>((resolve) =>
            pending.push((ok) => {
              if (ok) recorder.state = "recording";
              resolve(ok);
            }),
          ),
      );
      return pending;
    }
    const press = async (mic: HTMLElement) =>
      act(async () => {
        fireEvent(mic, new FakePointerEvent("pointerdown", { clientY: 500 }));
      });
    const lift = async () =>
      act(async () => {
        window.dispatchEvent(new FakePointerEvent("pointerup"));
      });

    it("clears a denied phone hold and accepts the next press", async () => {
      const pending = deferredStarts();
      const { view, onRecorded } = await hold(vi.fn(), true);
      expect(view.container.querySelector(".voice-rec-mic")).toBeInTheDocument();
      expect(view.container.querySelector(".voice-rec-dot")).toBeNull();
      expect(screen.queryByText("0:00")).toBeNull();
      pointer("pointermove", 200);
      await act(async () => pending[0](false));
      expect(view.container.querySelector(".voice-rec-overlay")).toBeNull();
      pointer("pointerup", 200);
      expect(recorder.cancel).not.toHaveBeenCalled();
      await press(screen.getByTitle("voiceMessageHold"));
      const mic = view.container.querySelector(".voice-rec-mic");
      await act(async () => pending[1](true));
      view.rerender(<VoiceRecordButton phone onRecorded={onRecorded} />);
      expect(view.container.querySelector(".voice-rec-mic")).toBe(mic);
      expect(screen.getByRole("status")).toHaveTextContent("voiceMessageCancel");
      now += 800;
      await act(async () => pointer("pointerup", 0));
      expect(onRecorded).toHaveBeenCalledWith(clip);
    });

    it("aborts a phone hold released before permission even after an upward drag", async () => {
      const pending = deferredStarts();
      const { onRecorded } = await hold(vi.fn(), true);
      pointer("pointermove", 300, 400);
      pointer("pointerup", 300, 400);
      expect(recorder.cancel).toHaveBeenCalledOnce();
      await act(async () => pending[0](false));
      expect(recorder.stop).not.toHaveBeenCalled();
      expect(onRecorded).not.toHaveBeenCalled();
    });

    it("ignores a quick second tap instead of losing track of the hold", async () => {
      const pending = deferredStarts();
      render(<VoiceRecordButton onRecorded={vi.fn()} />);
      const mic = screen.getByTitle("voiceMessageHold");

      await press(mic);
      await lift();
      await press(mic);
      expect(recorder.start).toHaveBeenCalledTimes(1);

      await act(async () => pending[0](true));
      // The first tap was released before it went live: staged and discarded as too short.
      expect(recorder.stop).toHaveBeenCalledTimes(1);
    });

    it("keeps the new hold's lift when a dropped hold's start resolves late", async () => {
      const pending = deferredStarts();
      const onRecorded = vi.fn();
      const view = render(<VoiceRecordButton onRecorded={onRecorded} />);
      const mic = screen.getByTitle("voiceMessageHold");

      await press(mic);
      await act(async () => {
        window.dispatchEvent(new FakePointerEvent("pointercancel"));
      });
      await press(mic);
      await act(async () => pending[0](false)); // the dropped hold's start, aborted
      await act(async () => pending[1](true));
      view.rerender(<VoiceRecordButton onRecorded={onRecorded} />);

      now += 2000;
      await lift();
      expect(recorder.stop).toHaveBeenCalledTimes(1);
      expect(onRecorded).toHaveBeenCalledWith(clip);
    });
  });
});
