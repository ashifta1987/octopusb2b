import { describe, expect, it } from 'vitest';
import {
  buildIlikeContainsPattern,
  buildSourcingPickerHref,
  clampSourcingPickerPage,
  escapeIlikePattern,
  normalizeSourcingSearchQuery,
  parseSourcingPickerPage,
  parseSourcingPickerParams,
  SOURCING_PICKER_MAX_Q_LENGTH,
  SOURCING_PICKER_PAGE_SIZE,
} from '@/lib/dropship-sourcing-picker';

describe('dropship sourcing picker query & pagination helpers', () => {
  it('escapes ILIKE wildcards %, _ and backslash literally', () => {
    expect(escapeIlikePattern('100% pure_cotton\\box')).toBe('100\\% pure\\_cotton\\\\box');
    expect(escapeIlikePattern('%%%___\\\\')).toBe('\\%\\%\\%\\_\\_\\_\\\\\\\\');
    expect(buildIlikeContainsPattern('  50% off_item\\1  ')).toBe('%50\\% off\\_item\\\\1%');
    expect(buildIlikeContainsPattern('   ')).toBeNull();
    expect(buildIlikeContainsPattern(undefined)).toBeNull();
  });

  it('normalizes search queries from scalars and arrays with safe max length', () => {
    expect(normalizeSourcingSearchQuery('  CN-GD-BWJ-F8  ')).toBe('CN-GD-BWJ-F8');
    expect(normalizeSourcingSearchQuery(['  Desk Lamp  ', 'ignored'])).toBe('Desk Lamp');
    expect(normalizeSourcingSearchQuery('')).toBe('');
    expect(normalizeSourcingSearchQuery(null)).toBe('');
    const long = 'a'.repeat(SOURCING_PICKER_MAX_Q_LENGTH + 50);
    expect(normalizeSourcingSearchQuery(long)).toHaveLength(SOURCING_PICKER_MAX_Q_LENGTH);
  });

  it('parses page and offset defensively', () => {
    expect(SOURCING_PICKER_PAGE_SIZE).toBe(25);
    expect(parseSourcingPickerPage(undefined)).toBe(1);
    expect(parseSourcingPickerPage('0')).toBe(1);
    expect(parseSourcingPickerPage('-3')).toBe(1);
    expect(parseSourcingPickerPage('abc')).toBe(1);
    expect(parseSourcingPickerPage('2.5')).toBe(1);
    expect(parseSourcingPickerPage(['3', '9'])).toBe(3);

    expect(parseSourcingPickerParams({ q: '  Aroma  ', page: '2' })).toEqual({
      q: 'Aroma',
      page: 2,
      pageSize: 25,
      offset: 25,
    });
    expect(parseSourcingPickerParams({ q: '  ', page: 'bad' })).toEqual({
      q: '',
      page: 1,
      pageSize: 25,
      offset: 0,
    });
  });

  it('clamps pages and computes Showing x–y of N ranges', () => {
    expect(clampSourcingPickerPage(1, 0)).toEqual({
      page: 1,
      pageSize: 25,
      totalCount: 0,
      totalPages: 1,
      offset: 0,
      from: 0,
      to: 0,
    });
    expect(clampSourcingPickerPage(1, 69)).toEqual({
      page: 1,
      pageSize: 25,
      totalCount: 69,
      totalPages: 3,
      offset: 0,
      from: 1,
      to: 25,
    });
    expect(clampSourcingPickerPage(2, 69)).toEqual({
      page: 2,
      pageSize: 25,
      totalCount: 69,
      totalPages: 3,
      offset: 25,
      from: 26,
      to: 50,
    });
    expect(clampSourcingPickerPage(3, 69)).toEqual({
      page: 3,
      pageSize: 25,
      totalCount: 69,
      totalPages: 3,
      offset: 50,
      from: 51,
      to: 69,
    });
    expect(clampSourcingPickerPage(99, 69)).toEqual({
      page: 3,
      pageSize: 25,
      totalCount: 69,
      totalPages: 3,
      offset: 50,
      from: 51,
      to: 69,
    });
  });

  it('builds URLs preserving q and omitting default page=1', () => {
    expect(buildSourcingPickerHref('/office/dropship/import', {})).toBe('/office/dropship/import');
    expect(buildSourcingPickerHref('/office/dropship/import', { q: '  lamp  ', page: 1 })).toBe(
      '/office/dropship/import?q=lamp',
    );
    expect(
      buildSourcingPickerHref('/office/dropship/import', {
        q: '100% pure',
        page: 2,
        hash: 'sourcing-items-table',
      }),
    ).toBe('/office/dropship/import?q=100%25+pure&page=2#sourcing-items-table');
    expect(
      buildSourcingPickerHref('/office/dropship/import', { page: 3, hash: '#sourcing-items-table' }),
    ).toBe('/office/dropship/import?page=3#sourcing-items-table');
  });
});
