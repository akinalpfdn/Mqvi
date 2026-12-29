/** What an admin does to a sticker: seeing it in a report, removing it everywhere, putting it back, deleting it for good. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { resetStickers, useStickerStore } from "../../stores/stickerStore";
import { useToastStore } from "../../stores/toastStore";
import type { AdminReportListItem, RemovedSticker } from "../../types";
import ConfirmDialog from "../shared/ConfirmDialog";
import AdminRemovedStickers from "./AdminRemovedStickers";
import AdminReportList from "./AdminReportList";

const api = vi.hoisted(() => ({
  listAdminReports: vi.fn(), updateReportStatus: vi.fn(), platformBanUser: vi.fn(), hardDeleteUser: vi.fn(), deleteReportedMessage: vi.fn(),
  getReportedStickerUsage: vi.fn(), removeReportedSticker: vi.fn(), listRemovedStickers: vi.fn(), restoreSticker: vi.fn(), purgeSticker: vi.fn(), getAdminBadges: vi.fn(),
  markReportsSeen: vi.fn(async () => ({ success: true })), markFeedbackSeen: vi.fn(),
}));
vi.mock("../../api/admin", () => api);

const report = (over: Partial<AdminReportListItem> = {}): AdminReportListItem => ({
  id: "r1", reporter_id: "u1", reported_user_id: "u2", reason: "spam", description: "look at this one", status: "pending",
  resolved_by: null, resolved_at: null, created_at: "2026-12-30T09:47:00", reporter_username: "ada", reporter_display_name: null,
  reported_username: "bob", reported_display_name: null, message_id: "m1", dm_message_id: null, voice_message_id: null,
  message_excerpt: "Sticker", excerpt_source: "server", attachments: [],
  sticker: { id: "s", file_url: "/f/s", width: 100, height: 100, animated: false }, ...over,
});
const removed = (id: string, over: Partial<RemovedSticker> = {}): RemovedSticker => ({
  id, file_url: `/f/${id}`, width: 100, height: 100, animated: false, removed_at: "2026-12-30T10:00:00Z", removed_by_username: "root", report_id: "r1", reason: "spam", description: `about ${id}`, reported_username: "bob", ...over,
});
const answer = (reports: AdminReportListItem[]) => api.listAdminReports.mockResolvedValue({ success: true, data: { reports, total: reports.length } });
const settle = () => act(async () => {});
const press = (name: string, within_: HTMLElement = document.body) => act(async () => { fireEvent.click(within(within_).getByRole("button", { name })); });
const question = () => document.querySelector<HTMLElement>(".modal-backdrop-confirm");
const toasts = () => useToastStore.getState().toasts.map((toast) => toast.message);

async function open(page = <AdminReportList />) {
  render(<>{page}<ConfirmDialog /></>);
  await settle();
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  useToastStore.setState({ toasts: [] });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  answer([report()]);
  api.getReportedStickerUsage.mockResolvedValue({ success: true, data: { kept_by: 3, messages: 1 } });
  api.removeReportedSticker.mockResolvedValue({ success: true });
  api.restoreSticker.mockResolvedValue({ success: true });
  api.purgeSticker.mockResolvedValue({ success: true });
});
afterEach(() => { cleanup(); resetStickers(); vi.unstubAllGlobals(); });

describe("a reported sticker", () => {
  it("should be shown as the picture, and removed only after a question that says what it reaches", async () => {
    await open();
    expect(document.querySelector("td img")?.getAttribute("src")).toContain("/f/s");
    await act(async () => { fireEvent.click(screen.getByText("look at this one")); });
    await press("Remove this sticker everywhere");
    expect(question()?.textContent).toContain("3 people keep it. 1 message has it.");
    expect(question()?.textContent).toContain("An edited copy counts as another picture");
    await press("Cancel", question()!);
    expect(api.removeReportedSticker).not.toHaveBeenCalled();
    expect(screen.getByText("Report Details")).toBeTruthy();

    answer([report({ status: "resolved", sticker: { id: "s", file_url: "/f/kept", width: 100, height: 100, animated: false, removed: true } })]);
    await press("Remove this sticker everywhere");
    await press("Remove everywhere", question()!);
    expect(api.removeReportedSticker).toHaveBeenCalledWith("r1");
    expect(toasts()).toEqual(["The sticker was removed everywhere"]);

    // The admin still sees it, although it is gone for this account's own chats as well.
    act(() => useStickerStore.getState().takenDown("s"));
    const picture = () => document.querySelector(".admin-report-sticker-picture img")?.getAttribute("src");
    expect(picture()).toContain("/f/kept");
    expect(screen.queryByRole("button", { name: "Remove this sticker everywhere" })).toBeNull();
    answer([report({ status: "resolved" })]);
    await press("Put it back");
    await press("Put it back", question()!);
    expect(api.restoreSticker).toHaveBeenCalledWith("s");
    expect(screen.getByRole("button", { name: "Remove this sticker everywhere" })).toBeTruthy();
  });

  it("should offer nothing more once the picture was deleted for good", async () => {
    answer([report({ status: "resolved", sticker: { ...report().sticker!, file_url: "", removed: true } })]);
    await open();
    await act(async () => { fireEvent.click(screen.getByText("look at this one")); });
    expect(screen.getByText(/deleted for good/)).toBeTruthy();
    for (const name of ["Remove this sticker everywhere", "Put it back"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("should be in the row's menu, but not for a text or one that is gone", async () => {
    const menuOf = async (item: AdminReportListItem) => {
      cleanup();
      answer([item]);
      await open();
      fireEvent.contextMenu(screen.getByText("look at this one"));
      return Array.from(document.querySelectorAll(".ctx-item"), (el) => el.textContent);
    };
    expect(await menuOf(report())).toContain("Remove this sticker everywhere");
    expect(await menuOf(report({ sticker: undefined }))).not.toContain("Remove this sticker everywhere");
    expect(await menuOf(report({ sticker: { ...report().sticker!, removed: true } }))).not.toContain("Remove this sticker everywhere");
  });

  it("should stay when the server cannot say what it reaches, or refuses", async () => {
    api.getReportedStickerUsage.mockResolvedValueOnce({ success: false });
    api.removeReportedSticker.mockResolvedValueOnce({ success: false });
    await open();
    await act(async () => { fireEvent.click(screen.getByText("look at this one")); });
    await press("Remove this sticker everywhere");
    expect(question()).toBeNull();
    await press("Remove this sticker everywhere");
    await press("Remove everywhere", question()!);
    expect(toasts()).toEqual(["Could not remove the sticker", "Could not remove the sticker"]);
    expect(screen.getByRole("button", { name: "Remove this sticker everywhere" })).toBeTruthy();
  });
});

describe("the removed stickers", () => {
  const page = (stickers: RemovedSticker[], total = stickers.length) => ({ success: true, data: { stickers, total } });
  const cells = () => Array.from(document.querySelectorAll<HTMLElement>(".sticker-cell"));
  const pictures = () => cells().map((cell) => cell.querySelector("img")?.getAttribute("src"));
  const openCell = (n: number) => act(async () => { fireEvent.click(cells()[n]); });

  it("should show the pictures page by page, and of one when, by whom and why", async () => {
    api.listRemovedStickers.mockResolvedValueOnce(page([removed("a"), removed("b", { report_id: null, removed_by_username: null })], 3))
      .mockResolvedValueOnce(page([removed("b"), removed("c")], 3));
    await open(<AdminRemovedStickers />);
    expect(pictures()).toEqual([expect.stringContaining("/f/a"), expect.stringContaining("/f/b")]);
    await press("Show more");
    expect(api.listRemovedStickers).toHaveBeenLastCalledWith(60, 2);
    expect(cells()).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    await openCell(0);
    const details = document.querySelector<HTMLElement>(".admin-removed-sticker")!;
    expect(details.querySelector("img")?.getAttribute("src")).toContain("/f/a");
    for (const text of ["@root", "@bob", "Spam", "about a"]) expect(within(details).getByText(text)).toBeTruthy();
    await press("✕");
    await openCell(1);
    expect(screen.queryByText("Reported User")).toBeNull();
  });

  it("should put one back, or delete it for good, only after a question", async () => {
    api.listRemovedStickers.mockResolvedValue(page([removed("a"), removed("b")]));
    await open(<AdminRemovedStickers />);
    await openCell(0);
    await press("Put it back");
    fireEvent.keyDown(document, { key: "Escape" });
    await settle();
    expect(api.restoreSticker).not.toHaveBeenCalled();
    expect(document.querySelector(".admin-removed-sticker")).toBeTruthy();
    await press("Put it back");
    await press("Put it back", question()!);
    expect(api.restoreSticker).toHaveBeenCalledWith("a");
    expect(document.querySelector(".admin-removed-sticker")).toBeNull();
    expect(cells()).toHaveLength(1);
    await openCell(0);
    await press("Delete for good");
    expect(question()?.textContent).toContain("cannot be put back");
    await press("Delete for good", question()!);
    expect(api.purgeSticker).toHaveBeenCalledWith("b");
    expect(screen.getByText("No sticker has been removed.")).toBeTruthy();
    expect(toasts()).toEqual(["The sticker is back", "The picture was deleted for good"]);
  });

  it("should keep one whose file is gone, drop one another admin settled, and offer another try", async () => {
    api.listRemovedStickers.mockResolvedValueOnce({ success: false }).mockResolvedValue(page([removed("a")]));
    api.restoreSticker.mockResolvedValueOnce({ success: false, httpStatus: 409, code: "sticker_file_gone" }).mockResolvedValueOnce({ success: false, httpStatus: 404 });
    await open(<AdminRemovedStickers />);
    await press("Try again");
    await openCell(0);
    await press("Put it back");
    await press("Put it back", question()!);
    expect(cells()).toHaveLength(1);
    await press("Put it back");
    await press("Put it back", question()!);
    expect(cells()).toHaveLength(0);
    expect(toasts()).toEqual(["The picture no longer exists, so it cannot be put back", "Another admin has already dealt with this sticker"]);
  });
});
