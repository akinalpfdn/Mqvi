/** Only available actions are passed to the desktop and touch surfaces. */
export type MessageMenu = {
  isPinned: boolean;
  onReply?: () => void;
  onReaction?: (emoji: string) => void;
  onCopy?: () => void;
  onPinToggle?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  onReport?: () => void;
};
