// Lets voiceStore and authStore end the p2p call without importing it (that would be a cycle).

type P2PCallControl = {
  /** Any call that owns, or is about to own, the microphone and the audio session. */
  hasLiveMedia(): boolean;
  acceptedId(): string | undefined;
  /** Any call at all, ringing included. */
  hasCall(): boolean;
  ready(): Promise<void>;
  end(): void | Promise<boolean>;
  /** Hangs up what this app is in; an incoming call it never answered is only dropped here. */
  leave(): void;
};

let control: P2PCallControl | null = null;

export function registerP2PCallControl(c: P2PCallControl): void {
  control = c;
}

/**
 * Channel voice and a p2p call cannot share the iOS audio session. A ringing call counts too: it
 * takes the session the moment the other side answers, with nothing left to stop it.
 */
export async function endP2PCallForVoice(): Promise<boolean> {
  await control?.ready();
  return !control?.hasLiveMedia() || (await control.end()) !== false;
}

/** Signing out must not leave a call running with no screen to end it from. */
export function endP2PCallForLogout(): void {
  if (control?.hasCall()) control.leave();
}

// The server releases the channel reservation before broadcasting call_end.
// HTTP can overtake the websocket, including when joining just after hangup.
let pendingEnd: { id: string; done: Promise<void>; finish: () => void } | null = null;

export function trackCallEnd(id: string): void {
  pendingEnd?.finish();
  let resolve!: () => void;
  const done = new Promise<void>((r) => { resolve = r; });
  const finish = () => {
    clearTimeout(timer);
    if (pendingEnd?.done === done) pendingEnd = null;
    resolve();
  };
  const timer = setTimeout(finish, 2000);
  pendingEnd = { id, done, finish };
}

export function confirmCallEnd(id: string): void {
  if (pendingEnd?.id === id) pendingEnd.finish();
}

export async function releaseCallReservation(checkEntry: () => Promise<boolean>): Promise<boolean> {
  const owner = control;
  const id = owner?.acceptedId();
  if (owner && id) {
    if (!await checkEntry() || control !== owner || owner.acceptedId() !== id) return false;
    await owner.end();
  }
  await pendingEnd?.done;
  return true;
}
