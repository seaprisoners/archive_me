const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

export const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

export const formatTime = (ms) => timeFormat.format(ms);

export const formatDay = (ms) => dayFormat.format(ms);

export function formatTimestamp(ms) {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  if (sameDay(ms, Date.now())) return `Today at ${formatTime(ms)}`;
  if (sameDay(ms, yesterday)) return `Yesterday at ${formatTime(ms)}`;
  return `${dateFormat.format(ms)} ${formatTime(ms)}`;
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}`;
}
