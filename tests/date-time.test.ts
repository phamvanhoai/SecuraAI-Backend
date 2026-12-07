import { describe, expect, it } from 'vitest';
import { formatVietnamDate, formatVietnamDateTime } from '../src/common/utils/date-time.js';

describe('Vietnam display time formatting', () => {
  it('converts a UTC timestamp to the UTC+7 calendar date and time', () => {
    const timestamp = new Date('2026-12-06T18:30:45.000Z');

    expect(formatVietnamDate(timestamp)).toBe('07/12/2026');
    expect(formatVietnamDateTime(timestamp)).toBe('07/12/2026, 01:30:45');
  });
});
