'use client';

import { SAVED_KEY } from '@/components/store/pools/shared';

function readSaved(): string {
  try {
    return window.localStorage.getItem(SAVED_KEY) ?? '';
  } catch {
    return '';
  }
}

export type SavedPoolEntry = {
  qty: number;
  variant?: string;
  maxUnitPrice?: string;
  rolloverNext?: boolean;
  savedAt: string;
};

export function savedPools(raw: string): Record<string, SavedPoolEntry> {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/** Shared client-only saved pool storage (mirrors components/store/pools/join-form without pulling zod/ConfirmCharge). */
export function writeSaved(code: string, entry: SavedPoolEntry | null) {
  const all = savedPools(readSaved());
  if (entry) all[code] = entry;
  else delete all[code];
  try {
    window.localStorage.setItem(SAVED_KEY, JSON.stringify(all));
  } catch {
    /* storage disabled */
  }
  window.dispatchEvent(new Event('octopus-pools-saved'));
}
