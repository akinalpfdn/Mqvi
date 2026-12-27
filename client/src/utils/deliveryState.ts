/** What the sender's own message shows for delivery. */

import type { PendingMessage } from "../stores/outboxStore";

export type DeliveryState = "pending" | "sent" | "delivered" | "read";

/**
 * What the sender's own message shows. Nothing on anyone else's message, nothing on a failed send
 * (its bubble already says so), nothing in voice chat (sent in the foreground, no pending state).
 * For group DMs the double tick requires delivery to every eligible recipient, the blue one a read by each of them.
 * A read message was received, whether its delivery was reported or not.
 */
export function deliveryState(
  isOwn: boolean,
  mode: "channel" | "dm" | "group" | "voice",
  pending: PendingMessage | undefined,
  { delivered, read }: { delivered?: boolean; read?: boolean } = {}
): DeliveryState | null {
  if (!isOwn || mode === "voice") return null;
  if (pending) return pending.status === "sending" ? "pending" : null;
  if (mode === "channel") return "sent";
  return read ? "read" : delivered ? "delivered" : "sent";
}
