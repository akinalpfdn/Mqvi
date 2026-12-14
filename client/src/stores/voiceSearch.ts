import * as api from "../api/voiceMessages";
import type { VoiceMessage } from "../types";
import { useVoiceMessageStore } from "./voiceMessageStore";

type SearchHit = Pick<VoiceMessage, "id" | "user_id" | "content" | "created_at" | "author">;
type SearchPage = { before: string; messages: SearchHit[] };

function toSearchHit({ id, user_id, content, created_at, author }: SearchHit): SearchHit {
  return { id, user_id, content, created_at, author };
}

const MAX_PAGES = 10;
const MAX_HITS = 250;

/** One open search. Retain only lightweight rows, scoped to the current room and history. */
export function createVoiceSearch(channelId: string, matches: (message: SearchHit, term: string) => boolean) {
  const pages = new Map<string, SearchPage>();
  let result: { term: string; hits: SearchHit[]; count: number } | undefined;
  const initial = useVoiceMessageStore.getState();
  const history = initial.messagesByChannel[channelId];
  const identity = initial.sessions[channelId]?.identity;
  function valid() {
    const state = useVoiceMessageStore.getState();
    return state.sessions[channelId]?.identity === identity && state.messagesByChannel[channelId] === history;
  }

  return async (query: string, limit: number, offset: number, signal: AbortSignal) => {
    if (!valid() || signal.aborted) return null;
    const term = query.toLowerCase();
    if (result?.term === term && (result.count <= MAX_HITS || offset + limit <= MAX_HITS)) {
      return { messages: result.hits.slice(offset, offset + limit), total_count: result.count };
    }
    const page = await searchVoiceHistory(channelId, (message) => matches(message, term), limit, offset, signal, pages);
    if (!page || signal.aborted || !valid()) return null;
    result = { term, hits: page.first, count: page.total_count };
    return { messages: page.messages, total_count: page.total_count };
  };
}

async function searchVoiceHistory(
  channelId: string, matches: (message: SearchHit) => boolean,
  limit: number, offset: number, signal: AbortSignal, pages: Map<string, SearchPage>,
) {
  const { sessions, messagesByChannel } = useVoiceMessageStore.getState();
  const session = sessions[channelId];
  if (!session?.ready || signal.aborted) return null;
  const hits: SearchHit[] = [];
  const first: SearchHit[] = [];
  let count = 0;
  function scan(batch: SearchHit[]) {
    for (let i = batch.length - 1; i >= 0; i--) {
      const item = batch[i];
      if (!matches(item)) continue;
      const index = count++;
      const requested = index >= offset && hits.length < limit;
      if (!requested && index >= MAX_HITS) continue;
      const hit = toSearchHit(item);
      if (index < MAX_HITS) first.push(hit);
      if (requested) hits.push(hit);
    }
  }
  scan(messagesByChannel[channelId] ?? []);
  let before = session.before;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const room = session.identity.signal;
  room.addEventListener("abort", abort);
  signal.addEventListener("abort", abort);
  try {
    const visited = new Set<string>();
    while (before && !controller.signal.aborted) {
      if (visited.has(before)) return null;
      visited.add(before);
      let batch = pages.get(before);
      if (!batch) {
        const res = await api.listVoiceMessages(channelId, before, controller.signal);
        const page = res.data;
        if (!res.success || !page || Array.isArray(page) || page.session_id !== session.sessionId ||
          page.before === before || controller.signal.aborted) return null;
        batch = { before: page.before, messages: page.messages.map(toSearchHit) };
        // Keep the first ten history pages for pagination and refinements in this open search.
        if (pages.size < MAX_PAGES) pages.set(before, batch);
      }
      scan(batch.messages);
      before = batch.before;
    }
    return controller.signal.aborted ? null : { messages: hits, total_count: count, first };
  } finally {
    room.removeEventListener("abort", abort);
    signal.removeEventListener("abort", abort);
  }
}
