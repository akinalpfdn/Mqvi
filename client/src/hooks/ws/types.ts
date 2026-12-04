/**
 * Shared types for WS event handler modules.
 */

import type { WSMessage, VoiceJoinIntent } from "../../types";

/**
 * Context passed to WS event handlers.
 * Contains send functions that require the active WebSocket reference.
 */
export type WSHandlerContext = {
  sendVoiceJoin: (channelId: string, intent: VoiceJoinIntent) => void;
};

/** WS event handler signature */
export type WSEventHandler = (
  msg: WSMessage,
  ctx: WSHandlerContext
) => void | Promise<void>;
