/** Message encryption is switched off: a server can be taken out of it, never put into it. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../hooks/useConfirm", () => ({ useConfirm: () => async () => true }));

import "../../i18n";
import ServerList from "./ServerList";
import { useAuthStore } from "../../stores/authStore";
import { useServerStore } from "../../stores/serverStore";
import type { Server, User } from "../../types";

const toggleE2EE = vi.fn(async () => true);

function openMenu(encrypted: boolean) {
  const server = { id: "s1", name: "Home", owner_id: "me", icon_url: null, e2ee_enabled: encrypted } as Server;
  useServerStore.setState({ servers: [server], activeServerId: "s1", activeServer: server, toggleE2EE });
  render(<ServerList onAddServer={vi.fn()} onCreateChannel={vi.fn()} onInviteServer={vi.fn()}
    onMuteServer={vi.fn()} renderServerBody={() => null} />);
  fireEvent.contextMenu(screen.getByRole("button", { name: /Home/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  useAuthStore.setState({ user: { id: "me" } as User });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("should not offer the owner to turn encryption on", () => {
  openMenu(false);
  expect(screen.getByText("Mark All as Read")).toBeInTheDocument();
  expect(screen.queryByText(/End-to-End Encryption/)).toBeNull();
});

it("should still let the owner turn it off where it is on", async () => {
  openMenu(true);
  await act(async () => { fireEvent.click(screen.getByText("Disable End-to-End Encryption")); });
  expect(toggleE2EE).toHaveBeenCalledWith("s1", false);
});
