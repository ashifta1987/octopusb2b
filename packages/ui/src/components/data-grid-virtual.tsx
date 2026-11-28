'use client';

import { useLayoutEffect, type MutableRefObject, type ReactNode, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

export type VirtualGridBodyProps = {
  count: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  rowH: RefObject<number>;
  colCount: number;
  density: 'compact' | 'comfortable' | null;
  scrollToRef: MutableRefObject<((index: number) => void) | null>;
  renderRow: (index: number) => ReactNode;
};

/** Virtualised tbody rows loaded dynamically only when `pageRows.length > virtualizeAbove`. */
export function VirtualGridBody({ count, scrollRef, rowH, colCount, density, scrollToRef, renderRow }: VirtualGridBodyProps) {
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns functions that read live scroll state
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowH.current,
    overscan: 12,
    initialRect: { width: 1200, height: 520 },
  });

  useLayoutEffect(() => {
    scrollToRef.current = (i: number) => virtualizer.scrollToIndex(i, { align: 'auto' });
    return () => {
      scrollToRef.current = null;
    };
  }, [scrollToRef, virtualizer]);

  useLayoutEffect(() => {
    virtualizer.measure();
  }, [density, count, virtualizer]);

  const vItems = virtualizer.getVirtualItems();
  const padTop = vItems.length ? vItems[0].start : 0;
  const padBottom = vItems.length ? virtualizer.getTotalSize() - vItems[vItems.length - 1].end : 0;

  return (
    <>
      {padTop > 0 ? (
        <tr aria-hidden="true">
          <td colSpan={colCount} style={{ height: padTop, padding: 0, border: 0 }} />
        </tr>
      ) : null}
      {vItems.map((v) => renderRow(v.index))}
      {padBottom > 0 ? (
        <tr aria-hidden="true">
          <td colSpan={colCount} style={{ height: padBottom, padding: 0, border: 0 }} />
        </tr>
      ) : null}
    </>
  );
}
