/**
 * The toast's close button is named in the user's language; it was a fixed English "Close".
 */
import { describe, it, expect, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import i18n from "../../i18n";
import Toast from "./Toast";

afterEach(async () => {
  await act(() => i18n.changeLanguage("en"));
});

describe("the toast close button", () => {
  it("should be named in the user's language", async () => {
    await act(() => i18n.changeLanguage("tr"));

    render(<Toast id="t" type="info" message="Kaydedildi" isExiting={false} onDismiss={() => {}} />);

    expect(screen.getByRole("button", { name: "Kapat" })).toBeInTheDocument();
  });
});
