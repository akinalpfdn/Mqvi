import { useTranslation } from "react-i18next";
import { continueCallHere, useCallElsewhere, useCallMove } from "../../stores/callMove";
import "../group/group.css";

/** Above a DM whose call runs on another of the user's devices, like a group's call strip. */
export default function DMCallStrip({ otherUserId }: { otherUserId?: string }) {
  const { t } = useTranslation("dm");
  const call = useCallElsewhere(otherUserId);
  const pending = useCallMove((s) => s.pending);
  if (!call) return null;
  return (
    <div className="group-call-strip">
      <span>{t("callOnOtherDevice")}</span>
      <button className="group-primary" type="button" disabled={pending} onClick={() => void continueCallHere(call)}>
        {t("continueCallHere")}
      </button>
    </div>
  );
}
