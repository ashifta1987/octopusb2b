// ODS T9 · Pure helpers for Warehouse OS screens (Part B). No React, no server imports.
import { money } from '@/lib/format';

export type WhTone = 'success' | 'info' | 'warning' | 'danger' | 'neutral';

export function whToneFromLegacy(tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral' | string | undefined): WhTone {
  if (tone === 'ok') return 'success';
  if (tone === 'warn') return 'warning';
  if (tone === 'bad') return 'danger';
  if (tone === 'info') return 'info';
  return 'neutral';
}

export function gramsOrUnknown(g: number | null | undefined, unknown = 'Not set'): string {
  if (g == null) return unknown;
  return `${Number(g).toLocaleString('en-US')} g`;
}

export function usdOrUnknown(cents: number | null | undefined, unknown = 'Not set'): string {
  if (cents == null) return unknown;
  return money(Number(cents), 'USD');
}

export function volumetricGrams(box: { length_mm: number | null; width_mm: number | null; height_mm: number | null } | null): number | null {
  if (!box || !box.length_mm || !box.width_mm || !box.height_mm) return null;
  return Math.ceil(((box.length_mm / 10) * (box.width_mm / 10) * (box.height_mm / 10)) / 5);
}

export function weightDiff(expectedG: number | null | undefined, measuredG: number | null | undefined): number | null {
  if (expectedG == null || measuredG == null) return null;
  return measuredG - expectedG;
}

export function whKpiSlug(label: string): string {
  return label.toLowerCase().replace(/ /g, '-');
}

export const WH_INVOICE_EMPTY = 'Not issued';
export const WH_RETENTION_UNKNOWN = 'Not set';
