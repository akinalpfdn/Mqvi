import type { E2EEInitStatus } from "../e2eeStore";

/**
 * Whether start-up has decided what this device can read. Until then an encrypted row may only be
 * waiting for its keys; afterwards nothing is gained by holding a refresh or a read mark back.
 * Not the same as holding keys: most devices have none, and an error leaves none usable.
 */
export function isE2EESettled(status: E2EEInitStatus): boolean {
  return status !== "uninitialized" && status !== "initializing";
}
