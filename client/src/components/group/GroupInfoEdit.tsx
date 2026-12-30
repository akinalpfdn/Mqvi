import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { GroupDM, JoinedGroup } from "../../api/groupDM";
import { useFileRejectionNotice } from "../../hooks/useFileRejectionNotice";
import { usePictures } from "../../hooks/usePictures";
import { changeGroup } from "../../stores/groupActions";
import { useToastStore } from "../../stores/toastStore";
import { AVATAR_OUTPUT_SIZE, MAX_AVATAR_UPLOAD_SIZE } from "../../utils/constants";
import { extensionForType } from "../../utils/imageEncoding";
import ImageCropModal from "../shared/ImageCropModal";
import GroupDialog from "./GroupDialog";
import GroupPhoto from "./GroupPhoto";

type Props = { entry: JoinedGroup; group: GroupDM; back: () => void; close: () => void };

export default function GroupInfoEdit({ entry, group, back, close }: Props) {
  const { t } = useTranslation("dm");
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description);
  const [busy, setBusy] = useState(false);
  const [photo, setPhoto] = useState<File | null>();
  const [preview, setPreview] = useState<string>();
  const [crop, setCrop] = useState<string>();
  const [decoding, setDecoding] = useState(false);
  const isMounted = useRef(true);
  const reject = useFileRejectionNotice();
  const url = photo === null ? null : preview ?? group.avatar_url;
  const label = t(url ? "groupPhotoChange" : "groupPhotoAdd");

  const { open, sources } = usePictures({
    label, accept: "image/jpeg,image/png,image/webp,image/gif", maxBytes: MAX_AVATAR_UPLOAD_SIZE, onFiles: ([file]) => void pick(file),
  });

  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  useEffect(() => () => { if (crop) URL.revokeObjectURL(crop); }, [crop]);

  async function pick(file: File) {
    if (file.size > MAX_AVATAR_UPLOAD_SIZE) {
      reject([file], { reason: "size", maxBytes: MAX_AVATAR_UPLOAD_SIZE });
      return;
    }
    setDecoding(true);
    const image = new Image();
    const src = URL.createObjectURL(file);
    image.src = src;
    try {
      await image.decode();
      if (isMounted.current) setCrop(src);
      else URL.revokeObjectURL(src);
    } catch {
      URL.revokeObjectURL(src);
      if (isMounted.current) useToastStore.getState().addToast("error", t("groupPhotoInvalid"));
    } finally { setDecoding(false); }
  }

  async function save() {
    if (busy || decoding || crop || !name.trim()) return;
    setBusy(true);
    try {
      if (await changeGroup({ kind: "info", entry, name, description, photo }) && isMounted.current) close();
    } finally { setBusy(false); }
  }

  return <GroupDialog title={t("groupEdit")} close={crop ? () => setCrop(undefined) : back}>
    <form className="group-form group-info-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="group-photo-field">
        <button type="button" className="group-photo-select" disabled={busy || decoding} onClick={open}>
          <GroupPhoto url={url} />
          {label}
        </button>
        {sources}
        {url && <button type="button" className="group-photo-remove" disabled={busy || decoding}
          aria-label={t("groupPhotoRemove")} title={t("groupPhotoRemove")}
          onClick={() => { setPreview(undefined); setPhoto(group.avatar_url ? null : undefined); }}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
            <path d="M3 6h18M9 6V3h6v3M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7" />
          </svg>
        </button>}
      </div>
      <label>{t("groupName")}<input disabled={busy} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></label>
      <label>{t("groupAbout")}<textarea disabled={busy} value={description} onChange={(e) => setDescription(e.target.value)} rows={4} maxLength={1000} /></label>
      <button className="group-primary" disabled={!name.trim() || busy || decoding || !!crop}>{busy ? t("settings:saving") : t("common:save")}</button>
    </form>
    {crop && createPortal(<div className="group-photo-crop">
      <ImageCropModal image={crop} aspect={1} isCircle maxWidth={AVATAR_OUTPUT_SIZE} maxHeight={AVATAR_OUTPUT_SIZE}
        onCancel={() => setCrop(undefined)} onApply={(blob) => {
          if (!isMounted.current) return;
          setPhoto(new File([blob], "group." + extensionForType(blob.type), { type: blob.type }));
          setPreview(URL.createObjectURL(blob));
          setCrop(undefined);
        }} />
    </div>, document.body)}
  </GroupDialog>;
}
