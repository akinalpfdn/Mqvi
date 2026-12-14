/** LinkPreviewCard — Open Graph preview card for URLs in messages. Session-cached. */

import { useState, useEffect } from "react";
import { getLinkPreview } from "../../api/linkPreview";
import type { LinkPreview } from "../../types";

/** Session-level cache — cleared on page reload */
const previewCache = new Map<string, LinkPreview | null>();

/** Deduplicates concurrent fetches for the same URL */
const pendingFetches = new Map<string, Promise<LinkPreview | null>>();

type LinkPreviewCardProps = {
  url: string;
};

function LinkPreviewCard({ url }: LinkPreviewCardProps) {
  return <Preview key={url} url={url} />;
}

function Preview({ url }: LinkPreviewCardProps) {
  const [preview, setPreview] = useState<LinkPreview | null>(() => previewCache.get(url) ?? null);

  useEffect(() => {
    if (previewCache.has(url)) return;
    let cancelled = false;
    let pending = pendingFetches.get(url);
    if (!pending) {
      pending = getLinkPreview(url)
        .then((res) => {
          const data = res.success && res.data ? res.data : null;
          previewCache.set(url, data);
          return data;
        })
        .catch(() => null)
        .finally(() => pendingFetches.delete(url));
      pendingFetches.set(url, pending);
    }
    pending.then((data) => {
      if (!cancelled) setPreview(data);
    });
    return () => { cancelled = true; };
  }, [url]);

  if (!preview) return null;

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="link-preview"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Left accent bar */}
      <span className="link-preview-accent" />

      <span className="link-preview-body">
        {/* Site name + favicon */}
        {preview.site_name && (
          <span className="link-preview-site">
            {preview.favicon_url && (
              <img
                src={preview.favicon_url}
                alt=""
                className="link-preview-favicon"
                loading="lazy"
                onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
              />
            )}
            {preview.site_name}
          </span>
        )}

        {/* Title */}
        {preview.title && (
          <span className="link-preview-title">{preview.title}</span>
        )}

        {/* Description */}
        {preview.description && (
          <span className="link-preview-desc">{preview.description}</span>
        )}

        {/* OG Image */}
        {preview.image_url && (
          <img
            src={preview.image_url}
            alt={preview.title ?? ""}
            className="link-preview-img"
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
          />
        )}
      </span>
    </a>
  );
}

export default LinkPreviewCard;
