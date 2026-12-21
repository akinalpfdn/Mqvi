import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { RejoinBudget, retryWhileOffline, type TokenOutcome } from "./voiceRejoin";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RejoinBudget", () => {
  it("permits one verified rotation after the network retries run out", () => {
    const budget = new RejoinBudget();
    budget.take();
    budget.take();
    expect(budget.canTryChannel(null)).toBe(false);
    expect(budget.canTryChannel("a")).toBe(true);
    expect(budget.takeChannel("a", "a")).toBe(false);
    expect(budget.takeChannel("a")).toBe(false);
    expect(budget.takeChannel("a", "b")).toBe(true);
    expect(budget.canTryChannel("b")).toBe(false);
    expect(budget.takeChannel("b", "c")).toBe(false);
    budget.connected();
    vi.advanceTimersByTime(60_000);
    expect([budget.take(), budget.take(), budget.takeChannel("b", "c")]).toEqual([true, true, true]);
  });

  it("should allow two rejoins, then refuse", () => {
    const budget = new RejoinBudget();

    expect([budget.take(), budget.take(), budget.take()]).toEqual([true, true, false]);
  });

  // A desktop app left open in one channel all day: before, the third full drop of the session
  // ended the call for good.
  it("should give the rejoins back once a connection has stayed up for a minute", () => {
    const budget = new RejoinBudget();
    budget.take();
    budget.take();

    budget.connected();
    vi.advanceTimersByTime(60_000);

    expect(budget.take()).toBe(true);
  });

  // The cap exists to stop a connect-and-drop loop; a connection that drops within the minute must
  // not refill it.
  it("should keep the rejoins spent when the connection drops within the minute", () => {
    const budget = new RejoinBudget();
    budget.take();
    budget.take();

    budget.connected();
    vi.advanceTimersByTime(30_000);
    budget.disconnected();
    vi.advanceTimersByTime(60_000);

    expect(budget.take()).toBe(false);
  });

  it("should give the rejoins back when the user joins a channel themselves", () => {
    const budget = new RejoinBudget();
    budget.take();
    budget.take();

    budget.joinedByUser();

    expect(budget.take()).toBe(true);
  });
});

function outcomes(...list: Array<TokenOutcome<string>>) {
  const queue = [...list];
  return vi.fn(async () => queue.shift() ?? { failure: "transient" as const });
}

describe("retryWhileOffline", () => {
  const ok = (token: string): TokenOutcome<string> => ({ token });
  const offline: TokenOutcome<string> = { failure: "transient" };

  it("should keep trying through a network outage and return the token when it comes back", async () => {
    const attempt = outcomes(offline, offline, ok("tok"));

    const result = retryWhileOffline({ attempt, deadline: Date.now() + 90_000, shouldStop: () => false });
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(result).resolves.toBe("tok");
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it("should try again at once when the network comes back", async () => {
    const attempt = outcomes(offline, ok("tok"));

    const result = retryWhileOffline({ attempt, deadline: Date.now() + 90_000, shouldStop: () => false });
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);

    await expect(result).resolves.toBe("tok");
  });

  it("should give up at the deadline", async () => {
    const attempt = outcomes();

    const result = retryWhileOffline({ attempt, deadline: Date.now() + 90_000, shouldStop: () => false });
    await vi.advanceTimersByTimeAsync(100_000);

    await expect(result).resolves.toBeNull();
  });

  it("should not retry a refusal", async () => {
    const attempt = outcomes({ failure: "refused" });

    const result = retryWhileOffline({ attempt, deadline: Date.now() + 90_000, shouldStop: () => false });

    await expect(result).resolves.toBeNull();
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("should stop when the user leaves while it waits", async () => {
    const attempt = outcomes(offline, ok("tok"));
    let left = false;

    const result = retryWhileOffline({ attempt, deadline: Date.now() + 90_000, shouldStop: () => left });
    await vi.advanceTimersByTimeAsync(0);
    left = true;
    await vi.advanceTimersByTimeAsync(20_000);

    await expect(result).resolves.toBeNull();
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

it("aborts a stalled request at the remaining deadline, even during shared auth", async () => {
  let aborted = false;
  const done = vi.fn();
  const result = retryWhileOffline({
    attempt: (signal: AbortSignal) => new Promise<TokenOutcome<string>>(() => {
      signal?.addEventListener("abort", () => { aborted = true; });
    }),
    deadline: Date.now() + 700,
    shouldStop: () => false,
  }).then(done);
  await vi.advanceTimersByTimeAsync(700);
  expect(aborted).toBe(true);
  expect(done).toHaveBeenCalledWith(null);
  await result;
});
