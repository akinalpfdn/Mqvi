/** Only available actions are passed to the desktop and touch surfaces. */
export type MessageMenu = {
  isPinned: boolean;
  onReply?: () => void;
  onReaction?: (emoji: string) => void;
  onCopy?: () => void;
  onSaveSticker?: () => void;
  onPinToggle?: () => void;
  onEdit?: () => void;
  /** Only invoke from the confirmation step. Context menus use a separate dialog. */
  onDelete?: () => void;
  onReport?: () => void;
};
