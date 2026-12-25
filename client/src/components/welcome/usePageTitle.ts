import { useEffect } from "react";
import { useTranslation } from "react-i18next";

/** The tab's name follows the page's language. Inside the app the unread count takes it over. */
export function usePageTitle(): void {
  const { t } = useTranslation("welcome");
  useEffect(() => {
    document.title = t("seo.title");
  }, [t]);
}
