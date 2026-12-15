import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiClient, clearTokens, ensureFreshToken, getAccessToken, getRefreshToken, setTokens } from "./client";

const request = vi.fn();
const sid = "0123456789abcdef";
const other = "fedcba9876543210";
const jwt = (user_id: string, session: string, seconds = 900) => {
  const payload = { user_id, sid: session, exp: Math.floor(Date.now() / 1000) + seconds };
  return "header." + btoa(JSON.stringify(payload)) + ".sig";
};
const rejected = () => Response.json({ success: false }, { status: 401 });
const ok = () => Response.json({ success: true });
const rotated = (id = sid) => Response.json({ success: true, data: {
  access_token: jwt("a", id, 600), refresh_token: id + ".next", file_token: "file",
} });

beforeEach(() => {
  localStorage.clear();
  setTokens(jwt("a", sid, -30), sid + ".old", "old-file");
  vi.stubGlobal("fetch", request.mockReset());
});
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

it.each(["first request", "refresh", "response body", "lost reply", "late rejection"])(
  "uses a sibling tab's rotation during %s without overwriting it", async (stage) => {
    const access = jwt("a", sid);
    const rotate = () => setTokens(access, sid + ".next", "new-file");
    request.mockImplementationOnce(() => {
      if (stage === "first request") rotate();
      return rejected();
    });
    if (stage !== "first request") request.mockImplementationOnce(() => {
      const response = rotated();
      if (stage === "response body") {
        const read = response.json.bind(response);
        response.json = () => { rotate(); return read(); };
      } else rotate();
      if (stage === "lost reply") throw new TypeError("offline");
      return stage === "late rejection" ? rejected() : response;
    });
    request.mockResolvedValueOnce(ok());

    expect((await apiClient("/messages", { method: "POST" })).success).toBe(true);
    expect(request).toHaveBeenCalledTimes(stage === "first request" ? 2 : 3);
    expect(request.mock.calls.at(-1)?.[1].headers.Authorization).toBe("Bearer " + access);
    expect(getAccessToken()).toBe(access);
    expect(localStorage.getItem("file_token")).toBe("new-file");
  },
);

it.each([
  ["different login", jwt("a", other), other],
  ["different user", jwt("b", sid), sid],
  ["missing session", jwt("a", ""), sid],
  ["partial write", jwt("a", sid), other],
  ["expired", jwt("a", sid, -10), sid],
  ["sign-out", "", ""],
])("does not replay a pending mutation after %s before the first 401", async (_, access, id) => {
  request.mockImplementationOnce(() => {
    if (access) setTokens(access, id + ".other", "file");
    else clearTokens();
    return rejected();
  });
  await apiClient("/messages", { method: "POST" });
  expect(request).toHaveBeenCalledOnce();
  expect(getRefreshToken()).toBe(access ? id + ".other" : null);
});

it("does not refresh a different session while the web credentials are partially written", async () => {
  request.mockImplementationOnce(() => {
    localStorage.setItem("refresh_token", other + ".new");
    return rejected();
  });
  await apiClient("/messages", { method: "POST" });
  expect(request).toHaveBeenCalledOnce();
});

it("does not resend a cancelled request when another tab won the refresh", async () => {
  request.mockResolvedValueOnce(rejected()).mockImplementationOnce(() => {
    setTokens(jwt("a", sid), sid + ".next", "file");
    return rotated();
  });
  await apiClient("/messages", { method: "POST", canRetry: () => false });
  expect(request).toHaveBeenCalledTimes(2);
});

it("shares a refresh across WebSocket callers and accepts the sibling tab's live token", async () => {
  const access = jwt("a", sid);
  request.mockImplementationOnce(async () => {
    await Promise.resolve();
    setTokens(access, sid + ".next", "file");
    return rotated();
  });
  expect(await Promise.all([ensureFreshToken(), ensureFreshToken()])).toEqual([access, access]);
  expect(request).toHaveBeenCalledOnce();
});

it("leaves a new login independent of the previous session's in-flight refresh", async () => {
  let finish!: (result: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  request.mockReturnValueOnce(pending).mockResolvedValueOnce(rotated(other));
  const stale = ensureFreshToken();
  setTokens(jwt("a", other, -1), other + ".old", "file");
  const next = ensureFreshToken();
  finish(rejected());
  expect(await stale).toBeNull();
  expect(await next).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});
