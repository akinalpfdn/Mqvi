import type { GroupDMEntry } from "../api/groupDM";
import { getAccessToken } from "../api/client";
import { getCapacitorPlatform, SERVER_URL } from "../utils/constants";
import { sessionClaims } from "../utils/sessionClaims";
import { P2PCall } from "./callNotifications";

// A registration and the group list may arrive in either order. Never send
// conversation names through the push provider or carry them across accounts.
let current: { account: string; names: Record<string, string> } | undefined;
export function syncGroupRingNames(entries?: GroupDMEntry[]) {
  if (!["android", "ios"].includes(getCapacitorPlatform())) return;
  const account = sessionClaims(getAccessToken())?.user_id;
  if (!account) { current = undefined; return; }
  if (entries) {
    const names: Record<string, string> = {};
    for (const g of entries) {
      if ("membership_id" in g) names[`group:${g.id}:${g.membership_id}`] = g.name;
    }
    if (current?.account === account && JSON.stringify(current.names) === JSON.stringify(names)) return;
    current = { account, names };
  }
  if (current?.account === account) {
    void P2PCall.groupNames({ account, server: SERVER_URL, names: current.names }).catch(() => {});
  }
}
