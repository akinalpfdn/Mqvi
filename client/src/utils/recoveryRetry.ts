// Each independent recovery has one bounded schedule. Cancelling a pending
// timer does not replenish the budget. Start a new schedule for a new cause.
const delays = [1000, 3000, 10000, 30000];

export function recoveryRetry() {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    cancel() {
      clearTimeout(timer);
      timer = undefined;
    },
    schedule(run: () => void): boolean {
      if (timer !== undefined) return true;
      if (attempt >= delays.length) return false;
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, delays[attempt++]);
      return true;
    },
  };
}
