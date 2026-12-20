/** What the sender's own message shows for delivery. */

import type { PendingMessage } from "../stores/outboxStore";

export type DeliveryState = "pending" | "sent" | "delivered";

/**
 * What the sender's own message shows. Nothing on anyone else's message, nothing on a failed send
 * (its bubble already says so), nothing in voice chat (sent in the foreground, no pending state).
 * For group DMs the double tick requires delivery to every eligible recipient.
 */
export function deliveryState(
  isOwn: boolean,
  mode: "channel" | "dm" | "group" | "voice",
  pending: PendingMessage | undefined,
  delivered?: boolean
): DeliveryState | null {
  if (!isOwn || mode === "voice") return null;
  if (pending) return pending.status === "sending" ? "pending" : null;
  return (mode === "dm" || mode === "group") && delivered ? "delivered" : "sent";
}
