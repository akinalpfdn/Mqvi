import type { ContextMenuItem } from "../../hooks/useContextMenu";
import MobileBottomSheet from "./MobileBottomSheet";

type Props = { title: string; items: ContextMenuItem[]; onClose: () => void };

export default function PhoneActionSheet({ title, items, onClose }: Props) {
  return (
    <MobileBottomSheet expanded isOpen onClose={onClose}>
      <section role="dialog" aria-label={title} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <h2 className="phone-action-title" dir="auto">{title}</h2>
        {items.map((item, index) => (
          // Two packs can have one name.
          <button key={index} className={item.danger ? "mobile-bs-action destructive" : "mobile-bs-action"}
            data-tour={item.tour} disabled={item.disabled} onClick={() => { onClose(); item.onClick(); }}>
            {item.label}
          </button>
        ))}
      </section>
    </MobileBottomSheet>
  );
}
