import { StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAuthStore } from "../../stores/authStore";
import type { User } from "../../types";
import LoginPage from "./LoginPage";
import RegisterPage from "./RegisterPage";

const native = vi.hoisted(() => vi.fn(() => true));
vi.mock("../../utils/constants", async (load) => ({
  ...await load<typeof import("../../utils/constants")>(), isNativeApp: native, SERVER_URL: "",
}));
vi.mock("../settings/ConnectionsModal", () => ({ default: () => null }));
vi.mock("react-i18next", async (load) => ({
  ...await load<typeof import("react-i18next")>(), useTranslation: () => ({ t: (key: string) => key }),
}));

const user: User = {
  id: "u", username: "user", display_name: null, avatar_url: null, status: "online", email: null,
  language: "en", custom_status: null, dm_privacy: "everyone", is_platform_admin: false,
  has_seen_download_prompt: true, has_seen_welcome: true, created_at: "",
};
const original = Object.getOwnPropertyDescriptor(Element.prototype, "animate");
const motion = vi.fn(() => ({ onfinish: null as (() => void) | null, oncancel: null as (() => void) | null, cancel: vi.fn() }));
const layer = () => document.querySelector(".auth-reveal");

function Routes({ register }: { register: boolean }) {
  const signedIn = useAuthStore((s) => !!s.user);
  if (signedIn) return <div>destination</div>;
  return register ? <RegisterPage /> : <LoginPage />;
}

function mount(register = false) {
  render(<StrictMode><MemoryRouter><Routes register={register} /></MemoryRouter></StrictMode>);
  const submit = screen.getByRole("button", { name: register ? "register" : "login" });
  vi.spyOn(submit, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 400, 320, 50));
  vi.spyOn(screen.getByRole("main"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 24, 360, 740));
}

function succeed() {
  act(() => useAuthStore.setState({ isLoading: true }));
  act(() => useAuthStore.setState({ isLoading: false, user, isSessionConfirmed: true }));
}

beforeEach(() => {
  useAuthStore.setState({ user: null, isLoading: false, accountDeleted: null, error: null });
  native.mockReturnValue(true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("CSS", { ...window.CSS, supports: () => true });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: motion });
});

afterEach(() => {
  window.dispatchEvent(new Event("resize"));
  if (original) Object.defineProperty(Element.prototype, "animate", original);
  else Reflect.deleteProperty(Element.prototype, "animate");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  motion.mockClear();
});

it.each([false, true])("survives route replacement without copying credentials (registration: %s)", (register) => {
  mount(register);
  fireEvent.change(document.getElementById("password")!, { target: { value: "test-only-visible" } });
  fireEvent.click(screen.getAllByRole("button", { name: "showPassword" })[0]);
  succeed();
  expect(screen.getByText("destination")).toBeVisible();
  expect(layer()).toBeInTheDocument();
  expect(layer()?.querySelector("form, input")).toBeNull();
  expect(layer()?.innerHTML).not.toContain("test-only-visible");
  expect(document.querySelectorAll(".auth-ball")).toHaveLength(1);
  motion.mock.results.at(-1)?.value.onfinish();
  expect(layer()).toBeNull();
});

it("skips a rejected attempt and subsequent session restoration", () => {
  mount();
  act(() => useAuthStore.setState({ isLoading: true }));
  act(() => useAuthStore.setState({ isLoading: false, error: "rejected" }));
  act(() => useAuthStore.setState({ user, isSessionConfirmed: true }));
  expect(motion).not.toHaveBeenCalled();
});

it.each(["resize", "logout", "cancel"])("cleans up during %s", (event) => {
  mount();
  succeed();
  expect(layer()).toBeInTheDocument();
  if (event === "resize") window.dispatchEvent(new Event("resize"));
  if (event === "logout") act(() => useAuthStore.setState({ user: null }));
  if (event === "cancel") motion.mock.results.at(-1)?.value.oncancel();
  expect(layer()).toBeNull();
});

it.each(["web", "reduced", "unsupported"])("leaves navigation intact for %s", (mode) => {
  if (mode === "web") native.mockReturnValue(false);
  if (mode === "reduced") vi.stubGlobal("matchMedia", () => ({ matches: true }));
  if (mode === "unsupported") motion.mockImplementationOnce(() => { throw new Error("unsupported"); });
  mount();
  succeed();
  expect(screen.getByText("destination")).toBeVisible();
  expect(layer()).toBeNull();
  if (mode !== "unsupported") expect(motion).not.toHaveBeenCalled();
});
