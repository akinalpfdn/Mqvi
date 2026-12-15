import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToastStore } from "../../stores/toastStore";
import { useUIStore } from "../../stores/uiStore";
import { searchMessages } from "../../api/search";
import { searchCachedMessages } from "../../crypto/keyStorage";
import { useAuthStore } from "../../stores/authStore";
import { useBlockStore } from "../../stores/blockStore";
import { useMemberStore } from "../../stores/memberStore";
import { useMessageStore } from "../../stores/messageStore";
import { useRoleStore } from "../../stores/roleStore";
import { selectServerE2EE, useServerStore } from "../../stores/serverStore";
import { mentionsToText } from "../../utils/mentions";
import MessageSearch from "./MessageSearch";

function heldMessages(id: string) {
  return useMessageStore.getState().messagesByChannel[id];
}

type Props = {
  channelId: string;
  serverId?: string;
  initialQuery?: string;
  onClose: () => void;
};

export default function SearchPanel({ channelId, serverId, initialQuery, onClose }: Props) {
  const server = useServerStore((s) => serverId ?? s.activeServerId);
  const encrypted = useServerStore(selectServerE2EE(server));
  const owner = useAuthStore((s) => s.user?.id);
  const known = useBlockStore((s) => s.hasLoaded);
  const blocked = useBlockStore((s) => s.blockedUserIds);
  const members = useMemberStore((s) => server ? s.membersByServer[server] : undefined);
  const roles = useRoleStore((s) => server ? s.rolesByServer[server] : undefined);
  const select = useMessageStore((s) => s.setScrollToMessageId);
  const scope = JSON.stringify([owner, server, channelId, encrypted]);
  const [initialScope] = useState(scope);

  const phone = useUIStore((s) => s.singleConversation);
  const { t } = useTranslation("chat");
  const directory = useMemo(() => new Map(members?.map((member) => [member.id, member])), [members]);
  const jump = useRef(0);
  useEffect(() => () => { jump.current++; }, [scope]);
  async function selectResult(id: string) {
    if (phone) return select(id);
    const current = ++jump.current;
    const state = useMessageStore.getState;
    let previous: string | undefined;
    while (current === jump.current && owner === useAuthStore.getState().user?.id) {
      const list = heldMessages(channelId);
      const target = list?.find((msg) => msg.id === id);
      const blocks = useBlockStore.getState();
      if (target && blocks.hasLoaded && !blocks.isBlocked(target.user_id)) {
        select(id);
        onClose();
        return;
      }
      const before = list?.[0]?.id;
      if (target || !before || previous === before || !state().hasMoreByChannel[channelId]) {
        useToastStore.getState().addToast("error", t("messageUnavailable"));
        return;
      }
      previous = before;
      const result = await state().fetchOlderMessages(channelId, server ?? undefined).catch(() => "failed");
      if (result === "failed") {
        if (current === jump.current && owner === useAuthStore.getState().user?.id) {
          useToastStore.getState().addToast("error", t("historyLoadFailed"));
        }
        return;
      }
      if (result === "skipped") return;
    }
  }

  const searchRemote = useCallback(async (term: string, limit: number, offset: number, signal: AbortSignal) => {
    // Check again after the debounce. Unknown encryption state never permits a remote query.
    if (!server || selectServerE2EE(server)(useServerStore.getState()) !== false) return null;
    const res = await searchMessages(server, term, channelId, limit, offset, signal);
    return res.success && res.data ? res.data : null;
  }, [channelId, server]);

  return (
    <MessageSearch key={scope} channelId={channelId} onClose={onClose} onSelect={selectResult} closeOnSelect={phone} authors={directory}
      encrypted={owner && known ? encrypted : undefined} initialQuery={scope === initialScope ? initialQuery : ""}
      onQueryChange={() => { jump.current++; }} searchLocal={searchCachedMessages} heldMessages={heldMessages} searchRemote={searchRemote}
      blockedIds={blocked} formatContent={(text) => mentionsToText(text, members ?? [], roles ?? [])} />
  );
}
