import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import Glyph from "../Glyph";

/** The permanent invitation to Mqvi Public. */
const INVITE = "/invite/85ba1d77986b2185";

/** The invitation the story ends with. Its button is a real one once the visitor can reach it. */
export default function InviteCard({ isOpen }: { isOpen: boolean }) {
  const { t } = useTranslation("welcome");
  return (
    <span className="invite-card" inert={!isOpen}>
      <span className="invite-card-icon"><img className="invite-card-img" src="/mqvi-icon-128.png" alt="" /></span>
      <span className="invite-card-info">
        <span className="invite-card-name">Mqvi Public</span>
        <span className="invite-card-meta">mqvi.net</span>
      </span>
      <span className="invite-card-actions">
        <span className="invite-card-copy"><Glyph name="copy" size={16} /></span>
        <Link className="invite-card-btn" to={INVITE}>{t("discovery:join")}</Link>
      </span>
    </span>
  );
}
