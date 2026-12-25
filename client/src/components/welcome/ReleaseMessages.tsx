import { useTranslation } from "react-i18next";
import { releaseNotes } from "../../data/releaseNotes";
import InfoBubble from "./InfoBubble";
import { REPO_URL } from "./infoChats";

/** The latest releases, oldest first like any chat. The rest are on GitHub. */
const SHOWN = releaseNotes.slice(0, 10).reverse();

export default function ReleaseMessages() {
  const { t, i18n } = useTranslation("welcome");
  const day = new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long", year: "numeric" });
  return (
    <>
      <InfoBubble isFirst isLast>
        {t("info.releases.older")} <a className="msg-link" href={`${REPO_URL}/releases`} target="_blank" rel="noopener noreferrer">GitHub</a>
      </InfoBubble>
      {SHOWN.map(({ version, date, sections }, index) => (
        <div key={version} className="welcome-release" data-first-unread={index === SHOWN.length - 1 || undefined}>
          {date && <div className="bubble-date"><time>{day.format(new Date(`${date}T00:00:00`))}</time></div>}
          <InfoBubble isFirst isLast>
            <strong className="rn-version">{version}</strong>
            {sections.map(({ heading, items }, at) => (
              <span className="rn-section" lang="en" key={at}>
                {heading && <span className="rn-section-heading">{heading}</span>}
                {items.map(({ scope, text }, item) => (
                  <span className="rn-item" key={item}>{scope && <span className="rn-scope">{scope}</span>}<Text>{text}</Text></span>
                ))}
              </span>
            ))}
          </InfoBubble>
        </div>
      ))}
    </>
  );
}

/** The notes mark file names and commands with backticks. */
function Text({ children }: { children: string }) {
  return children.split("`").map((part, index) => (index % 2 ? <code key={index}>{part}</code> : part));
}
