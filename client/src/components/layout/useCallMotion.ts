import { createContext, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useUIStore, type Tab } from "../../stores/uiStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";

export const MinimizeCall = createContext<(() => void) | null>(null);

function session(tab: Tab) {
  if (tab.type === "p2p") {
    const call = useP2PCallStore.getState().activeCall;
    return call?.id === tab.channelId ? call.id : null;
  }
  const voice = useVoiceStore.getState();
  return voice.currentVoiceChannelId === tab.channelId ? voice.voiceJoinId : null;
}

export function useCallMotion(tab: Tab | undefined) {
  const stack = useRef<HTMLDivElement>(null);
  const motion = useRef<(() => void) | null>(null);
  const back = useUIStore((s) => s.backFromMobileTab);
  const call = tab?.type === "voice" || tab?.type === "screen" || tab?.type === "p2p" ? tab : null;

  const [enteringRoom, setEnteringRoom] = useState<string | null>(null);
  const direction = useRef<"minimize" | "restore" | null>(null);
  const origin = useRef<{ channelId: string; position: string } | null>(null);

  function enterRoom(channelId: string, button: HTMLElement) {
    // Capture the row before permission prompts or participant updates can move it.
    const row = button.getBoundingClientRect();
    const host = stack.current?.getBoundingClientRect();
    const position = host && row.width && row.height
      ? `${row.left + row.width / 2 - host.left}px ${row.top + row.height / 2 - host.top}px`
      : "top center";
    setEnteringRoom(channelId);
    return (open: boolean) => {
      setEnteringRoom((current) => current === channelId ? null : current);
      if (open) origin.current = { channelId, position };
    };
  }

  useLayoutEffect(() => {
    const host = stack.current;
    if (!host) return;
    const source = origin.current;
    if (source && tab?.type === "voice" && source.channelId === tab.channelId) {
      host.style.setProperty("--call-origin", source.position);
      host.dataset.callMotion = "restore";
    } else {
      host.style.removeProperty("--call-origin");
      if (direction.current) host.dataset.callMotion = direction.current;
      else delete host.dataset.callMotion;
    }
    origin.current = null;
    direction.current = null;
  }, [tab?.id, tab?.type, tab?.channelId]);

  useLayoutEffect(() => () => motion.current?.(), [tab?.id]);

  const minimize = useCallback(() => {
    if (!call || motion.current) return;
    const page = stack.current?.querySelector<HTMLElement>(":scope > .phone-page");
    const owner = session(call);
    if (!owner || !page?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      back(call.id);
      return;
    }
    // Also wake native video layout for hardware Back, which has no touch event.
    page.classList.add("call-minimizing");
    const shrink = page.animate([
      { transformOrigin: "top center", transform: "none", opacity: 1 },
      { transformOrigin: "top center", transform: "scale(.22)", opacity: 0 },
    ], { duration: 220, easing: "cubic-bezier(.45,0,.28,1)", fill: "forwards" });
    const clear = () => {
      shrink.onfinish = shrink.oncancel = null;
      page.classList.remove("call-minimizing");
      shrink.cancel();
      motion.current = null;
    };
    motion.current = clear;
    shrink.onfinish = shrink.oncancel = () => {
      if (motion.current !== clear) return;
      if (!page.isConnected || session(call) !== owner) return clear();
      direction.current = "minimize";
      back(call.id);
      const current = useUIStore.getState();
      if (current.panels[current.activePanelId]?.activeTabId === call.id) {
        direction.current = null;
        clear();
      }
    };
  }, [back, call]);

  function restoring() {
    direction.current = "restore";
  }
  return { stack, minimize: call ? minimize : null, restoring, enteringRoom, enterRoom };
}
