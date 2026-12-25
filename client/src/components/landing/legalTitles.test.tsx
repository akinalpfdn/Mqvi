import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import i18n from "../../i18n";
import enPrivacy from "../../i18n/locales/en/privacy.json";
import enTerms from "../../i18n/locales/en/terms.json";
import trPrivacy from "../../i18n/locales/tr/privacy.json";
import trTerms from "../../i18n/locales/tr/terms.json";
import DeleteAccountPage from "./DeleteAccountPage";
import PrivacyPage from "./PrivacyPage";
import TermsPage from "./TermsPage";

beforeEach(async () => {
  await act(() => i18n.changeLanguage("en"));
  document.title = "the title of the page before";
});
afterEach(async () => { await act(() => i18n.changeLanguage("en")); });

describe.each([
  ["privacy", PrivacyPage, enPrivacy.title, trPrivacy.title],
  ["terms", TermsPage, enTerms.title, trTerms.title],
  ["account deletion", DeleteAccountPage, enPrivacy.delTitle, trPrivacy.delTitle],
])("the tab's title on the %s page", (_, Page, en, tr) => {
  const open = () => render(<MemoryRouter><Page /></MemoryRouter>);

  it("should name the page, also after a change of language", async () => {
    open();
    expect(document.title).toBe(`${en} | Mqvi`);
    await act(() => i18n.changeLanguage("tr"));
    expect(document.title).toBe(`${tr} | Mqvi`);
  });

  it("should not stay on the next screen", () => {
    open().unmount();
    expect(document.title).toBe("mqvi");
  });
});
