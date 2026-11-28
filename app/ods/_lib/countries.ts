import { COUNTRY_NAMES } from '@/lib/format';

/** Sorted ISO code + English country name options without pulling the zod request-schema bundle. */
export const COUNTRY_OPTIONS: [string, string][] = Object.entries(COUNTRY_NAMES).sort((a, b) => a[1].localeCompare(b[1]));
