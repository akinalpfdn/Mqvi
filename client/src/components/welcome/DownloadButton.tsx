import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { detectOS } from "../../utils/detectOS";
import SmartScreenGuide from "../landing/SmartScreenGuide";
import Glyph from "./Glyph";

type Props = { className: string; isIcon?: boolean };

/** The download for this device. Windows warns about it first, so it opens the guide. */
export default function DownloadButton({ className, isIcon }: Props) {
  const { t } = useTranslation("landing");
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const { os, url, i18nKey } = detectOS();
  const label = <><Glyph name="download" size={18} />{isIcon ? <span className="welcome-unseen">{t(i18nKey)}</span> : t(i18nKey)}</>;

  if (os !== "windows") {
    return <a className={className} href={url} target="_blank" rel="noopener noreferrer">{label}</a>;
  }
  return (
    <>
      <button type="button" className={className} onClick={() => setIsGuideOpen(true)}>{label}</button>
      {isGuideOpen && createPortal(<SmartScreenGuide onClose={() => setIsGuideOpen(false)} downloadUrl={url} />, document.body)}
    </>
  );
}
