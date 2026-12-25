/**
 * i18n configuration — i18next + react-i18next setup.
 *
 * Namespaces: common, auth, channels, chat, settings, voice, landing, privacy, servers, dm, e2ee, guide, welcome.
 * Supported languages: EN (fallback), TR.
 */

import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";

// ─── EN Translation Files ───
import enCommon from "./locales/en/common.json";
import enAuth from "./locales/en/auth.json";
import enChannels from "./locales/en/channels.json";
import enChat from "./locales/en/chat.json";
import enSettings from "./locales/en/settings.json";
import enVoice from "./locales/en/voice.json";
import enLanding from "./locales/en/landing.json";
import enServers from "./locales/en/servers.json";
import enDM from "./locales/en/dm.json";
import enE2EE from "./locales/en/e2ee.json";
import enSoundboard from "./locales/en/soundboard.json";
import enPrivacy from "./locales/en/privacy.json";
import enTerms from "./locales/en/terms.json";
import enViewer from "./locales/en/viewer.json";
import enHelp from "./locales/en/help.json";
import enDiscovery from "./locales/en/discovery.json";
import enGuide from "./locales/en/guide.json";
import enWelcome from "./locales/en/welcome.json";

// ─── TR Translation Files ───
import trCommon from "./locales/tr/common.json";
import trAuth from "./locales/tr/auth.json";
import trChannels from "./locales/tr/channels.json";
import trChat from "./locales/tr/chat.json";
import trSettings from "./locales/tr/settings.json";
import trVoice from "./locales/tr/voice.json";
import trLanding from "./locales/tr/landing.json";
import trServers from "./locales/tr/servers.json";
import trDM from "./locales/tr/dm.json";
import trE2EE from "./locales/tr/e2ee.json";
import trSoundboard from "./locales/tr/soundboard.json";
import trPrivacy from "./locales/tr/privacy.json";
import trTerms from "./locales/tr/terms.json";
import trViewer from "./locales/tr/viewer.json";
import trHelp from "./locales/tr/help.json";
import trDiscovery from "./locales/tr/discovery.json";
import trGuide from "./locales/tr/guide.json";
import trWelcome from "./locales/tr/welcome.json";

export const SUPPORTED_LANGUAGES = {
  en: "English",
  tr: "Türkçe",
} as const;

export type Language = keyof typeof SUPPORTED_LANGUAGES;

export const DEFAULT_LANGUAGE: Language = "en";

/**
 * Narrows a raw locale to one we actually ship: "tr-TR" → "tr", "de" or "" → the default.
 * The backend rejects any other value, so a raw locale must never reach it — a German
 * browser would otherwise make every profile save fail on a language nobody chose.
 */
export function resolveLanguage(raw?: string | null): Language {
  const base = (raw ?? "").split("-")[0];
  return base in SUPPORTED_LANGUAGES ? (base as Language) : DEFAULT_LANGUAGE;
}

/** The public page's own address in Turkish. The router takes it with a slash at the end too. */
export const isTurkishAddress = (pathname: string) => /^\/tr\/?$/i.test(pathname);

const languageDetector = new LanguageDetector();
languageDetector.addDetector({ name: "address", lookup: () => (isTurkishAddress(window.location.pathname) ? "tr" : undefined) });

// The server sends the page in the browser's language. Uppercase letters and screen readers go by this one,
// so names people wrote carry lang="" where CSS capitalises them, and English texts lang="en".
i18n.on("languageChanged", (language) => {
  document.documentElement.lang = resolveLanguage(language);
});

i18n
  .use(languageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: {
        common: enCommon,
        auth: enAuth,
        channels: enChannels,
        chat: enChat,
        settings: enSettings,
        voice: enVoice,
        landing: enLanding,
        servers: enServers,
        dm: enDM,
        e2ee: enE2EE,
        soundboard: enSoundboard,
        privacy: enPrivacy,
        terms: enTerms,
        viewer: enViewer,
        help: enHelp,
        discovery: enDiscovery,
        guide: enGuide,
        welcome: enWelcome,
      },
      tr: {
        common: trCommon,
        auth: trAuth,
        channels: trChannels,
        chat: trChat,
        settings: trSettings,
        voice: trVoice,
        landing: trLanding,
        servers: trServers,
        dm: trDM,
        e2ee: trE2EE,
        soundboard: trSoundboard,
        privacy: trPrivacy,
        terms: trTerms,
        viewer: trViewer,
        help: trHelp,
        discovery: trDiscovery,
        guide: trGuide,
        welcome: trWelcome,
      },
    },

    fallbackLng: DEFAULT_LANGUAGE,
    supportedLngs: Object.keys(SUPPORTED_LANGUAGES),

    defaultNS: "common",
    ns: ["common", "auth", "channels", "chat", "settings", "voice", "landing", "privacy", "terms", "servers", "dm", "e2ee", "soundboard", "viewer", "help", "discovery", "guide", "welcome"],

    interpolation: {
      // React already handles XSS protection
      escapeValue: false,
    },

    detection: {
      // A shared Turkish link opens in Turkish, whatever was chosen before.
      order: ["address", "localStorage", "navigator"],
      lookupLocalStorage: "language",
      // Only a choice is kept (changeLanguage below), never a guess.
      caches: [],
    },
  });

/** Changes language and persists to localStorage. */
export function changeLanguage(lng: Language): void {
  i18n.changeLanguage(lng);
  localStorage.setItem("language", lng);
}

export default i18n;
