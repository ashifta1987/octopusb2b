'use client';

import { useRef, useState, type KeyboardEvent, type TouchEvent } from 'react';
import { cx } from '@octopus/ui/cx';

export type GalleryImage = { url: string; alt: string | null };

/**
 * ODS public product gallery:
 *  - 0 images → null (never renders a broken or fake image placeholder)
 *  - 1 image → main image only (`gallery-main`), no thumbnail strip (`gallery-thumbs`)
 *  - >= 2 images → thumbnail strip (`gallery-thumbs`, 48px mobile / 56px desktop, 8px gap), Arrow/Home/End keyboard + swipe
 */
export function OdsPublicGallery({
  images,
  title,
  mainClassName = 'aspect-square',
}: {
  images: GalleryImage[];
  title: string;
  mainClassName?: string;
}) {
  const list = images.filter((i) => !!i.url);
  const [idx, setIdx] = useState(0);
  const touch = useRef<number | null>(null);
  const thumbs = useRef<(HTMLButtonElement | null)[]>([]);
  if (!list.length) return null;

  const n = list.length;
  const cur = Math.min(idx, n - 1);
  const go = (i: number, focus = false) => {
    const next = (i + n) % n;
    setIdx(next);
    if (focus) thumbs.current[next]?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (n < 2) return;
    const map: Record<string, number> = {
      ArrowRight: cur + 1,
      ArrowDown: cur + 1,
      ArrowLeft: cur - 1,
      ArrowUp: cur - 1,
      Home: 0,
      End: n - 1,
    };
    if (e.key in map) {
      e.preventDefault();
      go(map[e.key], true);
    }
  };
  const onTouchStart = (e: TouchEvent) => {
    touch.current = e.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    if (touch.current == null || n < 2) return;
    const dx = (e.changedTouches[0]?.clientX ?? touch.current) - touch.current;
    touch.current = null;
    if (Math.abs(dx) > 40) go(cur + (dx < 0 ? 1 : -1));
  };
  const img = list[cur];

  return (
    <div className="flex flex-col gap-2" data-testid="product-gallery" onKeyDown={onKey}>
      <div
        className="overflow-hidden rounded-ods-card border border-ods-line bg-ods-surface shadow-ods-card"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        tabIndex={n > 1 ? 0 : undefined}
        aria-roledescription={n > 1 ? 'carousel' : undefined}
        aria-label={n > 1 ? `${title}, image ${cur + 1} of ${n}. Use the arrow keys or swipe for more.` : undefined}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- product media buckets may live outside Next remotePatterns */}
        <img
          src={img.url}
          alt={img.alt || (n > 1 ? `${title} — image ${cur + 1} of ${n}` : title)}
          width={800}
          height={800}
          decoding="async"
          className={cx(mainClassName, 'w-full bg-ods-canvas object-cover select-none')}
          draggable={false}
          data-testid="gallery-main"
        />
      </div>
      {n > 1 ? (
        <ul className="m-0 flex list-none flex-wrap justify-start gap-2 p-0" aria-label="Product images" data-testid="gallery-thumbs">
          {list.map((m, i) => (
            <li key={`${m.url}-${i}`}>
              <button
                type="button"
                ref={(el) => {
                  thumbs.current[i] = el;
                }}
                onClick={() => go(i)}
                aria-current={i === cur ? 'true' : undefined}
                tabIndex={i === cur ? 0 : -1}
                className={cx(
                  'block size-12 overflow-hidden rounded-ods-control border-2 bg-ods-canvas p-0 sm:size-14',
                  i === cur ? 'border-ods-blue ring-1 ring-ods-blue' : 'border-ods-line hover:border-ods-navy',
                )}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- product media buckets */}
                <img
                  src={m.url}
                  alt={`Image ${i + 1} of ${n}`}
                  width={56}
                  height={56}
                  loading="lazy"
                  decoding="async"
                  className="size-full object-cover"
                  draggable={false}
                />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
