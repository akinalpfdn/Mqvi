import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useGroupDMStore } from "../../stores/groupDMStore";
import GroupDialog from "./GroupDialog";
import GroupPicker from "./GroupPicker";
import GroupIcon from "./GroupIcon";

export default function NewGroupButton({ phone, closePicker }: { phone?: boolean; closePicker?: () => void }) {
  const { t } = useTranslation("dm");
  const [open, setOpen] = useState(false);
  const supported = useGroupDMStore((s) => s.supported);
  if (!supported) return null;
  return <>
    <button type="button" className={phone ? "inbox-requests" : "ch-tree-item group-new"} onClick={() => setOpen(true)}>
      <GroupIcon add />{t("groupNew")}
    </button>
    {open && <GroupDialog title={t("groupNew")} close={() => setOpen(false)}>
      <GroupPicker close={() => { setOpen(false); closePicker?.(); }} />
    </GroupDialog>}
  </>;
}
