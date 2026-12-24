import { useTranslation } from "react-i18next";
import { MicrophoneIcon } from "../chat/VoiceRecordButton";
import type { Story } from "./useStory";
import { useTyped } from "./useTyped";

type Props = { story: Story; isPhone?: boolean };

/** The app's message box, written into by the story. */
export default function Composer({ story, isPhone }: Props) {
  const { t } = useTranslation("welcome");
  const { draft } = story.frame;
  const text = useTyped(draft && t(`lines.${draft}`), story.head);

  return (
    <div className={isPhone ? "input-area phone-composer" : "input-area"}>
      <div className="input-box">
        {!isPhone && <div className="input-resize-handle" />}
        <button type="button" className="input-action-btn composer-attach">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 8v8M8 12h8" />
          </svg>
        </button>
        <textarea readOnly rows={1} value={text} placeholder={t("chat:messagePlaceholder")} />
        <button type="button" className="input-action-btn composer-expression">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" />
          </svg>
        </button>
        {!isPhone && <button type="button" className="input-action-btn input-gif-btn">GIF</button>}
        {isPhone ? (
          <div className="composer-primary">
            <span className="composer-swap" data-alternate={!!text}>
              <MicrophoneIcon />
              <span className="composer-send">
                <svg className="composer-icon" viewBox="0 0 24 24"><path d="M12 20V4m-7 7 7-7 7 7" /></svg>
              </span>
            </span>
          </div>
        ) : (
          <button type="button" className="input-action-btn"><MicrophoneIcon /></button>
        )}
      </div>
    </div>
  );
}
