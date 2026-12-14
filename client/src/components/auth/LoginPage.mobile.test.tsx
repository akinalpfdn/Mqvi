import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LoginPage from "./LoginPage";
import RegisterPage from "./RegisterPage";
import { setTokens } from "../../api/client";
import { useAuthStore } from "../../stores/authStore";
import { useToastStore } from "../../stores/toastStore";
import { finishLogin, loadRememberedLogin, reconcileRememberedPassword } from "../../utils/rememberedLogin";

const device = vi.hoisted(() => ({
  server: "https://test.example",
  platform: "android",
  read: vi.fn(), save: vi.fn(), forget: vi.fn(), choose: vi.fn(), dismissAutofill: vi.fn(), offerSave: vi.fn(),
}));

vi.mock("@capacitor/core", async (load) => {
  const core = await load<typeof import("@capacitor/core")>();
  return {
    ...core,
    registerPlugin: (name: string) => ["RememberedLogin", "PasswordManager"].includes(name) ? device : core.registerPlugin(name),
  };
});
vi.mock("../../utils/constants", async (load) => ({
  ...await load<typeof import("../../utils/constants")>(),
  get SERVER_URL() { return device.server; },
  isCapacitor: () => device.platform !== "web",
  isNativeApp: () => device.platform !== "web",
  getCapacitorPlatform: () => device.platform,
}));
vi.mock("../settings/ConnectionsModal", () => ({ default: () => null }));
vi.mock("react-i18next", async (load) => ({
  ...await load<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const login = vi.fn();
let version = 0;
function issueSession(username: string) {
  const payload = btoa(JSON.stringify({ username, user_id: "uid-" + username.toLowerCase(), tv: version || undefined }));
  setTokens("header." + payload + ".sig", "refresh", "file");
  return true;
}
const pair = { username: "alice", password: "test-only" };
const saved = { value: JSON.stringify(pair) };
const show = () => render(<MemoryRouter><LoginPage /></MemoryRouter>);
const submit = () => fireEvent.click(screen.getByRole("button", { name: "login" }));

beforeEach(() => {
  localStorage.clear();
  device.server = "https://test.example";
  device.platform = "android";
  device.read.mockResolvedValue({});
  device.choose.mockResolvedValue({ status: "empty" });
  device.save.mockResolvedValue(undefined);
  device.forget.mockResolvedValue(undefined);
  device.dismissAutofill.mockResolvedValue(undefined);
  device.offerSave.mockResolvedValue({ status: "saved" });
  version = 0;
  login.mockImplementation(async (username: string) => issueSession(username));
  useAuthStore.setState({ user: null, accountDeleted: null, login, isLoading: false, error: null });
  useToastStore.setState({ toasts: [] });
});

afterEach(() => {
  vi.resetAllMocks();
});

it("accepts password manager values without change events and remembers only after success", async () => {
  show();
  const username = screen.getByLabelText<HTMLInputElement>("username");
  const password = screen.getByLabelText<HTMLInputElement>("password");
  expect(username).toHaveAttribute("autocomplete", "username");
  expect(password).toHaveAttribute("autocomplete", "current-password");
  username.value = pair.username;
  password.value = pair.password;
  fireEvent.click(screen.getByRole("checkbox"));
  login.mockResolvedValueOnce(false);
  await act(async () => { submit(); });
  expect(login).toHaveBeenCalledWith(pair.username, pair.password);
  expect(device.save).not.toHaveBeenCalled();
  expect(device.forget).not.toHaveBeenCalled();
  expect(device.dismissAutofill).not.toHaveBeenCalled();
  expect(username.value).toBe(pair.username);
  expect(device.offerSave).not.toHaveBeenCalled();
  submit();
  await waitFor(() => expect(device.save).toHaveBeenCalledWith(expect.objectContaining(saved)));
  expect(device.offerSave).toHaveBeenCalledWith({ server: "https://test.example/", ...pair });
});

it("prefills a saved iOS login without submitting and forgets it when unchecked", async () => {
  device.platform = "ios";
  device.read.mockResolvedValue(saved);
  show();
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
  expect(screen.getByLabelText("username")).toHaveValue(pair.username);
  expect(screen.getByLabelText("password")).toHaveValue(pair.password);
  expect(login).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox"));
  submit();
  await waitFor(() => expect(device.forget).toHaveBeenCalledWith(device.read.mock.calls[0][0]));
  expect(device.offerSave).not.toHaveBeenCalled();
  expect(device.save).not.toHaveBeenCalled();
});

it("never replaces a manual edit with a late read", async () => {
  let finish!: (result: typeof saved) => void;
  device.read.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  show();
  await waitFor(() => expect(device.read).toHaveBeenCalled());
  fireEvent.change(screen.getByLabelText("username"), { target: { value: "bob" } });
  await act(async () => { finish(saved); });
  expect(screen.getByLabelText("username")).toHaveValue("bob");
  expect(screen.getByLabelText("password")).toHaveValue("");
  expect(screen.getByRole("checkbox")).not.toBeChecked();
});

it("separates production, test, ports and hosted prefixes", async () => {
  await finishLogin(pair);
  const scope = device.save.mock.calls[0][0].scope;
  expect(scope).toMatch(/^[a-f0-9]{64}$/);
  device.server = "https://TEST.example:443/";
  await loadRememberedLogin();
  expect(device.read).toHaveBeenLastCalledWith({ scope });
  for (const server of ["https://live.example", "https://test.example:444", "https://test.example/mqvi"]) {
    device.server = server;
    await loadRememberedLogin();
    expect(device.read).not.toHaveBeenLastCalledWith({ scope });
  }
});

it.each(["http://test.example", "https://user@test.example", "invalid"])("skips storage on %s", async (server) => {
  device.server = server;
  show();
  expect(screen.queryByRole("checkbox")).toBeNull();
  await finishLogin(pair);
  expect(device.save).not.toHaveBeenCalled();
  expect(device.read).not.toHaveBeenCalled();
  expect(device.offerSave).not.toHaveBeenCalled();
});

it("leaves web login to the browser", () => {
  device.platform = "web";
  show();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByLabelText("password")).toHaveAttribute("name", "password");
});

it("allows manual sign-in after a read failure and reports a failed save", async () => {
  device.read.mockRejectedValue(new Error("unavailable"));
  device.save.mockRejectedValue(new Error("unavailable"));
  show();
  expect(await screen.findByRole("status")).toHaveTextContent("rememberReadFailed");
  fireEvent.change(screen.getByLabelText("username"), { target: { value: pair.username } });
  fireEvent.change(screen.getByLabelText("password"), { target: { value: pair.password } });
  fireEvent.click(screen.getByRole("checkbox"));
  submit();
  await waitFor(() => expect(useToastStore.getState().toasts[0]?.message).toBe("rememberSaveFailed"));
  expect(login).toHaveBeenCalledOnce();
});

const pick = () => fireEvent.click(screen.getByRole("button", { name: "savedAccounts" }));

it("fills the selected account without submitting or offering to save the same password again", async () => {
  device.choose.mockResolvedValue({ status: "selected", ...pair });
  show();
  await act(async () => { pick(); });
  expect(device.choose).toHaveBeenCalledWith({ server: "https://test.example/", automatic: false });
  expect(screen.getByLabelText("username")).toHaveValue(pair.username);
  expect(screen.getByLabelText("password")).toHaveValue(pair.password);
  expect(login).not.toHaveBeenCalled();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  await act(async () => { submit(); });
  expect(login).toHaveBeenCalledWith(pair.username, pair.password);
  expect(device.offerSave).not.toHaveBeenCalled();
});

it.each(["cancelled", "empty", "wrongServer"])("preserves the draft when the picker returns %s", async (status) => {
  device.choose.mockResolvedValue({ status });
  show();
  fireEvent.change(screen.getByLabelText("username"), { target: { value: "bob" } });
  await act(async () => { pick(); });
  expect(screen.getByLabelText("username")).toHaveValue("bob");
  expect(screen.getByLabelText("password")).toHaveValue("");
  expect(login).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "login" })).toBeEnabled();
  if (status === "cancelled") expect(useToastStore.getState().toasts).toHaveLength(0);
});

it("offers a new account to the provider independently of local storage", async () => {
  device.offerSave.mockResolvedValue({ status: "cancelled" });
  show();
  fireEvent.change(screen.getByLabelText("username"), { target: { value: pair.username } });
  fireEvent.change(screen.getByLabelText("password"), { target: { value: pair.password } });
  await act(async () => { submit(); });
  expect(device.offerSave).toHaveBeenCalledWith({ server: "https://test.example/", ...pair });
  expect(device.save).not.toHaveBeenCalled();
  expect(device.forget).not.toHaveBeenCalled();
  expect(useToastStore.getState().toasts).toHaveLength(0);
});

it("rejects another server's keyboard suggestion before login and accepts a matching one", async () => {
  show();
  const username = screen.getByLabelText<HTMLInputElement>("username");
  const password = screen.getByLabelText<HTMLInputElement>("password");
  username.value = "alice@live.example";
  password.value = pair.password;
  await act(async () => { submit(); });
  expect(login).not.toHaveBeenCalled();
  username.value = "alice@test.example";
  await act(async () => { submit(); });
  expect(login).toHaveBeenCalledWith(pair.username, pair.password);
  expect(device.offerSave).not.toHaveBeenCalled();
});

it("keeps local remember me available if the provider fails", async () => {
  device.offerSave.mockRejectedValue(new Error("unavailable"));
  show();
  fireEvent.change(screen.getByLabelText("username"), { target: { value: pair.username } });
  fireEvent.change(screen.getByLabelText("password"), { target: { value: pair.password } });
  fireEvent.click(screen.getByRole("checkbox"));
  await act(async () => { submit(); });
  expect(device.save).toHaveBeenCalledOnce();
  expect(useToastStore.getState().toasts[0]?.message).toBe("passwordManagerSaveFailed");
});

const returning = () => localStorage.setItem("mqvi_signed_in_before", "1");

it("suggests accounts once on return and does not submit or resave a selected login", async () => {
  returning();
  device.choose.mockResolvedValue({ status: "selected", ...pair });
  render(<StrictMode><MemoryRouter><LoginPage /></MemoryRouter></StrictMode>);
  await waitFor(() => expect(screen.getByLabelText("username")).toHaveValue(pair.username));
  expect(device.choose).toHaveBeenCalledOnce();
  expect(device.choose).toHaveBeenCalledWith({ server: "https://test.example/", automatic: true });
  expect(login).not.toHaveBeenCalled();
  await act(async () => { submit(); });
  expect(device.offerSave).not.toHaveBeenCalled();
});

it("offers a device-only account once and another offer after an external password change", async () => {
  returning();
  device.read.mockResolvedValue(saved);
  const first = show();
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
  expect(device.choose).not.toHaveBeenCalled();
  await act(async () => { submit(); });
  expect(device.offerSave).toHaveBeenCalledWith({ server: "https://test.example/", ...pair });
  first.unmount();
  version++;
  show();
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
  fireEvent.change(screen.getByLabelText("password"), { target: { value: "corrected" } });
  await act(async () => { submit(); });
  expect(device.offerSave).toHaveBeenCalledWith({ server: "https://test.example/", username: pair.username, password: "corrected" });
});

it.each(["saved", "cancelled"])("suppresses a %s offer only for the same account, server and version", async (status) => {
  device.offerSave.mockResolvedValue({ status });
  async function enter(username: string) {
    const form = show();
    fireEvent.change(screen.getByLabelText("username"), { target: { value: username } });
    fireEvent.change(screen.getByLabelText("password"), { target: { value: pair.password } });
    await act(async () => { submit(); });
    form.unmount();
  }
  await enter("alice");
  await enter("alice");
  expect(device.offerSave).toHaveBeenCalledOnce();
  expect(device.dismissAutofill).toHaveBeenCalledWith({ reason: status });
  version++;
  await enter("alice");
  await enter("alice");
  expect(device.offerSave).toHaveBeenCalledTimes(2);
  await enter("bob");
  device.server = "https://live.example";
  await enter("alice");
  expect(device.offerSave).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(localStorage)).not.toContain(pair.password);
});

it("allows manual retry after an empty automatic suggestion without showing an error", async () => {
  returning();
  device.choose.mockResolvedValueOnce({ status: "empty" }).mockResolvedValueOnce({ status: "selected", ...pair });
  show();
  await waitFor(() => expect(device.choose).toHaveBeenCalledOnce());
  expect(useToastStore.getState().toasts).toHaveLength(0);
  expect(screen.getByRole("button", { name: "login" })).toBeEnabled();
  await act(async () => { pick(); });
  expect(screen.getByLabelText("username")).toHaveValue(pair.username);
  expect(device.choose).toHaveBeenCalledTimes(2);
});

it("skips the automatic sheet once the user has started typing", async () => {
  returning();
  let finish!: (result: object) => void;
  device.read.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  show();
  fireEvent.change(screen.getByLabelText("username"), { target: { value: "bob" } });
  await act(async () => { finish({}); });
  expect(device.choose).not.toHaveBeenCalled();
});

it.each(["provider", "device"])("does not re-save a %s password erased and typed again", async (source) => {
  returning();
  if (source === "provider") device.choose.mockResolvedValue({ status: "selected", ...pair });
  else {
    device.read.mockResolvedValue(saved);
    const initial = show();
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
    await act(async () => { submit(); });
    expect(device.offerSave).toHaveBeenCalledOnce();
    device.offerSave.mockClear();
    initial.unmount();
  }
  show();
  const password = screen.getByLabelText("password");
  await waitFor(() => expect(password).toHaveValue(pair.password));
  fireEvent.change(password, { target: { value: "" } });
  fireEvent.change(password, { target: { value: pair.password } });
  await act(async () => { submit(); });
  expect(login).toHaveBeenCalledWith(pair.username, pair.password);
  expect(device.dismissAutofill).toHaveBeenCalledOnce();
  expect(device.offerSave).not.toHaveBeenCalled();
});

it("recognizes a manually typed saved login after logout when the picker is dismissed", async () => {
  returning();
  device.choose.mockResolvedValueOnce({ status: "selected", ...pair }).mockResolvedValueOnce({ status: "cancelled" });
  const first = show();
  await waitFor(() => expect(screen.getByLabelText("password")).toHaveValue(pair.password));
  await act(async () => { submit(); });
  first.unmount();
  show();
  await waitFor(() => expect(device.choose).toHaveBeenCalledTimes(2));
  fireEvent.change(screen.getByLabelText("username"), { target: { value: " Alice " } });
  fireEvent.change(screen.getByLabelText("password"), { target: { value: pair.password } });
  await act(async () => { submit(); });
  expect(device.offerSave).not.toHaveBeenCalled();
  expect(device.save).not.toHaveBeenCalled();
  expect(login).toHaveBeenCalledTimes(2);
  expect(device.dismissAutofill.mock.calls).toEqual([[{ reason: "provider" }], [{ reason: "saved" }]]);
});

it("offers an update when a different password succeeds for the selected account", async () => {
  returning();
  device.choose.mockResolvedValue({ status: "selected", ...pair });
  show();
  const password = screen.getByLabelText("password");
  await waitFor(() => expect(password).toHaveValue(pair.password));
  fireEvent.change(password, { target: { value: "changed" } });
  login.mockResolvedValueOnce(false);
  await act(async () => { submit(); });
  expect(device.offerSave).not.toHaveBeenCalled();
  await act(async () => { submit(); });
  expect(device.offerSave).toHaveBeenCalledWith({ server: "https://test.example/", username: pair.username, password: "changed" });
});

it.each(["late", "failed"])("preserves the saved pair when a %s read leaves the checkbox untouched", async (mode) => {
  let release!: (value: object) => void;
  if (mode === "late") device.read.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  else device.read.mockRejectedValue(new Error("vault unavailable"));
  show();
  if (mode === "failed") await screen.findByRole("status");
  fireEvent.change(screen.getByLabelText("username"), { target: { value: "bob" } });
  fireEvent.change(screen.getByLabelText("password"), { target: { value: "fixture" } });
  await act(async () => { submit(); });
  if (mode === "late") await act(async () => release(saved));
  expect(login).toHaveBeenCalledOnce();
  expect(device.forget).not.toHaveBeenCalled();
  expect(device.save).not.toHaveBeenCalled();
});

it("keeps an already checked preference when switching accounts", async () => {
  device.read.mockResolvedValue(saved);
  device.choose.mockResolvedValue({ status: "selected", username: "bob", password: "other" });
  show();
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
  await act(async () => { pick(); });
  await act(async () => { submit(); });
  expect(device.save).toHaveBeenCalledWith(expect.objectContaining({
    value: JSON.stringify({ username: "bob", password: "other" }),
  }));
});

it("only applies explicit removal after confirmed recovery", async () => {
  device.read.mockResolvedValue(saved);
  const restoreAccount = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  show();
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
  fireEvent.click(screen.getByRole("checkbox"));
  act(() => useAuthStore.setState({
    restoreAccount, accountDeleted: { ...pair, deletedAt: "2026-11-11", permanentDeleteAt: "2026-12-11" },
  }));
  const button = screen.getByRole("button", { name: "accountDeletedRestoreButton" });
  await act(async () => { fireEvent.click(button); });
  expect(device.forget).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(button); });
  expect(device.forget).toHaveBeenCalledOnce();
});

it("updates only the remembered account and removes it only for a verified matching reset", async () => {
  device.read.mockResolvedValue(saved);
  await reconcileRememberedPassword("bob", "new");
  await reconcileRememberedPassword("bob");
  await reconcileRememberedPassword(undefined);
  expect(device.save).not.toHaveBeenCalled();
  expect(device.forget).not.toHaveBeenCalled();
  await reconcileRememberedPassword("Alice", "new");
  expect(device.save).toHaveBeenCalledWith({
    ...device.read.mock.calls[0][0], value: JSON.stringify({ ...pair, password: "new" }),
  });
  await reconcileRememberedPassword("alice");
  expect(device.forget).toHaveBeenCalledWith(device.read.mock.calls[0][0]);
});

it("does not enroll a new device on password change or guess after an unreadable vault", async () => {
  await reconcileRememberedPassword("alice", "changed");
  device.read.mockRejectedValue(new Error("locked"));
  await expect(reconcileRememberedPassword("alice")).rejects.toThrow("locked");
  expect(device.save).not.toHaveBeenCalled();
  expect(device.forget).not.toHaveBeenCalled();
});

it("asks the provider after successful registration, never on rejection", async () => {
  const register = vi.fn().mockResolvedValueOnce(false).mockImplementation(async () => issueSession("alice"));
  useAuthStore.setState({ register });
  render(<MemoryRouter><RegisterPage /></MemoryRouter>);
  const password = "example-test-only";
  for (const [id, value] of Object.entries({ username: "alice", password, confirmPassword: password })) {
    fireEvent.change(document.getElementById(id)!, { target: { value } });
  }
  fireEvent.click(screen.getByRole("checkbox"));
  const registerButton = screen.getByRole("button", { name: "register" });
  await act(async () => { fireEvent.click(registerButton); });
  expect(register).toHaveBeenCalledOnce();
  expect(device.offerSave).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(registerButton); });
  expect(device.offerSave).toHaveBeenCalledWith({ server: "https://test.example/", username: "alice", password });
  expect(device.save).not.toHaveBeenCalled();
});

it("lets iOS present the production picker on request, without resaving its result", async () => {
  device.platform = "ios";
  device.server = "https://mqvi.net";
  localStorage.setItem("mqvi_signed_in_before", "1");
  device.choose.mockResolvedValue({ status: "selected", ...pair });
  await act(async () => { show(); });
  expect(device.choose).not.toHaveBeenCalled();
  await act(async () => { pick(); });
  expect(device.choose).toHaveBeenCalledWith({ server: "https://mqvi.net/", automatic: false });
  expect(screen.getByLabelText("username")).toHaveValue(pair.username);
  expect(login).not.toHaveBeenCalled();
  await act(async () => { submit(); });
  expect(login).toHaveBeenCalledWith(pair.username, pair.password);
  expect(device.offerSave).not.toHaveBeenCalled();
  expect(device.dismissAutofill).not.toHaveBeenCalled();
  expect(device.save).not.toHaveBeenCalled();
});

it.each(["https://test.mqvi.net", "https://mqvi.net/test", "https://mqvi.net:8443", "https://mqvi.net.example"])(
  "does not request or save production iOS credentials for %s", async (server) => {
    device.platform = "ios";
    device.server = server;
    show();
    expect(screen.queryByRole("button", { name: "savedAccounts" })).toBeNull();
    fireEvent.change(screen.getByLabelText("username"), { target: { value: pair.username } });
    fireEvent.change(screen.getByLabelText("password"), { target: { value: pair.password } });
    await act(async () => { submit(); });
    expect(login).toHaveBeenCalledOnce();
    expect(device.choose).not.toHaveBeenCalled();
    expect(device.offerSave).not.toHaveBeenCalled();
  },
);

it("offers iOS a confirmed password once per account revision, never on rejected login", async () => {
  device.platform = "ios";
  device.server = "https://mqvi.net";
  login.mockResolvedValueOnce(false);
  show();
  fireEvent.change(screen.getByLabelText("username"), { target: { value: pair.username } });
  fireEvent.change(screen.getByLabelText("password"), { target: { value: pair.password } });
  await act(async () => { submit(); });
  expect(device.offerSave).not.toHaveBeenCalled();
  await act(async () => { submit(); });
  await act(async () => { submit(); });
  expect(device.offerSave).toHaveBeenCalledOnce();
  expect(device.offerSave).toHaveBeenCalledWith({ server: "https://mqvi.net/", ...pair });
  version++;
  await act(async () => { submit(); });
  expect(device.offerSave).toHaveBeenCalledTimes(2);
  expect(device.dismissAutofill).not.toHaveBeenCalled();
});
