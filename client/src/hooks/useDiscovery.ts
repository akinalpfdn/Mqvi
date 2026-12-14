import { useEffect, useState } from "react";
import { listPublicServers, type PublicServerListItem, type PublicServerListPage } from "../api/discovery";

const DISCOVERY_PAGE_SIZE = 24;
const FEATURED_LIMIT = 12;

/**
 * useDiscovery — data layer for the public server directory. Owns the category/search/page filters
 * and fetches the main list plus a "featured" strip (only on the unfiltered home view). Search is
 * debounced to spare the FTS endpoint.
 */
export function useDiscovery() {
  const [category, setCategory] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const [attempt, setAttempt] = useState(0);
  const queryKey = JSON.stringify([search, category, page, attempt]);
  const [result, setResult] = useState<{ key: string; data?: PublicServerListPage }>();
  const [featured, setFeatured] = useState<PublicServerListItem[]>([]);

  // Debounce the search box → the actual query; reset to page 1 on a new search.
  useEffect(() => {
    if (search === searchInput.trim()) return;
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [searchInput, search]);

  // Main list. On the unfiltered home view the featured strip already shows featured servers,
  // so exclude them here to avoid showing the same server twice.
  useEffect(() => {
    let cancelled = false;
    const excludeFeatured = !category && !search;
    listPublicServers({ q: search, category, page, limit: DISCOVERY_PAGE_SIZE, excludeFeatured }).then((res) => {
      if (!cancelled) setResult({ key: queryKey, data: res.success ? res.data : undefined });
    });
    return () => {
      cancelled = true;
    };
  }, [search, category, page, queryKey]);

  // Featured strip — only on the unfiltered home view.
  const showFeatured = !category && !search;
  useEffect(() => {
    if (!showFeatured) return;
    let cancelled = false;
    listPublicServers({ featured: true, limit: FEATURED_LIMIT }).then((res) => {
      if (cancelled) return;
      setFeatured(res.success ? res.data?.items ?? [] : []);
    });
    return () => {
      cancelled = true;
    };
  }, [showFeatured, attempt]);

  // A pending filter must never show results for the previous category.
  const current = result?.key === queryKey ? result : undefined;
  const total = current?.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / DISCOVERY_PAGE_SIZE));

  return {
    category,
    setCategory: (value: string) => { setCategory(value); setPage(1); },
    queryKey,
    failed: !!current && !current.data,
    retry: () => setAttempt((n) => n + 1),
    searchInput,
    setSearchInput,
    page,
    setPage,
    totalPages,
    items: current?.data?.items ?? [],
    featured,
    total,
    loading: !current,
    showFeatured,
  };
}
