/** The public pages as a reader without JavaScript gets them: search engines, AI crawlers and link previews.
 *  Written at build time from the same translations the app shows, so the two cannot drift apart. */

import enPrivacy from "../i18n/locales/en/privacy.json";
import enTerms from "../i18n/locales/en/terms.json";
import enWelcome from "../i18n/locales/en/welcome.json";
import trPrivacy from "../i18n/locales/tr/privacy.json";
import trTerms from "../i18n/locales/tr/terms.json";
import trWelcome from "../i18n/locales/tr/welcome.json";
import { INFO, REPO_URL, TOLD_IDS, type InfoWords } from "../components/welcome/infoChats";
import { publicTitle } from "../utils/pageTitle";
import { APP_STORE_URL, PLAY_STORE_URL } from "../utils/storeLinks";

/** Written into every build: a self-hosted server shows the same page, and this is where it belongs. */
export const SITE = "https://mqvi.net";
const LANGUAGES = ["en", "tr"] as const;
type Lang = (typeof LANGUAGES)[number];
type Legal = Record<string, string>;

const WELCOME = { en: enWelcome, tr: trWelcome };
const LEGAL: Record<"privacy" | "terms", Record<Lang, Legal>> = {
  privacy: { en: enPrivacy, tr: trPrivacy },
  terms: { en: enTerms, tr: trTerms },
};
const HOME: Record<Lang, string> = { en: `${SITE}/`, tr: `${SITE}/tr` };
const LOCALE: Record<Lang, string> = { en: "en_US", tr: "tr_TR" };

type Page = { title: string; description: string; url: string; head: string; body: string };

/** Every file the build adds, by its path. `shell` is the built index.html. */
export function publicFiles(shell: string): Record<string, string> {
  const files: Record<string, string> = { "llms.txt": llmsText() };
  for (const lang of LANGUAGES) {
    files[`pages/home.${lang}.html`] = fill(shell, lang, homePage(lang));
    files[`pages/privacy.${lang}.html`] = fill(shell, lang, legalPage("privacy", lang));
    files[`pages/terms.${lang}.html`] = fill(shell, lang, legalPage("terms", lang));
  }
  return files;
}

function homePage(lang: Lang): Page {
  const { title, seo } = WELCOME[lang];
  const alternates = [...LANGUAGES.map((other) => [other, HOME[other]]), ["x-default", HOME.en]];
  const app = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", name: "Mqvi", alternateName: "mqvi", url: `${SITE}/` },
      {
        "@type": "SoftwareApplication",
        name: "Mqvi",
        description: seo.description,
        url: HOME[lang],
        image: `${SITE}/preview-${lang}.jpg`,
        applicationCategory: "CommunicationApplication",
        operatingSystem: "Windows, macOS, Linux, iOS, Android, Web",
        license: `${REPO_URL}/blob/main/LICENSE`,
        sameAs: [REPO_URL, APP_STORE_URL, PLAY_STORE_URL],
      },
    ],
  };
  return {
    title: seo.title,
    description: seo.description,
    url: HOME[lang],
    head: [
      ...alternates.map(([code, url]) => `<link rel="alternate" hreflang="${code}" href="${url}" />`),
      // "<" would end the script early.
      `<script type="application/ld+json">${JSON.stringify(app).replaceAll("<", "\\u003c")}</script>`,
    ].join("\n    "),
    body: [
      `<h1>${escape(title)}</h1>`,
      `<p>${escape(seo.description)}</p>`,
      ...messages(lang).map(({ chat, words, command, link }) => [
        chat && `<h2>${escape(chat)}</h2>`,
        words.title && `<h3>${escape(words.title)}</h3>`,
        `<p>${escape(words.text)}${link ? ` <a href="${link.url}">${escape(link.label)}</a>` : ""}</p>`,
        command && `<pre>${escape(command)}</pre>`,
        words.points && `<ul>${words.points.map(({ name, text }) => `<li>${escape(name)} ${escape(text)}</li>`).join("")}</ul>`,
      ].filter(Boolean).join("\n")),
      `<p>${links(lang).map(([label, url]) => `<a href="${url}">${escape(label)}</a>`).join(" ")}</p>`,
    ].join("\n"),
  };
}

function legalPage(name: keyof typeof LEGAL, lang: Lang): Page {
  const entries = Object.entries(LEGAL[name][lang]);
  // After the footer come the texts of another page.
  const own = entries.slice(0, entries.findIndex(([key]) => key === "footerCopy"));
  const [, intro] = own.find(([key]) => key.endsWith("Desc"))!;
  return {
    title: publicTitle(LEGAL[name][lang].title),
    description: intro,
    url: `${SITE}/${name}`,
    head: "",
    body: own.map(([key, text]) => {
      const tag = key === "title" ? "h1" : key.endsWith("Title") ? "h2" : "p";
      return `<${tag}>${escape(text)}</${tag}>`;
    }).join("\n"),
  };
}

/** The page's own head and words in the built shell. React replaces the words with the page when it starts. */
function fill(shell: string, lang: Lang, { title, description, url, head, body }: Page): string {
  const image = `${SITE}/preview-${lang}.jpg`;
  const tags = `<title>${escape(title)}</title>
    <meta name="description" content="${escape(description)}" />
    <link rel="canonical" href="${url}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Mqvi" />
    <meta property="og:locale" content="${LOCALE[lang]}" />
    <meta property="og:title" content="${escape(title)}" />
    <meta property="og:description" content="${escape(description)}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:image" content="${image}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${escape(WELCOME[lang].seo.imageAlt)}" />
    <meta name="twitter:card" content="summary_large_image" />
    ${head}`;
  const words = `<div style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">\n${body}\n</div>`;
  return put(put(put(shell, '<html lang="en">', `<html lang="${lang}">`), "<title>mqvi</title>", tags), '<div id="root">', `<div id="root">\n${words}`);
}

/** A changed index.html must stop the build, not lose the page's description. */
function put(html: string, mark: string, text: string): string {
  if (html.split(mark).length !== 2) throw new Error(`index.html must have exactly one ${mark}`);
  return html.replace(mark, () => text);
}

/** The guide for AI assistants (llmstxt.org), in English. */
function llmsText(): string {
  return [
    "# Mqvi",
    `> ${enWelcome.seo.description}`,
    ...messages("en").map(({ chat, words, command, link }) => [
      chat && `## ${chat}\n`,
      words.title && `### ${words.title}\n`,
      words.text + (link ? ` [${link.label}](${link.url})` : ""),
      command && `\n    ${command}`,
      words.points && `\n${words.points.map(({ name, text }) => `- ${name} ${text}`).join("\n")}`,
    ].filter(Boolean).join("\n")),
    `## Links\n\n${[...links("en"), ["Türkçe", HOME.tr]].map(([label, url]) => `- [${label}](${url})`).join("\n")}`,
  ].join("\n\n") + "\n";
}

function messages(lang: Lang) {
  const { info } = WELCOME[lang];
  return TOLD_IDS.flatMap((id) => INFO[id].map((message, index) => ({
    chat: index === 0 ? info[id].title : "",
    words: (info[id] as unknown as Record<string, InfoWords>)[message.id],
    command: message.command?.line,
    link: message.link,
  })));
}

function links(lang: Lang): string[][] {
  return [
    ["Mqvi", HOME[lang]],
    [WELCOME[lang].register, `${SITE}/register`],
    ["App Store", APP_STORE_URL],
    ["Google Play", PLAY_STORE_URL],
    ["GitHub", REPO_URL],
    [LEGAL.privacy[lang].title, `${SITE}/privacy`],
    [LEGAL.terms[lang].title, `${SITE}/terms`],
  ];
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escape = (text: string) => text.replace(/[&<>"]/g, (sign) => ENTITIES[sign]);
