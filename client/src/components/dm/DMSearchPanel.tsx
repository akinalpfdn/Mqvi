import { useCallback, useState } from "react";
import { useAuthStore } from "../../stores/authStore";
import { useDMStore } from "../../stores/dmStore";
import { searchCachedDMMessages } from "../../crypto/keyStorage";
import { mentionsToText } from "../../utils/mentions";
import MessageSearch from "../chat/MessageSearch";

function heldMessages(id: string) {
  return useDMStore.getState().messagesByChannel[id];
}

type DMSearchPanelProps = {
  channelId: string;
  initialQuery?: string;
  onClose: () => void;
};

function DMSearchPanel(props: DMSearchPanelProps) {
  const owner = useAuthStore((s) => s.user?.id);
  const encrypted = useDMStore((s) => s.channels.find((c) => c.id === props.channelId)?.e2ee_enabled);
  const peer = useDMStore((s) => s.channels.find((c) => c.id === props.channelId)?.other_user);
  // A new account, conversation or encryption policy must not inherit the query.
  const scope = JSON.stringify([owner, props.channelId, encrypted]);
  const [initialScope] = useState(scope);
  const search = useDMStore((s) => s.searchMessages);
  const select = useDMStore((s) => s.setScrollToMessageId);
  const searchRemote = useCallback(async (term: string, limit: number, offset: number) => {
    if (useDMStore.getState().channels.find((c) => c.id === props.channelId)?.e2ee_enabled !== false) return null;
    return search(props.channelId, term, limit, offset);
  }, [props.channelId, search]);

  return <MessageSearch key={scope} {...props} initialQuery={scope === initialScope ? props.initialQuery : ""}
    encrypted={owner ? encrypted : undefined} searchRemote={searchRemote} searchLocal={searchCachedDMMessages}
    heldMessages={heldMessages} onSelect={select}
    formatContent={(text) => mentionsToText(text, peer ? [peer] : [], [])} />;
}

export default DMSearchPanel;
