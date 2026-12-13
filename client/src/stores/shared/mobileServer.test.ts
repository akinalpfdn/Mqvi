import { beforeEach, afterEach, expect, it, vi } from "vitest";
import "../../i18n";
import * as channels from "../../api/channels";
import * as servers from "../../api/servers";
import * as members from "../../api/members";
import * as roles from "../../api/roles";
import type { APIResponse, CategoryWithChannels, Server } from "../../types";
import { useChannelStore } from "../channelStore";
import { useServerStore } from "../serverStore";
import { useMobileStore } from "../mobileStore";
import { useRoleStore } from "../roleStore";
import { useMemberStore } from "../memberStore";
import { useUIStore } from "../uiStore";
import { openMobileServer } from "./mobileServer";

const a = { id: "a", name: "A" } as Server;
const b = { id: "b", name: "B" } as Server;
const tree = (id: string) => [{ category: { id }, channels: [{ id }] }] as CategoryWithChannels[];
function deferred<T>() {
  let resolve!: (response: APIResponse<T>) => void;
  const promise = new Promise<APIResponse<T>>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  useUIStore.setState({ singleConversation: true });
  useMobileStore.setState(useMobileStore.getInitialState());
  useServerStore.setState({ ...useServerStore.getInitialState(), servers: [a, b], activeServerId: "a" });
  useChannelStore.setState({ ...useChannelStore.getInitialState(), categories: tree("cached") });
  useMemberStore.setState(useMemberStore.getInitialState());
  useRoleStore.setState(useRoleStore.getInitialState());
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("keeps the most recent A tree and details when older A and B responses arrive last", async () => {
  const old = deferred<CategoryWithChannels[]>();
  const other = deferred<CategoryWithChannels[]>();
  const detail = deferred<Server>();
  vi.spyOn(channels, "getChannels").mockReturnValueOnce(old.promise).mockReturnValueOnce(other.promise)
    .mockResolvedValueOnce({ success: true, data: tree("new") });
  vi.spyOn(servers, "getServer").mockReturnValueOnce(detail.promise).mockResolvedValueOnce({ success: true, data: a });
  const { fetchChannels } = useChannelStore.getState();
  const { fetchActiveServer } = useServerStore.getState();
  const first = [fetchChannels("a"), fetchActiveServer()];
  openMobileServer("b");
  expect(useChannelStore.getState().categories).toEqual([]);
  const second = fetchChannels("b");
  openMobileServer("a");
  expect(useChannelStore.getState().categories).toEqual(tree("cached"));
  await Promise.all([fetchChannels("a"), fetchActiveServer()]);
  old.resolve({ success: true, data: tree("stale") });
  other.resolve({ success: true, data: tree("b") });
  detail.resolve({ success: true, data: { ...a, name: "stale" } });
  await Promise.all([...first, second]);
  expect(useServerStore.getState().activeServer).toEqual(a);
  expect(useChannelStore.getState()).toMatchObject({
    categories: tree("new"), categoriesByServer: { a: tree("new"), b: tree("b") }, selectedChannelId: null,
  });
});

it("keeps cached channels offline, retries and evicts them if access is denied", async () => {
  vi.spyOn(channels, "getChannels").mockResolvedValueOnce({ success: false, httpStatus: 503 })
    .mockResolvedValueOnce({ success: true, data: tree("updated") })
    .mockResolvedValueOnce({ success: false, httpStatus: 403 });
  const { fetchChannels } = useChannelStore.getState();
  await fetchChannels("a");
  expect(useChannelStore.getState()).toMatchObject({ categories: tree("cached"), failedServerId: "a", isLoading: false });
  await fetchChannels("a");
  expect(useChannelStore.getState()).toMatchObject({ categories: tree("updated"), failedServerId: null });
  await fetchChannels("a");
  expect(useChannelStore.getState()).toMatchObject({ categories: [], failedServerId: "a" });
  expect(useChannelStore.getState().categoriesByServer.a).toBeUndefined();
});

it("retires pending requests and closes a lost membership on reconnect", async () => {
  useMobileStore.getState().showServer("a");
  vi.spyOn(channels, "getChannels").mockResolvedValue({ success: true, data: tree("late") });
  vi.spyOn(members, "getMembers").mockResolvedValue({ success: true, data: [] });
  vi.spyOn(roles, "getRoles").mockResolvedValue({ success: true, data: [] });
  const requests = [useChannelStore.getState().fetchChannels("a"), useRoleStore.getState().fetchRoles("a"),
    useMemberStore.getState().fetchMembers("a")];
  useServerStore.getState().setServersFromReady([b]);
  await Promise.all(requests);
  openMobileServer("a");
  expect(useMobileStore.getState()).toMatchObject({ root: "servers", serverPageId: null });
  expect(useServerStore.getState().activeServerId).toBe("b");
  expect(useChannelStore.getState().categoriesByServer.a).toBeUndefined();
  expect(useMemberStore.getState().membersByServer.a).toBeUndefined();
  expect(useRoleStore.getState().rolesByServer.a).toBeUndefined();
});
