import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import DeliveryMark from "../chat/DeliveryMark";
import Avatar from "../shared/Avatar";
import { LINES } from "./story";
import type { Story } from "./useStory";

type Props = {
  story: Story;
  /** The conversation between the two, or the chat of the voice room. */
  list: "lines" | "roomLines";
  isPhone?: boolean;
  /** Shown under the last line. */
  children?: ReactNode;
};

/** The app's message list, holding the story's lines. */
export default function Conversation({ story, list, isPhone, children }: Props) {
  const { t, i18n } = useTranslation("welcome");
  const lines = story.frame[list];
  const hasNew = lines.length > story.before[list].length;
  const isRoom = list === "roomLines";
  const scroller = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  const [clock] = useState(() => new Date());
  const time = new Intl.DateTimeFormat(i18n.language, { hour: "2-digit", minute: "2-digit" }).format(clock);

  // The new line pushes the older ones up by its own height.
  useLayoutEffect(() => {
    const [last, previous] = [...(stack.current?.children ?? [])].reverse() as HTMLElement[];
    if (!scroller.current || !stack.current || !last) return;
    scroller.current.scrollTop = scroller.current.scrollHeight;
    const above = previous ? previous.offsetTop + previous.offsetHeight : last.offsetTop;
    stack.current.style.setProperty("--row", `${last.offsetTop + last.offsetHeight - above}px`);
  }, [lines]);

  // Keep the last line in sight while the panel changes its size.
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const observer = new ResizeObserver(() => { node.scrollTop = node.scrollHeight; });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <div className="chat-msg-viewport welcome-chat-viewport">
        <div ref={scroller} className={`messages-scroll chat-bubbles ${isPhone ? "phone-bubbles" : "electron-bubbles"}`}>
          <div ref={stack} className="bubble-stack" data-fresh={hasNew ? "list" : undefined}>
            <div className="bubble-date"><time>{t("chat:today")}</time></div>
            {lines.map(({ id, delivered }, index) => {
              const mine = LINES[id] === "you";
              const isFirst = !index || LINES[lines[index - 1].id] !== LINES[id];
              const isJoined = index + 1 < lines.length && LINES[lines[index + 1].id] === LINES[id];
              return (
                <div key={id} data-side={mine ? "out" : "in"} data-joined={isJoined || undefined}>
                  <div className={isFirst ? "msg first-of-group" : "msg grouped"}>
                    <div className="msg-row">
                      {isRoom && !mine && <div className="msg-avatar"><Avatar name={t("friend")} size={34} /></div>}
                      <div className="msg-body" data-fresh={hasNew && index === lines.length - 1 ? "bubble" : undefined}>
                        {isRoom && !mine && isFirst && <div className="msg-meta"><span className="msg-name">{t("friend")}</span></div>}
                        <div className="msg-text">
                          {t(`lines.${id}`)}
                          <span className="bubble-stamp">
                            <time>{time}</time>
                            {mine && <DeliveryMark state={delivered ? "delivered" : "sent"} />}
                          </span>
                        </div>
                        {index === lines.length - 1 && children}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="welcome-typing">
        {!isRoom && story.frame.isFriendTyping && (
          <div className="typing-indicator">
            <div className="typing-dots"><i /><i /><i /></div>
            <span>{t("chat:typing", { user: t("friend") })}</span>
          </div>
        )}
      </div>
    </>
  );
}
