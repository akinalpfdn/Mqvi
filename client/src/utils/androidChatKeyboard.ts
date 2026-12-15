// A phone chat takes the final IME space in one step. Other inputs keep the
// regular frame stream, including when an older shell provides no target.
const CHAT_FIELDS = ".phone-composer, .phone-dm-search, .phone-picker-drawer";

export function androidChatKeyboard() {
  let fromChat = false;
  let snapped = false;

  function begin(showing: boolean, inset: number | undefined) {
    const active = document.activeElement;
    // Blurring the editor to show a picker can precede willHide.
    const inChat = !!active?.closest(CHAT_FIELDS) ||
      (!showing && fromChat && (!active || active === document.body));
    fromChat = inChat;
    snapped = false;
    if (!inChat || inset === undefined || !Number.isFinite(inset) || inset < 0) return false;

    const root = document.documentElement.style;
    if (parseFloat(root.getPropertyValue("--keyboard-inset")) !== inset) {
      root.setProperty("--keyboard-inset", inset + "px");
    }
    snapped = true;
    return true;
  }

  // Progress already queued before native receives the acknowledgement must
  // not move the chat back. The noncancelable end always reconciles the inset.
  function frame(event: Event) {
    if (!event.cancelable) snapped = false;
    else if (snapped) event.preventDefault();
  }

  function stop() {
    fromChat = false;
    snapped = false;
  }

  return { begin, frame, stop };
}
