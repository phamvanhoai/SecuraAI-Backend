// Timestamps are stored and exchanged as UTC instants. Convert them to the
// Vietnam business time zone only when producing human-readable output.
export const VIETNAM_TIME_ZONE = 'Asia/Ho_Chi_Minh';

export function formatVietnamDate(value: Date | string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: VIETNAM_TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(value));
}

export function formatVietnamDateTime(value: Date | string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: VIETNAM_TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(value));
}
