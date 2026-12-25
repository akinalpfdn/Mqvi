import { useTranslation } from "react-i18next";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { copyToClipboard } from "../../utils/constants";
import { CopyFeedback } from "../shared/CopyFeedback";
import Glyph from "./Glyph";

/** A command to run, with a button that copies it. */
export default function CommandLine({ shell, line }: { shell: string; line: string }) {
  const { t } = useTranslation("welcome");
  const { copied, beginCopy } = useCopyFeedback();
  const copy = async () => {
    const done = beginCopy();
    // Refused by the browser: the command can still be selected.
    await copyToClipboard(line).then(done, () => {});
  };
  return (
    <span className="welcome-command">
      <span className="welcome-command-head">
        {shell}
        <button type="button" aria-label={t("info.copy")} onClick={copy}><CopyFeedback copied={copied}><Glyph name="copy" size={16} /></CopyFeedback></button>
      </span>
      <code>{line}</code>
    </span>
  );
}
