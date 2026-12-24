/**
 * Keeps ratchet work and the replacement of the device's keys apart.
 *
 * A ratchet operation is load → mutate → save. One that overlaps a recovery restore, or the wipe
 * for another account, would save state derived from the old keys next to the new ones. Peers
 * cannot read what is then sent on that session, and nothing reports it.
 *
 * Operations that already started finish under the old keys; later ones wait for the new keys.
 * The conversation lock (dm-history) is deliberately not part of this: its holder runs ratchet
 * operations, so waiting for it would deadlock.
 */
import * as keyStorage from "./keyStorage";
import { withSessionLock } from "./sessionLock";

/** The operation was prepared for a device whose keys are gone. */
export class KeysReplacedError extends Error {
  constructor() {
    super("The keys of this device were replaced");
    this.name = "KeysReplacedError";
  }
}

const running = new Set<Promise<void>>();
/** Settles, never rejects, when the last requested replacement is over. */
let replacement: Promise<void> | null = null;

function settled(work: Promise<unknown>): Promise<void> {
  return work.then(() => {}, () => {});
}

/** `withSessionLock` for state derived from this device's keys. Leaf-level, like the lock itself. */
export function withRatchetLock<T>(key: string, critical: () => Promise<T>): Promise<T> {
  const run = () => {
    const result = withSessionLock(key, critical);
    const done = settled(result);
    running.add(done);
    void done.then(() => running.delete(done));
    return result;
  };
  return replacement ? replacement.then(run) : run();
}

/**
 * Runs `replace` with no ratchet operation in flight. `replace` must not take a ratchet lock, and
 * must not wait for the network: every encrypt and decrypt is held until it settles.
 */
export function withKeysReplaced<T>(replace: () => Promise<T>): Promise<T> {
  const earlier = replacement;
  const result = (async () => {
    await earlier;
    await Promise.all(running);
    return replace();
  })();
  const over = settled(result);
  replacement = over;
  void over.then(() => {
    if (replacement === over) replacement = null;
  });
  return result;
}

/**
 * Throws unless the stored keys are still those of `deviceId`. Call it inside the lock: a message
 * encrypted as a replaced device opens a session its peer files under the wrong device.
 */
export async function assertDeviceKeys(deviceId: string | null): Promise<void> {
  if ((await keyStorage.getMetadata<string>("deviceId")) !== deviceId) throw new KeysReplacedError();
}
