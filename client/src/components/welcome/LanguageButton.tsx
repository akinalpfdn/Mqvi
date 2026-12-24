import { useTranslation } from "react-i18next";
import { changeLanguage, resolveLanguage } from "../../i18n";

export default function LanguageButton() {
  const { t, i18n } = useTranslation("welcome");
  const language = resolveLanguage(i18n.language);
  return (
    <button type="button" className="welcome-language" aria-label={t("changeLanguage")}
      onClick={() => changeLanguage(language === "tr" ? "en" : "tr")}>
      {language === "tr" ? "EN" : "TR"}
    </button>
  );
}
