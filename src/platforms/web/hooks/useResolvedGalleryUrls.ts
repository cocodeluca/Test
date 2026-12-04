import { useEffect, useMemo, useRef, useState } from 'react';
import { releaseGalleryMediaUrl, resolveGalleryMediaUrl } from '../services/galleryMediaStore';
import { GALLERY_SAFE_MODE } from '../utils/gallerySafeMode';

type PropertyGallerySource = {
  id: string;
  imageUrl: string;
  imageUrls?: string[];
  primaryImageIndex?: number;
};

const areUrlListsEqual = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const logGallery = (message: string, details?: Record<string, unknown>) => {
  if (typeof console === 'undefined') {
    return;
  }

  console.debug(`[property-gallery] ${message}`, details ?? {});
};

const normalizeGalleryUrlValue = (value: unknown): string | null => {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }

  if (value && typeof value === 'object') {
    const candidate = value as { url?: unknown; src?: unknown; imageUrl?: unknown };
    return (
      normalizeGalleryUrlValue(candidate.url) ??
      normalizeGalleryUrlValue(candidate.src) ??
      normalizeGalleryUrlValue(candidate.imageUrl)
    );
  }

  return null;
};

export const normalizeGalleryUrls = (urls: unknown[]): string[] => {
  const nextUrls: string[] = [];

  urls.forEach((url, index) => {
    const normalized = normalizeGalleryUrlValue(url);
    if (!normalized) {
      logGallery('invalid image entry skipped', { index });
      return;
    }

    nextUrls.push(normalized);
  });

  if (nextUrls.length === 0 && urls.length > 0) {
    logGallery('malformed gallery data normalized', { inputCount: urls.length });
  }

  return nextUrls;
};

export const useResolvedGalleryUrls = (urls: string[], preservePositions = false) => {
  const urlsKey = urls.join('\u0001');
  const normalizedUrls = useMemo(() => normalizeGalleryUrls(urls), [urlsKey]);
  const [resolvedUrls, setResolvedUrls] = useState<string[]>(GALLERY_SAFE_MODE ? [] : normalizedUrls);
  const resolvedUrlsRef = useRef(resolvedUrls);

  useEffect(() => {
    resolvedUrlsRef.current = resolvedUrls;
  }, [resolvedUrls]);

  useEffect(() => {
    if (GALLERY_SAFE_MODE) {
      if (!areUrlListsEqual(resolvedUrlsRef.current, [])) {
        setResolvedUrls([]);
      }
      return;
    }

    let cancelled = false;

    const run = async () => {
      const nextUrls = await Promise.all(
        normalizedUrls.map(async (url) => {
          try {
            return await resolveGalleryMediaUrl(url);
          } catch {
            return '';
          }
        })
      );

      if (!cancelled) {
        const normalizedNextUrls = preservePositions
          ? nextUrls.map((url) => (typeof url === 'string' ? url.trim() : ''))
          : nextUrls.filter((url): url is string => typeof url === 'string' && url.trim().length > 0);

        if (!areUrlListsEqual(resolvedUrlsRef.current, normalizedNextUrls)) {
          if (typeof console !== 'undefined') {
            console.debug('[gallery-refs] resolved', {
              requested: normalizedUrls.length,
              resolved: normalizedNextUrls.length,
            });
          }

          setResolvedUrls(normalizedNextUrls);
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      normalizedUrls.forEach(releaseGalleryMediaUrl);
    };
  }, [normalizedUrls, preservePositions]);

  return resolvedUrls;
};

export const useResolvedPropertyPrimaryImageUrls = (properties: PropertyGallerySource[]) => {
  const galleryRefsByPropertyId = useMemo(
    () => properties.map((property) => ({
      id: property.id,
      refs: normalizeGalleryUrls(
        Array.isArray(property.imageUrls) && property.imageUrls.length > 0
          ? property.imageUrls
          : property.imageUrl
            ? [property.imageUrl]
            : []
      ),
      primaryImageIndex: property.primaryImageIndex,
    })),
    [properties]
  );
  const resolvedGalleryUrls = useResolvedGalleryUrls(
    galleryRefsByPropertyId.flatMap(({ refs }) => refs),
    true
  );

  return useMemo(() => {
    const primaryImageUrls = new Map<string, string>();
    let resolvedOffset = 0;

    galleryRefsByPropertyId.forEach(({ id, refs, primaryImageIndex }) => {
      const resolvedUrls = resolvedGalleryUrls
        .slice(resolvedOffset, resolvedOffset + refs.length)
        .filter((url) => url.length > 0);
      resolvedOffset += refs.length;
      const selectedIndex = primaryImageIndex === undefined ? -1 : primaryImageIndex;
      primaryImageUrls.set(id, resolvedUrls[selectedIndex] || resolvedUrls[0] || '');
    });

    return primaryImageUrls;
  }, [galleryRefsByPropertyId, resolvedGalleryUrls]);
};
