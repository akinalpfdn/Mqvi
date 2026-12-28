import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useStickerStore } from "../../stores/stickerStore";
import type { StickerPack } from "../../types";

/** As long as the server takes. */
export const MAX_PACK_NAME = 32;

/** Names a new pack and makes it. */
export default function PackNameForm({ onCreated, autoFocus = false }: { onCreated: (pack: StickerPack) => void; autoFocus?: boolean }) {
  const { t } = useTranslation("chat");
  const createPack = useStickerStore((s) => s.createPack);
  const [name, setName] = useState("");
  const [isBusy, setIsBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (isBusy || !name.trim()) return;
    setIsBusy(true);
    const pack = await createPack(name.trim());
    setIsBusy(false);
    if (!pack) return;
    setName("");
    onCreated(pack);
  }

  return (
    <form className="sticker-name" onSubmit={handleSubmit}>
      <input className="settings-input" value={name} maxLength={MAX_PACK_NAME} placeholder={t("stickerPackName")}
        aria-label={t("stickerPackName")} autoFocus={autoFocus} onChange={(e) => setName(e.target.value)} />
      <button className="settings-btn" disabled={isBusy || !name.trim()}>{t("stickerCreatePack")}</button>
    </form>
  );
}
