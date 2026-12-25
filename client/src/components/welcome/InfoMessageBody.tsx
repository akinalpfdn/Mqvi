import { useTranslation } from "react-i18next";
import InfoArt from "./art/InfoArt";
import CommandLine from "./CommandLine";
import InfoAction from "./InfoAction";
import type { InfoId, InfoMessage } from "./infoChats";

type Words = { title?: string; text: string; points?: { name: string; text: string }[] };

/** What one message says: a title, the drawing, the words, the points, and what can be done about it. */
export default function InfoMessageBody({ chat, message }: { chat: InfoId; message: InfoMessage }) {
  const { t } = useTranslation("welcome");
  const { title, text, points } = t(`info.${chat}.${message.id}`, { returnObjects: true }) as unknown as Words;
  const { art, command, link, action } = message;
  // The words ask the visitor to try the themes, so those come after them.
  const isAfter = art === "themes";
  return (
    <>
      {title && <h3 className="welcome-info-title">{title}</h3>}
      {art && !isAfter && <InfoArt id={art} />}
      <p>
        {text}
        {link && <> <a className="msg-link" href={link.url} target="_blank" rel="noopener noreferrer">{link.label}</a></>}
      </p>
      {isAfter && <InfoArt id={art} />}
      {command && <CommandLine {...command} />}
      {points && (
        <ul className="welcome-info-points">
          {points.map((point) => <li key={point.name}><strong>{point.name}</strong> {point.text}</li>)}
        </ul>
      )}
      {action && <InfoAction action={action} />}
    </>
  );
}
