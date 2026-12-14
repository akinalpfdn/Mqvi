import { useEffect, useRef, useState } from "react";
import { useAuthStore } from "../stores/authStore";
import { useBlockStore } from "../stores/blockStore";
import { useDMStore } from "../stores/dmStore";
import { useUIStore } from "../stores/uiStore";

/** A late create response must not open a conversation over the next screen. */
export function useOpenDirectChat(enabled = true) {
  const flight = useRef<symbol | null>(null);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => { flight.current = null; }, [enabled]);

  async function open(userId: string, name: string, close?: () => void) {
    if (!enabled || flight.current || useBlockStore.getState().isBlocked(userId)) return;
    const owner = useAuthStore.getState().user?.id;
    const dm = useDMStore.getState();
    const token = Symbol();
    flight.current = token;
    setOpening(true);
    setFailed(false);
    const existing = dm.channels.find((ch) => ch.other_user.id === userId);
    const id = existing?.id ?? await dm.createOrGetChannel(userId).catch(() => null);
    if (flight.current !== token) {
      if (!flight.current) setOpening(false);
      return;
    }
    flight.current = null;
    setOpening(false);
    if (owner !== useAuthStore.getState().user?.id) return;
    const channel = useDMStore.getState().channels.find((ch) => ch.id === id);
    if (!owner || !id || !channel || channel.other_user.id !== userId || channel.other_user.deleted_at || useBlockStore.getState().isBlocked(userId)) {
      setFailed(true);
      return;
    }
    close?.();
    dm.selectDM(id);
    useUIStore.getState().openTab(id, "dm", name);
  }

  return { open, opening, failed };
}
