import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChats } from "./chatsContext";
import { INFO, type InfoId } from "./infoChats";
import InfoBubble from "./InfoBubble";
import InfoMessageBody from "./InfoMessageBody";
import ReleaseMessages from "./ReleaseMessages";

/** One of Mqvi's own conversations. Everything in it is there at once, and only it scrolls. */
export default function InfoChat({ id, isPhone }: { id: InfoId; isPhone?: boolean }) {
  const { t, i18n } = useTranslation("welcome");
  const chats = useChats();
  const scroller = useRef<HTMLDivElement>(null);
  const [clock] = useState(() => new Date());
  const time = new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit" }).format(clock);

  // It opens like any chat with unread messages: at the first of them.
  useLayoutEffect(() => {
    const node = scroller.current;
    const first = node?.querySelector<HTMLElement>("[data-first-unread]");
    if (!node) return;
    node.scrollTop += first ? first.getBoundingClientRect().top - node.getBoundingClientRect().top - 8 : 0;
    node.focus({ preventScroll: true });
  }, [id]);

  return (
    <div className="chat-area" data-real>
      <div className="chat-msg-viewport welcome-chat-viewport">
        <div ref={scroller} tabIndex={0} role="log" aria-label={t(`info.${id}.title`)}
          className={`messages-scroll chat-bubbles welcome-info-scroll ${isPhone ? "phone-bubbles" : "electron-bubbles"}`}>
          <div className="bubble-stack">
            {id === "releases" ? <ReleaseMessages /> : (
              <>
                <div className="bubble-date" data-first-unread><time>{t("chat:today")}</time></div>
                {INFO[id].map((message, index) => (
                  <InfoBubble key={message.id} isFirst={!index} isLast={index === INFO[id].length - 1}>
                    <InfoMessageBody chat={id} message={message} />
                    <span className="bubble-stamp"><time>{time}</time></span>
                  </InfoBubble>
                ))}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="welcome-info-end">
        <button type="button" className="welcome-button welcome-button-quiet welcome-button-small" onClick={() => chats?.go("story")}>{t("demo.stay")}</button>
      </div>
    </div>
  );
}
