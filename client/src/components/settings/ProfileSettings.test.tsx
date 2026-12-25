import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const updateProfile = vi.hoisted(() => vi.fn());
vi.mock("../../api/profile", () => ({
  updateProfile,
  getStorageUsage: () => Promise.resolve({ success: false }),
}));

import i18n from "../../i18n";
import en from "../../i18n/locales/en/settings.json";
import { useAuthStore } from "../../stores/authStore";
import type { User } from "../../types";
import ProfileSettings from "./ProfileSettings";

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage("en");
  useAuthStore.setState({ user: { id: "u1", username: "sam", language: "en" } as User });
});
afterEach(async () => {
  useAuthStore.setState({ user: null });
  await act(() => i18n.changeLanguage("en"));
});

it("should keep a saved language for the next start", async () => {
  updateProfile.mockResolvedValue({ success: true, data: { username: "sam" } });
  render(<ProfileSettings />);
  fireEvent.change(screen.getByLabelText(en.language), { target: { value: "tr" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.saveChanges })); });
  expect(i18n.language).toBe("tr");
  expect(localStorage.getItem("language")).toBe("tr");
});
