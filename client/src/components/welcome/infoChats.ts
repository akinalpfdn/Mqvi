/** The conversations beside the friend's: what a visitor wants to know, told by Mqvi itself. */

export const REPO_URL = "https://github.com/akinalpfdn/Mqvi";
const SCRIPTS = "https://raw.githubusercontent.com/akinalpfdn/Mqvi/main/deploy";

export const INFO_IDS = ["why", "features", "selfHost", "releases"] as const;
export type InfoId = (typeof INFO_IDS)[number];

/** The pictures in the messages, drawn with the app's own parts. */
export type ArtId = "share" | "numbers" | "room" | "voiceMessage" | "permissions" | "themes";

/** The text of a message, as the translations hold it. */
export type InfoWords = { title?: string; text: string; points?: { name: string; text: string }[] };

/** `id` names the text of the message: a title, a paragraph, and points under it. The rest stands with that text. */
export type InfoMessage = {
  id: string;
  art?: ArtId;
  command?: { shell: string; line: string };
  link?: { label: string; url: string };
  /** A button: another of these conversations, an account, or the app for this device. */
  action?: InfoId | "register" | "download";
};

/** The conversations with a text of their own: the release notes come from the releases. */
export const TOLD_IDS = ["why", "features", "selfHost"] as const;
export const INFO: Record<(typeof TOLD_IDS)[number], InfoMessage[]> = {
  why: [
    { id: "what" },
    { id: "small" },
    { id: "space" },
    { id: "start" },
    { id: "open", art: "numbers", link: { label: "GitHub", url: REPO_URL } },
    { id: "privacy" },
    { id: "yours", action: "selfHost" },
    { id: "join", action: "register" },
  ],
  features: [
    { id: "devices" },
    { id: "screen", art: "share" },
    { id: "calls" },
    { id: "rooms", art: "room" },
    { id: "chat", art: "voiceMessage" },
    { id: "split" },
    { id: "servers", art: "permissions" },
    { id: "looks", art: "themes" },
    { id: "get", action: "download" },
  ],
  selfHost: [
    { id: "ways" },
    { id: "full", command: { shell: "Linux", line: `curl -fsSL ${SCRIPTS}/install.sh | sudo bash` } },
    { id: "fullNeeds" },
    { id: "voiceOnly", command: { shell: "Linux", line: `curl -fsSL ${SCRIPTS}/livekit-setup.sh | sudo bash` } },
    { id: "voiceOnlyWindows", command: { shell: "Windows PowerShell", line: `irm ${SCRIPTS}/livekit-setup.ps1 | iex` } },
    { id: "connect" },
    { id: "guide", link: { label: "SELF-HOSTING.md", url: `${REPO_URL}/blob/main/SELF-HOSTING.md` } },
  ],
};
