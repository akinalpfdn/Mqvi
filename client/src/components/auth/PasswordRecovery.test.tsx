import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { forgotPassword, resetPassword } from "../../api/auth";
import { reconcileRememberedPassword } from "../../utils/rememberedLogin";
import ForgotPasswordPage from "./ForgotPasswordPage";
import ResetPasswordPage from "./ResetPasswordPage";

vi.mock("react-i18next", async (load) => ({
  ...await load<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/auth", () => ({ forgotPassword: vi.fn(), resetPassword: vi.fn() }));
vi.mock("../../utils/rememberedLogin", () => ({ reconcileRememberedPassword: vi.fn(async () => {}) }));

it("keeps the reset request address through an error and offers the return link after success", async () => {
  vi.mocked(forgotPassword)
    .mockResolvedValueOnce({ success: false, error: "offline" })
    .mockResolvedValueOnce({ success: true, data: { message: "ok" } });
  render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>);
  const email = screen.getByLabelText("email");
  fireEvent.change(email, { target: { value: "test@example.org" } });
  const send = screen.getByRole("button", { name: "sendResetLink" });
  fireEvent.click(send);
  expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  expect(email).toHaveValue("test@example.org");
  fireEvent.click(send);
  expect(await screen.findByRole("heading", { name: "resetLinkSent" })).toBeVisible();
  expect(screen.getByRole("link", { name: "backToLogin" })).toHaveAttribute("href", "/login");
});

it("reveals only the chosen field, preserving both values without submitting", async () => {
  vi.mocked(resetPassword).mockResolvedValue({ success: true, data: { message: "ok", username: "test" } });
  render(<MemoryRouter initialEntries={["/reset-password?token=test"]}><ResetPasswordPage /></MemoryRouter>);
  const first = screen.getByLabelText("newPassword");
  const second = screen.getByLabelText("confirmNewPassword");
  const value = "test-form-only";
  for (const field of [first, second]) {
    expect(field).toHaveAttribute("autocomplete", "new-password");
    fireEvent.change(field, { target: { value } });
  }
  fireEvent.click(screen.getAllByRole("button", { name: "showPassword" })[1]);
  expect(first).toHaveAttribute("type", "password");
  expect(second).toHaveAttribute("type", "text");
  fireEvent.click(screen.getByRole("button", { name: "hidePassword" }));
  expect(second).toHaveAttribute("type", "password");
  expect(resetPassword).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "resetPassword" }));
  expect(await screen.findByRole("link", { name: "goToLogin" })).toHaveAttribute("href", "/login");
  expect(resetPassword).toHaveBeenCalledWith("test", value);
  expect(reconcileRememberedPassword).toHaveBeenCalledWith("test");
  expect(first).not.toBeInTheDocument();
});
