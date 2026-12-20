import type { GroupDMEntry, JoinedGroup, GroupInvite } from "../../api/groupDM";
import type { DMChannelWithUser } from "../../types";
import { searchKey } from "../../utils/mobileSearch";
import { joined } from "../../stores/groupDMStore";

type Row = { kind: "direct"; dm: DMChannelWithUser } | { kind: "group"; entry: JoinedGroup };

export function groupTime(group: JoinedGroup) {
  return group.last_message?.created_at ?? group.created_at ?? null;
}

// Preserve the pair inbox order, including pinned and pending conversations.
export function inboxRows(direct: DMChannelWithUser[], groups: GroupDMEntry[], filter = "") {
  const invites: GroupInvite[] = [];
  const rows: Row[] = direct.map((dm) => ({ kind: "direct", dm }));
  const chats: JoinedGroup[] = [];
  for (const g of groups) {
    if (filter && !searchKey(g.name).includes(filter)) continue;
    if (joined(g)) chats.push(g);
    else invites.push(g);
  }
  if (chats.length) {
    const time = (date: string | null) => Date.parse(date ?? "") || 0;
    chats.sort((a, b) => time(groupTime(b)) - time(groupTime(a)));
    let offset = 0;
    for (const entry of chats) {
      while (offset < rows.length) {
        const row = rows[offset];
        if (row.kind === "direct" && !row.dm.is_pinned &&
          time(row.dm.last_message_at ?? row.dm.created_at) < time(groupTime(entry))) break;
        offset++;
      }
      rows.splice(offset++, 0, { kind: "group", entry });
    }
  }
  return { rows, invites };
}
