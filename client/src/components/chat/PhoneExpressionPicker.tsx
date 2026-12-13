import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useSwipePager } from "../../hooks/useSwipePager";
import EmojiPicker from "../shared/EmojiPicker";
import GifPicker from "../shared/GifPicker";

const tabs = ["emoji", "gif"] as const;
type Tab = typeof tabs[number];

type Props = {
  tab: Tab;
  searching: boolean;
  onTab: (tab: Tab) => void;
  onSearch: () => void;
  onEmoji: (emoji: string) => void;
  onGif: (url: string) => void;
  onClose: () => void;
};

export default function PhoneExpressionPicker({ tab, searching, onTab, onSearch, onEmoji, onGif, onClose }: Props) {
  const { t } = useTranslation("chat");
  const id = useId();
  const index = tabs.indexOf(tab);
  const { track, neighbor, select, handlers } = useSwipePager(index, tabs.length, !searching, (i) => onTab(tabs[i]));

  return (
    <div className="phone-expressions" data-searching={searching || undefined}>
      <button
        type="button"
        className="expression-search"
        aria-label={searching ? t("common:back") : t(tab === "gif" ? "gifSearch" : "emojiSearch")}
        onClick={onSearch}
      >
        <svg className="composer-icon" viewBox="0 0 24 24" aria-hidden="true">
          {searching ? <path d="m11 5-7 7 7 7M4 12h16" /> : <>
            <circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" />
          </>}
        </svg>
      </button>
      {!searching && (
        <div className="expression-tabs" role="tablist" aria-label={t("expressionTabs")} data-tab={tab}>
          {tabs.map((name, i) => (
            <button
              type="button"
              key={name}
              id={id + name}
              role="tab"
              aria-label={t(name)}
              aria-controls={id + name + "-panel"}
              aria-selected={tab === name}
              tabIndex={tab === name ? 0 : -1}
              onClick={() => select(i)}
              onKeyDown={(e) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
                e.preventDefault();
                const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1
                  : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                select(next);
                document.getElementById(id + tabs[next])?.focus({ preventScroll: true });
              }}
            >
              {name === "emoji" ? (
                <svg className="composer-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.1M15 9h.1" />
                </svg>
              ) : t(name)}
            </button>
          ))}
        </div>
      )}
      <div className="expression-pages">
        <div className="expression-track" ref={track} {...handlers}>
          {tabs.map((name, i) => (
            <div key={name} className="expression-page" id={id + name + "-panel"}
              role="tabpanel" aria-label={t(name)} inert={tab !== name} data-side={i - index}>
              {(i === index || i === neighbor) && (name === "emoji"
                ? <EmojiPicker docked searching={searching} onSelect={onEmoji} onClose={onClose} />
                : <GifPicker docked searching={searching} onSelect={onGif} onClose={onClose} />)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
