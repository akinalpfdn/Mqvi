import { useTranslation } from "react-i18next";
import { useChatContext } from "../../hooks/useChatContext";
import { useChatCommandActions } from "../../hooks/useChatCommandActions";
import { useToastStore } from "../../stores/toastStore";
import { useDMStore } from "../../stores/dmStore";
import { useUIStore } from "../../stores/uiStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import { useBlockStore } from "../../stores/blockStore";
import { useAuthStore } from "../../stores/authStore";
import { useVoiceStore } from "../../stores/voiceStore";
import { channelNameIn, useChannelStore } from "../../stores/channelStore";
import type { MemberWithRoles } from "../../types";
import type { ChatCommandResult } from "../../utils/chatCommands";

export function useComposerCommands(openSearch: (query: string) => void) {
  const { t } = useTranslation("chat");
  const { sendPresenceUpdate, toggleMute, toggleDeafen } = useChatCommandActions();
  const { members, participants = members, sendMessage, replyingTo } = useChatContext();
  const addToast = useToastStore((s) => s.addToast);

  function findMemberByTarget(target: string): MemberWithRoles | null {
    const normalized = target.replace(/^@/, "").toLowerCase();
    return participants.find((member) => {
      if (member.deleted_at) return false;
      const username = member.username.toLowerCase();
      const displayName = member.display_name?.toLowerCase();
      return username === normalized || displayName === normalized;
    }) ?? null;
  }

  return async function executeCommandAction(commandResult: ChatCommandResult): Promise<boolean> {
    if (!commandResult.ok) {
      addToast("error", t(commandResult.errorKey));
      return false;
    }

    if ("content" in commandResult) {
      return false;
    }

    if (commandResult.action === "status") {
      sendPresenceUpdate(commandResult.status);
      useAuthStore.getState().updateUser({ status: commandResult.status });
      addToast("success", t("statusUpdated", { status: commandResult.status }));
      return true;
    }

    if (commandResult.action === "mute") {
      toggleMute();
      addToast("success", t("muteToggled"));
      return true;
    }

    if (commandResult.action === "deafen") {
      toggleDeafen();
      addToast("success", t("deafenToggled"));
      return true;
    }

    if (commandResult.action === "search") {
      openSearch(commandResult.query);
      return true;
    }

    if (commandResult.action === "help") {
      addToast("info", t("commandHelpText"), 8000);
      return true;
    }

    if (!("target" in commandResult)) {
      return false;
    }

    const member = findMemberByTarget(commandResult.target);
    if (!member) {
      addToast("error", t("commandUserNotFound", { user: commandResult.target }));
      return false;
    }

    const currentUserId = useAuthStore.getState().user?.id;
    if (member.id === currentUserId) {
      addToast("error", t("commandSelfTarget"));
      return false;
    }

    if (commandResult.action === "dm") {
      const dmChannelId = await useDMStore.getState().createOrGetChannel(member.id);
      if (useAuthStore.getState().user?.id !== currentUserId) return false;
      const peer = useDMStore.getState().channels.find((ch) => ch.id === dmChannelId)?.other_user;
      if (!currentUserId || !dmChannelId || peer?.id !== member.id || peer.deleted_at || useBlockStore.getState().isBlocked(member.id)) {
        addToast("error", t("dmOpenError"));
        return false;
      }

      const label = member.display_name ?? member.username;
      useDMStore.getState().selectDM(dmChannelId);
      useUIStore.getState().openTab(dmChannelId, "dm", label);
      useDMStore.getState().fetchMessages(dmChannelId);
      return true;
    }

    if (commandResult.action === "invite") {
      const { currentVoiceChannelId, currentVoiceServerId } = useVoiceStore.getState();
      if (!currentVoiceChannelId) {
        addToast("error", t("inviteNoVoiceChannel"));
        return false;
      }

      const channels = useChannelStore.getState();
      const tree = (currentVoiceServerId && channels.categoriesByServer[currentVoiceServerId]) || channels.categories;
      const voiceChannel = channelNameIn(tree, currentVoiceChannelId);
      if (!voiceChannel) {
        addToast("error", t("inviteNoVoiceChannel"));
        return false;
      }

      const inviteMessage = t("voiceInviteMessage", {
        user: member.username,
        channel: voiceChannel,
      });
      const success = await sendMessage(inviteMessage, [], replyingTo?.id);
      if (!success) {
        addToast("error", t("voiceInviteError"));
        return false;
      }

      return true;
    }

    const sent = useP2PCallStore.getState().initiateCall(member.id, "voice");
    if (!sent) addToast("error", t("common:callFailed"));
    return sent;
  };
}
