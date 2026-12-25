import { useTranslation } from "react-i18next";
import { INFO, TOLD_IDS, type InfoWords } from "./infoChats";

/** What Mqvi's conversations say, for screen readers and search engines: on the page they are drawn only once opened. */
export default function AboutText() {
  const { t } = useTranslation("welcome");
  return (
    <div className="welcome-unseen">
      {TOLD_IDS.map((chat) => (
        <section key={chat}>
          <h2>{t(`info.${chat}.title`)}</h2>
          {INFO[chat].map(({ id, command }) => {
            const { title, text, points } = t(`info.${chat}.${id}`, { returnObjects: true }) as unknown as InfoWords;
            return (
              <div key={id}>
                {title && <h3>{title}</h3>}
                <p>{text}</p>
                {command && <code>{command.line}</code>}
                {points && <ul>{points.map((point) => <li key={point.name}>{point.name} {point.text}</li>)}</ul>}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
