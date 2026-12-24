/**
 * useWebSocket — WebSocket connection and event routing hook.
 *
 * Singleton — only used in AppLayout.tsx.
 * Responsibilities:
 * 1. Establish WS connection on login
 * 2. Send heartbeats (30s interval, 3 misses = disconnect)
 * 3. Route incoming events to store handlers (switch/case)
 * 4. Auto-reconnect on disconnect (exponential backoff, never gives up)
 * 5. Expose sendTyping for MessageInput
 *
 * StrictMode protection:
 * Each effect invocation gets a monotonically increasing connectionId.
 * Socket callbacks only execute if their connectionId is still active.
 * IDs are incremented (never reset) to prevent stale onclose collisions.
 */

import { useEffect, useRef, useCallback, useState } from "react";
import { ensureFreshToken } from "../api/client";
import { getMe } from "../api/auth";
import { APP_RESUME_EVENT } from "../utils/nativePlugins";
import { useP2PCallStore } from "../stores/p2pCallStore";
import {
  WS_URL,
  WS_HEARTBEAT_INTERVAL,
  WS_HEARTBEAT_PROBE_INTERVAL,
  WS_HEARTBEAT_MAX_MISS,
  WS_MAX_RECONNECT_ATTEMPTS,
} from "../utils/constants";
import { claimsNativeMediaSocket } from "../native/callRoom";
import type { WSMessage, UserStatus, VoiceJoinIntent, VoiceSwitchLeaveReason } from "../types";
import { sendVoiceJoin as sendVoiceJoinVia, sendVoiceSwitchLeave } from "../stores/shared/voiceJoin";
import { handleChannelEvent } from "./ws/channelEventHandlers";
import { handleDMEvent } from "./ws/dmEventHandlers";
import { handleVoiceEvent } from "./ws/voiceEventHandlers";
import { handleSystemEvent, stopPendingSendRecovery } from "./ws/systemEventHandlers";
import { clientPlatform } from "../utils/clientPlatform";
import { SocketTimings } from "./ws/socketTimings";
import { dispatchInConversationOrder } from "./ws/conversationOrder";
import { getDeviceId, INSTANCE_ID } from "../utils/deviceId";
import type { WSHandlerContext } from "./ws/types";

/**
 * Exponential backoff reconnect schedule (ms).
 * Fast first attempt catches brief network blips before the server-side
 * orphan grace period (35s) expires. Later attempts back off to avoid
 * thundering herd during server outages.
 */
const RECONNECT_BASE_DELAY = 1_500;
const RECONNECT_MAX_DELAY = 20_000;

/**
 * Floor between two `online`-driven immediate reconnects. A real network restore fires once; a
 * flapping interface fires repeatedly, and without this floor each fire would cancel the backoff
 * and connect again — turning the event into a reconnect loop with no backoff at all. The normal
 * exponential schedule keeps running underneath, so nothing is lost by ignoring the extra events.
 */
const ONLINE_RECONNECT_MIN_INTERVAL = 5_000;

/** Typing throttle (ms) — prevents flooding same channel */
const TYPING_THROTTLE = 3_000;

/** Call teardown ops kept until the server confirms them (see sendWS). */
const QUEUED_CALL_OPS = new Set(["p2p_call_decline", "p2p_call_end"]);
/**
 * As long as the server holds an iOS call whose app is away. A replay can only end the call it
 * names, so erring long costs a rejected op; erring short leaves both users busy.
 */
const QUEUED_CALL_OP_TTL = 4 * 60 * 60 * 1000;
const MAX_QUEUED_CALL_OPS = 8;
const PREVIOUS_CALL_CHECK_WAIT_MS = 2_000;

type QueuedCallOp = { op: string; data: { call_id: string }; at: number };

function namedCallId(data: unknown): string | null {
  const id = (data as { call_id?: unknown } | undefined)?.call_id;
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * A kept teardown is done once the server reports its call ended, or held by another app (this
 * app's end was refused, and there is nothing left for it to end).
 */
function settleCallOps(queue: QueuedCallOp[], msg: WSMessage): QueuedCallOp[] {
  if (msg.op !== "p2p_call_end" && msg.op !== "p2p_call_decline" && msg.op !== "p2p_call_accept") return queue;
  const data = msg.d as { call_id?: string; accepted_by_instance?: string } | undefined;
  const callId = namedCallId(data);
  if (!callId) return queue;
  if (msg.op === "p2p_call_accept" && (!data?.accepted_by_instance || data.accepted_by_instance === INSTANCE_ID)) {
    return queue;
  }
  return queue.filter((item) => item.data.call_id !== callId);
}

export function useWebSocket() {
  const wsRef = useRef<WebSocket | null>(null);
  const missedHeartbeatsRef = useRef<number>(0);
  const heartbeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tokenRefreshIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reconnectAttemptRef = useRef<number>(0);

  /**
   * Set once the attempt budget runs out. Retries continue, but the banner stays on
   * "disconnected" until a `ready` arrives — otherwise it would flash red→yellow→red
   * on every capped retry.
   */
  const exhaustedRef = useRef<boolean>(false);

  /** Set while the post-resume probe interval is active (see startHeartbeatRef). */
  const heartbeatProbingRef = useRef<boolean>(false);

  /** Timestamp of the last `online`-driven reconnect — see ONLINE_RECONNECT_MIN_INTERVAL. */
  const lastOnlineReconnectRef = useRef<number>(0);

  /** Restarts the heartbeat interval at the given period. Assigned inside the connect effect. */
  const startHeartbeatRef = useRef<((intervalMs: number) => void) | null>(null);

  /**
   * Monotonically increasing connection ID — StrictMode guard.
   * Never reset to 0; always incremented to keep IDs unique.
   */
  const activeConnectionIdRef = useRef<number>(0);

  const [connectionStatus, setConnectionStatus] = useState<
    "connected" | "connecting" | "disconnected"
  >("connecting");

  const [reconnectAttempt, setReconnectAttempt] = useState<number>(0);

  /** Clears the exhausted latch once the session is live again, so the next blip shows yellow. */
  const updateStatus = useCallback((status: "connected" | "connecting" | "disconnected") => {
    if (status === "connected") exhaustedRef.current = false;
    setConnectionStatus(status);
  }, []);

  /** Last typing timestamp per channel — throttle map */
  const lastTypingRef = useRef<Map<string, number>>(new Map());

  /**
   * routeEventRef — "latest ref" pattern.
   * Updated every render so onmessage always calls the freshest handler,
   * avoiding stale closures after HMR or re-renders.
   */
  const routeEventRef = useRef<(msg: WSMessage) => Promise<void>>(async () => {});

  /**
   * routeEvent — Thin dispatcher that delegates to domain-specific handler modules.
   * Each handler returns true if it handled the event, false otherwise.
   */
  async function routeEvent(msg: WSMessage) {
    // Heartbeat ack is handled inline (no store interaction)
    if (msg.op === "heartbeat_ack") {
      // Only an ack to a beat we sent proves the socket is alive. An ack buffered by the OS
      // before the app froze arrives with no beat outstanding and must not cancel the probe.
      const answeredOutstandingBeat = heartbeatProbingRef.current && missedHeartbeatsRef.current > 0;
      missedHeartbeatsRef.current = 0;

      if (answeredOutstandingBeat) {
        heartbeatProbingRef.current = false;
        startHeartbeatRef.current?.(WS_HEARTBEAT_INTERVAL);
      }
      return;
    }

    // The server is about to close this socket for a deploy (it sends this, then a clean close
    // frame ~250ms later). Reflect it in the banner now, so the brief gap reads as "reconnecting"
    // rather than a glitch. The reconnect itself is left to the normal onclose path: its first
    // attempt is already ~1.5s with ±25% jitter, which is what keeps every client from
    // reconnecting in lockstep — an aggressive zero-delay reconnect here would only tighten that
    // herd against the booting process.
    if (msg.op === "server_shutdown") {
      if (!exhaustedRef.current) updateStatus("connecting");
      return;
    }

    const ctx: WSHandlerContext = { sendVoiceJoin };

    if (await handleChannelEvent(msg)) return;
    if (await handleDMEvent(msg)) return;
    if (await handleVoiceEvent(msg, ctx)) return;
    if (await handleSystemEvent(msg, ctx, updateStatus)) return;
  }

  // Keep routeEventRef fresh every render (latest ref pattern)
  routeEventRef.current = routeEvent;

  function cleanupTimers() {
    stopPendingSendRecovery();
    if (heartbeatIntervalRef.current) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    if (tokenRefreshIntervalRef.current) {
      clearInterval(tokenRefreshIntervalRef.current);
      tokenRefreshIntervalRef.current = null;
    }
  }

  /**
   * Exponential backoff with jitter. Attempt 1 ≈ 1.5s, then 3s, 6s, ...
   * Jitter (±25%) prevents synchronized reconnects after server restart.
   * 7 attempts covers ~60s total — well beyond the 35s orphan grace period.
   */
  function getReconnectDelay(): number {
    const attempt = reconnectAttemptRef.current;
    const base = Math.min(RECONNECT_BASE_DELAY * Math.pow(2, attempt), RECONNECT_MAX_DELAY);
    const jitter = base * 0.25 * (Math.random() * 2 - 1); // ±25%
    return Math.round(base + jitter);
  }

  /**
   * sendTyping — Called by MessageInput on keystroke.
   * Throttled: max once per 3s per channel.
   */
  const sendTyping = useCallback((channelId: string) => {
    const now = Date.now();
    const lastSent = lastTypingRef.current.get(channelId) ?? 0;

    if (now - lastSent < TYPING_THROTTLE) return;

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          op: "typing",
          d: { channel_id: channelId },
        })
      );
      lastTypingRef.current.set(channelId, now);
    }
  }, []);

  /** sendDMTyping — Same throttle as channel typing. */
  const sendDMTyping = useCallback((dmChannelId: string) => {
    const now = Date.now();
    const key = `dm:${dmChannelId}`;
    const lastSent = lastTypingRef.current.get(key) ?? 0;

    if (now - lastSent < TYPING_THROTTLE) return;

    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          op: "dm_typing_start",
          d: { dm_channel_id: dmChannelId },
        })
      );
      lastTypingRef.current.set(key, now);
    }
  }, []);

  /**
   * sendPresenceUpdate — Sends presence status via WS.
   * Called by idle detection (isAuto=true) and manual status picker (isAuto=false).
   * Auto-idle does NOT persist to pref_status — so idle detection resumes after WS reconnect.
   */
  const sendPresenceUpdate = useCallback((status: UserStatus, isAuto = false) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          op: "presence_update",
          d: { status, is_auto: isAuto },
        })
      );
    }
  }, []);

  /** sendVoiceStateUpdate — Partial update: only changed fields are sent. */
  const sendVoiceStateUpdate = useCallback(
    (state: { is_muted?: boolean; is_deafened?: boolean; is_streaming?: boolean }) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            op: "voice_state_update_request",
            d: state,
          })
        );
      }
    },
    []
  );

  /** False while a reconnect is due or under way. Reads the live socket, so it never lags a render. */
  const isSocketOpen = useCallback(() => wsRef.current?.readyState === WebSocket.OPEN, []);

  const pendingCallOpsRef = useRef<QueuedCallOp[]>([]);

  /**
   * Sender for the call store. A call teardown is kept and replayed on every open until the
   * server confirms it: a page back from suspension can hold an OPEN socket that is dead, and a
   * hang-up written into it is lost. Only teardowns naming their call are kept (a replay can end
   * nothing else); a replayed initiate or accept would act on a call long gone.
   */
  const sendWS = useCallback((op: string, data?: unknown) => {
    const sent = wsRef.current?.readyState === WebSocket.OPEN;
    if (sent && wsRef.current) {
      wsRef.current.send(
        JSON.stringify({ op, d: data })
      );
    }
    const callId = QUEUED_CALL_OPS.has(op) ? namedCallId(data) : null;
    if (!callId) return sent;
    const queue = pendingCallOpsRef.current.filter((item) => item.op !== op || item.data.call_id !== callId);
    queue.push({ op, data: data as QueuedCallOp["data"], at: Date.now() });
    pendingCallOpsRef.current = queue.slice(-MAX_QUEUED_CALL_OPS);
    return sent;
  }, []);

  const sendVoiceJoin = useCallback(
    (channelId: string, intent: VoiceJoinIntent) => sendVoiceJoinVia(sendWS, channelId, intent),
    [sendWS]
  );

  const sendVoiceLeave = useCallback(
    (channelId: string, reason: VoiceSwitchLeaveReason, joinId?: string | null) => sendVoiceSwitchLeave(sendWS, channelId, reason, joinId),
    [sendWS]
  );

  // Register WS sender in P2P call store
  useP2PCallStore.getState().registerSendWS(sendWS);

  // ─── Effect: Mount/unmount lifecycle ───
  useEffect(() => {
    const myId = ++activeConnectionIdRef.current;
    const timings = new SocketTimings();

    /**
     * (Re)starts the heartbeat at the given period. A socket that misses
     * WS_HEARTBEAT_MAX_MISS acks closes itself — the single close path, shared by the
     * steady-state interval and the post-resume probe. Reads wsRef at tick time so it
     * never holds a stale socket.
     */
    function startHeartbeat(intervalMs: number) {
      if (heartbeatIntervalRef.current) clearInterval(heartbeatIntervalRef.current);

      heartbeatIntervalRef.current = setInterval(() => {
        const socket = wsRef.current;
        if (activeConnectionIdRef.current !== myId || !socket) {
          if (heartbeatIntervalRef.current) clearInterval(heartbeatIntervalRef.current);
          heartbeatIntervalRef.current = null;
          return;
        }

        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ op: "heartbeat" }));
          missedHeartbeatsRef.current++;

          if (missedHeartbeatsRef.current >= WS_HEARTBEAT_MAX_MISS) {
            timings.closing("heartbeat");
            socket.close();
          }
        }
      }, intervalMs);
    }

    startHeartbeatRef.current = startHeartbeat;

    /**
     * scheduleReconnect — Exponential backoff. After the attempt budget runs out the
     * banner reports failure, but retries keep going at RECONNECT_MAX_DELAY: on mobile a
     * tunnel easily outlasts the budget, and the banner's only manual escape is a full
     * page reload that would also tear down an active LiveKit session.
     */
    function scheduleReconnect() {
      if (activeConnectionIdRef.current !== myId) return;

      const delay = getReconnectDelay();

      if (reconnectAttemptRef.current >= WS_MAX_RECONNECT_ATTEMPTS) {
        exhaustedRef.current = true;
        updateStatus("disconnected");
      } else {
        reconnectAttemptRef.current++;
        setReconnectAttempt(reconnectAttemptRef.current);
      }

      reconnectTimeoutRef.current = setTimeout(() => {
        if (activeConnectionIdRef.current === myId) {
          doConnect();
        }
      }, delay);
    }

    /**
     * doConnect — Establishes WS connection within this effect scope.
     * Refreshes token before connecting (WS has no 401 retry mechanism).
     */
    async function doConnect() {
      if (activeConnectionIdRef.current !== myId) return;

      // Once exhausted the banner stays red until `ready` — a capped retry every 20s
      // must not flip it back to "connecting".
      if (!exhaustedRef.current) updateStatus("connecting");

      let token: string | null = null;
      try {
        token = await ensureFreshToken();
      } catch {
        // Server may be down — network error on refresh
      }

      if (activeConnectionIdRef.current !== myId) return;

      if (!token) {
        scheduleReconnect();
        return;
      }

      // The URL says whether this page holds the previous page's call, so that must be known.
      // Bounded: a native call that never answers must not keep the app offline.
      await Promise.race([
        useP2PCallStore.getState()._previousPageCallChecked.catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, PREVIOUS_CALL_CHECK_WAIT_MS)),
      ]);
      if (activeConnectionIdRef.current !== myId) return;

      cleanupTimers();
      if (wsRef.current) {
        // Resume/online can beat onclose. That callback will be stale by
        // the time it runs, so retire this socket's samples here as well.
        timings.closed();
        wsRef.current.close();
        wsRef.current = null;
      }

      let socket: WebSocket;
      try {
        // device_id lets the server address ONE of the user's devices — so it can skip the one
        // that just answered a call when it tells the rest to stop ringing. instance_id lets only
        // this app take its call back after a reconnect.
        const heldCall = useP2PCallStore.getState()._adoptCandidate?.callId;
        socket = new WebSocket(
          `${WS_URL}?token=${token}&device_id=${encodeURIComponent(getDeviceId())}&instance_id=${INSTANCE_ID}` +
            // This app's voice call is bound to INSTANCE_ID; a client that does not say so keeps the old rules.
            "&voice_ownership=1&group_dms=1&group_calls=1&ws_timing=" + clientPlatform() +
            // iOS call media is native and outlives this page's suspension in the background.
            (claimsNativeMediaSocket() ? "&native_media=1" : "") +
            // A call the previous page left running, which this page is about to take over.
            (heldCall ? `&holds_call=${encodeURIComponent(heldCall)}` : ""),
        );
      } catch (err) {
        // A malformed WS_URL throws synchronously. Without this the hook would sit on
        // "connecting" forever, since no socket exists to fire onclose.
        console.warn("[useWebSocket] failed to open socket", err);
        scheduleReconnect();
        return;
      }
      wsRef.current = socket;
      let opened = false;

      // ─── onopen ───
      socket.onopen = () => {
        if (activeConnectionIdRef.current !== myId || wsRef.current !== socket) return;
        opened = true;

        reconnectAttemptRef.current = 0;
        setReconnectAttempt(0);
        missedHeartbeatsRef.current = 0;
        heartbeatProbingRef.current = false;

        startHeartbeat(WS_HEARTBEAT_INTERVAL);

        // Replay every call teardown the server has not confirmed; see sendWS.
        const live = pendingCallOpsRef.current.filter((item) => Date.now() - item.at <= QUEUED_CALL_OP_TTL);
        pendingCallOpsRef.current = live;
        for (const item of live) {
          socket.send(JSON.stringify({ op: item.op, d: item.data }));
        }

        // Proactive token refresh every 10min while WS is open.
        // Access token expires at 15min — 10min gives 5min buffer.
        // On failure, retries every 10s (up to 9 times) for smooth recovery.
        const TOKEN_REFRESH_INTERVAL = 10 * 60 * 1000;
        const TOKEN_REFRESH_RETRY_DELAY = 10_000;
        const TOKEN_REFRESH_MAX_RETRIES = 9;

        tokenRefreshIntervalRef.current = setInterval(async () => {
          if (activeConnectionIdRef.current !== myId) {
            clearInterval(tokenRefreshIntervalRef.current!);
            return;
          }

          for (let attempt = 0; attempt < TOKEN_REFRESH_MAX_RETRIES; attempt++) {
            try {
              await ensureFreshToken();
              break;
            } catch {
              console.warn(`[useWebSocket] Token refresh attempt ${attempt + 1} failed`);
              if (attempt < TOKEN_REFRESH_MAX_RETRIES - 1) {
                await new Promise((r) => setTimeout(r, TOKEN_REFRESH_RETRY_DELAY));
                if (activeConnectionIdRef.current !== myId) return;
              }
            }
          }
        }, TOKEN_REFRESH_INTERVAL);
      };

      // ─── onmessage ───
      socket.onmessage = (event: MessageEvent) => {
        if (activeConnectionIdRef.current !== myId || wsRef.current !== socket) return;

        let msg: WSMessage;
        try {
          msg = JSON.parse(event.data as string);
        } catch {
          return;
        }

        pendingCallOpsRef.current = settleCallOps(pendingCallOpsRef.current, msg);
        // Route via ref for closure freshness; a conversation's events apply in arrival order.
        if (msg.op === "server_shutdown") timings.closing("shutdown");
        const measure = timings.sample(msg.ws_sample, msg.op === "ready", (frame) => {
          if (wsRef.current === socket && socket.readyState === WebSocket.OPEN) socket.send(frame);
        });
        void dispatchInConversationOrder(msg, (m) =>
          measure ? measure(() => routeEventRef.current(m)) : routeEventRef.current(m),
        );
      };

      // ─── onclose ───
      socket.onclose = (event: CloseEvent) => {
        // Stale socket guard — critical for StrictMode
        if (activeConnectionIdRef.current !== myId) return;
        // A socket we already replaced still fires onclose. Without this it would clear the
        // live socket's timers and schedule a reconnect that kills the healthy connection.
        if (wsRef.current !== socket) return;

        timings.closed(event.code, opened);
        console.warn(`[useWebSocket] socket closed: code=${event.code} reason=${event.reason || "-"}`);

        // A close is the start of a reconnect, not a failure — scheduleReconnect owns the
        // decision to report failure once the attempt budget is spent.
        if (!exhaustedRef.current) updateStatus("connecting");
        cleanupTimers();
        // A refused handshake looks like any drop: the browser hides the 401. If this device was
        // signed out elsewhere its access token is still unexpired, so nothing else would notice
        // — ask the API, whose 401 → refresh → rejection path signs the device out. A server that
        // is simply down answers transiently and the backoff carries on.
        if (!opened) void getMe();
        scheduleReconnect();
      };

      // ─── onerror ───
      socket.onerror = () => {
        // onclose will fire — no additional handling needed
      };
    }

    doConnect();

    /**
     * Abandons the pending backoff and connects now. The armed retry MUST be cancelled first:
     * doConnect awaits a token refresh before it reaches cleanupTimers, and a timer firing inside
     * that window starts a second connect under the same connectionId — two sockets, both passing
     * the staleness guard.
     */
    function reconnectNow() {
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
      reconnectAttemptRef.current = 0;
      setReconnectAttempt(0);
      exhaustedRef.current = false;
      doConnect();
    }

    /**
     * Probes a socket that claims to be OPEN after the environment changed under it. The server
     * drops us after pongWait (90s) while the WebView's timers are frozen, and a half-open socket
     * never reports the FIN — so OPEN is not proof of life. A shorter period detects a dead socket
     * in 3 × 10s instead of 3 × 30s.
     */
    function probeLiveness() {
      missedHeartbeatsRef.current = 0;
      heartbeatProbingRef.current = true;
      startHeartbeat(WS_HEARTBEAT_PROBE_INTERVAL);
    }

    // App resume listener — mobile background → foreground
    function onAppResume() {
      timings.visibilityChanged();
      if (activeConnectionIdRef.current !== myId) return;

      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        reconnectNow();
        return;
      }

      if (ws.readyState === WebSocket.OPEN) probeLiveness();
    }

    /**
     * The OS says the interface came back. Without this the client sits out the rest of its
     * backoff — up to RECONNECT_MAX_DELAY — after the reason it was failing is already gone.
     * Rate-floored, because `online` is OS-driven and fires on every flap; onAppResume needs no
     * such floor since a human triggers it.
     */
    function onNetworkOnline() {
      if (activeConnectionIdRef.current !== myId) return;

      const now = Date.now();
      if (now - lastOnlineReconnectRef.current < ONLINE_RECONNECT_MIN_INTERVAL) return;
      lastOnlineReconnectRef.current = now;

      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        reconnectNow();
        return;
      }

      // CONNECTING falls through both branches on purpose: an attempt is already in flight and
      // restarting it would only throw away progress.
      if (ws.readyState === WebSocket.OPEN) probeLiveness();
    }

    window.addEventListener(APP_RESUME_EVENT, onAppResume);
    window.addEventListener("online", onNetworkOnline);

    return () => {
      // Increment (not reset) to invalidate all callbacks from this connection
      activeConnectionIdRef.current = myId + 1;
      cleanupTimers();
      timings.stop();
      startHeartbeatRef.current = null;
      heartbeatProbingRef.current = false;
      window.removeEventListener(APP_RESUME_EVENT, onAppResume);
      window.removeEventListener("online", onNetworkOnline);

      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [updateStatus]);

  return { sendTyping, sendDMTyping, sendPresenceUpdate, sendVoiceJoin, sendVoiceLeave, sendVoiceStateUpdate, sendWS, isSocketOpen, connectionStatus, reconnectAttempt };
}
