import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { changeLanguage, isTurkishAddress, resolveLanguage } from "../../i18n";

export default function LanguageButton() {
  const { t, i18n } = useTranslation("welcome");
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const language = resolveLanguage(i18n.language);

  const change = () => {
    changeLanguage(language === "tr" ? "en" : "tr");
    // The Turkish address would open in Turkish again on the next load.
    if (language === "tr" && isTurkishAddress(pathname)) navigate("/", { replace: true });
  };

  return (
    <button type="button" className="welcome-language" aria-label={t("changeLanguage")} onClick={change}>
      {language === "tr" ? "EN" : "TR"}
    </button>
  );
}
