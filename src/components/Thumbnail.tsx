import { AudioLines, Film, Image as ImageIcon, ImageOff } from "lucide-react";
import { useCallback, useState, useSyncExternalStore } from "react";

import { ThumbnailCache } from "../lib/thumbnailCache";
import { api } from "../lib/api";
import type { Asset } from "../types";

const reads = Math.max(2, Math.min(6, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
const thumbnails = new ThumbnailCache(reads);

export function useThumbnail(asset: Asset, workspaceId: string) {
  const { id, thumbnailAvailable, updatedAtMs } = asset;
  const key = thumbnailAvailable ? JSON.stringify([workspaceId, id, updatedAtMs]) : "";
  const subscribe = useCallback((notify: () => void) => key
    ? thumbnails.watch(key, () => api.readThumbnail(id, workspaceId), notify)
    : () => {}, [id, key, workspaceId]);
  const url = useSyncExternalStore(subscribe, () => key ? thumbnails.peek(key) : null);
  const [failed, setFailed] = useState<string | null>(null);
  return {
    url,
    loading: url === undefined,
    failed: url === null || (url !== undefined && failed === url),
    markFailed: () => setFailed(url ?? null),
  };
}

interface ThumbnailProps {
  asset: Asset;
  workspaceId: string;
  alt?: string;
  className?: string;
}

export function Thumbnail({
  asset,
  workspaceId,
  alt = "",
  className = "",
}: ThumbnailProps) {
  const { url, loading, failed, markFailed } = useThumbnail(asset, workspaceId);
  if (!asset.thumbnailAvailable || failed || (!url && !loading)) {
    const PlaceholderIcon = asset.status === "missing"
      ? ImageOff
      : asset.mediaType === "audio"
        ? AudioLines
        : asset.mediaType === "photo"
          ? ImageIcon
          : Film;
    return (
      <div
        className={`thumbnail-placeholder media-placeholder media-${asset.mediaType} ${className}`}
        aria-hidden="true"
      >
        <PlaceholderIcon size={22} />
      </div>
    );
  }
  if (!url) {
    return (
      <div className={`thumbnail-placeholder is-loading ${className}`} aria-hidden="true">
        <span className="skeleton-line" />
      </div>
    );
  }
  return (
    <img
      className={`thumbnail-image ${className}`}
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={markFailed}
    />
  );
}
