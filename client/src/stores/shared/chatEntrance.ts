// Only a real tab expansion hides a mounted chat. The animation owns the
// lifetime, so reduced motion and ordinary tab changes need no timer.
const entrances = new Map<string, Set<() => void>>();

export function isChatEntering(id: string) {
  return entrances.has(id);
}

export function beginChatEntrance(id: string) {
  const readers = new Set<() => void>();
  entrances.set(id, readers);
  return () => {
    if (entrances.get(id) !== readers) return;
    entrances.delete(id);
    // Cancellation may run inside the same commit that removes the chat.
    // Let its layout cleanup detach before waking any surviving reader.
    queueMicrotask(() => {
      if (!entrances.has(id)) readers.forEach((read) => read());
    });
  };
}

export function whenChatVisible(id: string, read: () => void) {
  const readers = entrances.get(id);
  if (!readers) {
    read();
    return;
  }
  readers.add(read);
  return () => { readers.delete(read); };
}
