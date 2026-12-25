import { useTranslation } from "react-i18next";

/** Rounded down from the repository on 2026-12-25, so they stay true as they grow. */
const NUMBERS = { commits: 1200, releases: 60, tests: 4400 };

export default function NumbersArt() {
  const { t, i18n } = useTranslation("welcome");
  const format = new Intl.NumberFormat(i18n.language);
  return (
    <dl className="welcome-numbers">
      {Object.entries(NUMBERS).map(([id, value]) => (
        <div key={id}><dd>{format.format(value)}+</dd><dt>{t(`info.numbers.${id}`)}</dt></div>
      ))}
    </dl>
  );
}
