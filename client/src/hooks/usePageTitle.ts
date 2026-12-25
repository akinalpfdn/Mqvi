import { useEffect } from "react";
import { BASE_TITLE } from "../utils/pageTitle";

/** Names the tab while a page is shown. Inside the app the unread count takes it over. */
export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = title;
    return () => { document.title = BASE_TITLE; };
  }, [title]);
}
