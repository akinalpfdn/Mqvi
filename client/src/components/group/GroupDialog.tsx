import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useIsMobile } from "../../hooks/useMediaQuery";
import Modal from "../shared/Modal";
import MobileBottomSheet from "../shared/MobileBottomSheet";

export default function GroupDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const { t } = useTranslation("common");
  const mobile = useIsMobile();
  if (!mobile) return <Modal title={title} isOpen onClose={close}>
    <div role="dialog" aria-label={title} className="group-dialog">{children}</div>
  </Modal>;
  return <MobileBottomSheet isOpen onClose={close} expanded>
    <section role="dialog" aria-label={title} className="group-dialog group-phone">
      <header className="phone-header panel-tab-bar mobile">
        <h2 className="panel-tab-title">{title}</h2>
        <button className="panel-tab-nav-btn" onClick={close} aria-label={t("close")}>
          <svg viewBox="0 0 24 24" strokeWidth="2"><path d="M6 6l12 12M6 18 18 6" /></svg>
        </button>
      </header>
      {children}
    </section>
  </MobileBottomSheet>;
}
