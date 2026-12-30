import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import en from "../../i18n/locales/en/privacy.json";
import PrivacyPage from "./PrivacyPage";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./LegalPageShell", () => ({
  default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

describe("PrivacyPage", () => {
  // An item added to the texts but not to the page would be a disclosure nobody can read.
  it("should list every kind of data and every use the policy names", () => {
    render(<PrivacyPage />);

    const items = Object.keys(en).filter((key) => /^(data|usage)Item/.test(key));
    expect(items.length).toBeGreaterThan(0);
    for (const key of items) expect(screen.getByText(key)).toBeInTheDocument();
  });
});
