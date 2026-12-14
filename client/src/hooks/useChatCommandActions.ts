import { createContext, useContext } from "react";
import type { UserStatus } from "../types";

type ChatCommandActions = {
  sendPresenceUpdate: (status: UserStatus) => void;
  toggleMute: () => void;
  toggleDeafen: () => void;
};

const ChatCommandActionsContext = createContext<ChatCommandActions | null>(null);

export const ChatCommandActionsProvider = ChatCommandActionsContext.Provider;

export function useChatCommandActions(): ChatCommandActions {
  const value = useContext(ChatCommandActionsContext);
  if (!value) {
    throw new Error("useChatCommandActions must be used within ChatCommandActionsProvider");
  }
  return value;
}
