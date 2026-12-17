import { useTranslation } from "react-i18next";

type Props = { vertical: boolean; onClick: () => void };

/** Show the layout the button will switch to. */
export default function SplitLayoutButton({ vertical, onClick }: Props) {
  const { t } = useTranslation("voice");
  return (
    <button type="button" className="screen-share-toggle" onClick={onClick}
      aria-label={t("toggleLayout")} title={t("toggleLayout")}>
      <svg fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5} aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx=".75" />
        <path d={vertical ? "M12 3v18" : "M3 12h18"} />
      </svg>
    </button>
  );
}
