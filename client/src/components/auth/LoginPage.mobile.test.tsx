import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LoginPage from "./LoginPage";
import { useAuthStore } from "../../stores/authStore";
import { useToastStore } from "../../stores/toastStore";
import { finishLogin, loadRememberedLogin } from "../../utils/rememberedLogin";

const device = vi.hoisted(() => ({
  server: "https://test.example",
  platform: "android",
  read: vi.fn(), save: vi.fn(), forget: vi.fn(), choose: vi.fn(), offerSave: vi.fn(),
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
vi.mock("./AccountRecoveryModal", () => ({ default: () => null }));
vi.mock("../settings/ConnectionsModal", () => ({ default: () => null }));
vi.mock("react-i18next", async (load) => ({
  ...await load<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const login = vi.fn();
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
  device.offerSave.mockResolvedValue({ status: "saved" });
  login.mockResolvedValue(true);
  useAuthStore.setState({ user: null, login, isLoading: false, error: null });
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
  expect(device.offerSave).not.toHaveBeenCalled();
  submit();
  await waitFor(() => expect(device.save).toHaveBeenCalledWith(expect.objectContaining(saved)));
  expect(device.offerSave).toHaveBeenCalledWith({ ...pair, server: "https://test.example/" });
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

it("offers an unchecked login to Android independently of local storage and tolerates dismissal", async () => {
  device.offerSave.mockResolvedValue({ status: "cancelled" });
  show();
  fireEvent.change(screen.getByLabelText("username"), { target: { value: pair.username } });
  fireEvent.change(screen.getByLabelText("password"), { target: { value: pair.password } });
  await act(async () => { submit(); });
  expect(device.offerSave).toHaveBeenCalledWith({ server: "https://test.example/", ...pair });
  expect(device.save).not.toHaveBeenCalled();
  expect(device.forget).toHaveBeenCalledOnce();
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

it("prefers the remembered login and offers only a corrected password", async () => {
  returning();
  device.read.mockResolvedValue(saved);
  const first = show();
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
  expect(device.choose).not.toHaveBeenCalled();
  await act(async () => { submit(); });
  expect(device.offerSave).not.toHaveBeenCalled();
  first.unmount();
  show();
  await waitFor(() => expect(screen.getByRole("checkbox")).toBeChecked());
  fireEvent.change(screen.getByLabelText("password"), { target: { value: "corrected" } });
  await act(async () => { submit(); });
  expect(device.offerSave).toHaveBeenCalledWith({ server: "https://test.example/", username: pair.username, password: "corrected" });
});

it.each(["saved", "cancelled"])("does not repeat a %s prompt on re-entry for the same server and account", async (status) => {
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
  await enter("bob");
  device.server = "https://live.example";
  await enter("alice");
  expect(device.offerSave).toHaveBeenCalledTimes(3);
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
  else device.read.mockResolvedValue(saved);
  show();
  const password = screen.getByLabelText("password");
  await waitFor(() => expect(password).toHaveValue(pair.password));
  fireEvent.change(password, { target: { value: "" } });
  fireEvent.change(password, { target: { value: pair.password } });
  await act(async () => { submit(); });
  expect(login).toHaveBeenCalledWith(pair.username, pair.password);
  expect(device.offerSave).not.toHaveBeenCalled();
});

it("recognizes a manually typed saved login after logout, even when the picker is dismissed", async () => {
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
