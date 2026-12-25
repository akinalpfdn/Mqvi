import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({ id: "s", name: "Studio", owner_id: "me", livekit_instance_id: "lk", is_public: false, approval_required: false }));
vi.mock("../../api/servers", async (original) => ({
  ...await original<typeof import("../../api/servers")>(),
  getServer: () => Promise.resolve({ success: true, data: server }),
  getLiveKitSettings: () => Promise.resolve({ success: true, data: { url: "wss://voice.example", is_platform_managed: false } }),
}));

import i18n from "../../i18n";
import tr from "../../i18n/locales/tr/settings.json";
import { useAuthStore } from "../../stores/authStore";
import { useMemberStore } from "../../stores/memberStore";
import { useServerStore } from "../../stores/serverStore";
import type { MemberWithRoles, User } from "../../types";
import { Permissions } from "../../utils/permissions";
import InstanceForm from "./InstanceForm";
import ServerGeneralSettings from "./ServerGeneralSettings";

beforeEach(async () => { await act(() => i18n.changeLanguage("tr")); });
afterEach(async () => {
  useAuthStore.setState(useAuthStore.getInitialState());
  useServerStore.setState(useServerStore.getInitialState());
  useMemberStore.setState(useMemberStore.getInitialState());
  await act(() => i18n.changeLanguage("en"));
});

// CSS draws these labels in capitals, and Turkish ones make "LİVEKİT" of the name.
it("should mark the voice server's address as English in the platform's form", () => {
  const nothing = () => {};
  render(<InstanceForm mode="create" formUrl="" setFormUrl={nothing} formApiKey="" setFormApiKey={nothing} formApiSecret="" setFormApiSecret={nothing}
    formMaxServers={0} setFormMaxServers={nothing} formHetznerServerID="" setFormHetznerServerID={nothing} formRegion="" setFormRegion={nothing}
    regions={[]} isSaving={false} onSave={nothing} />);
  expect(screen.getByText(tr.platformInstanceUrl)).toHaveAttribute("lang", "en");
});

it("should mark the voice server's address as English in the server's settings", async () => {
  useAuthStore.setState({ user: { id: "me", username: "me" } as User });
  useServerStore.setState({ activeServerId: "s" });
  useMemberStore.setState({ membersByServer: { s: [{ id: "me", username: "me", effective_permissions: Permissions.Admin, roles: [] } as unknown as MemberWithRoles] } });
  render(<ServerGeneralSettings />);
  expect(await screen.findByText(tr.livekitUrl)).toHaveAttribute("lang", "en");
});
