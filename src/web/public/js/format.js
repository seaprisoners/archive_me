const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
const SIZE_UNITS = ['B', 'KB', 'MB', 'GB'];

export function sameDay(a, b) {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export function formatTime(ms) {
  return timeFormat.format(ms);
}

export function formatDay(ms) {
  return dayFormat.format(ms);
}

export function formatTimestamp(ms) {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  if (sameDay(ms, Date.now())) {
    return `Today at ${formatTime(ms)}`;
  }
  if (sameDay(ms, yesterday)) {
    return `Yesterday at ${formatTime(ms)}`;
  }
  return `${dateFormat.format(ms)} ${formatTime(ms)}`;
}

export function formatSize(bytes) {
  if (!Number.isFinite(bytes)) {
    return '';
  }
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < SIZE_UNITS.length - 1) {
    size = size / 1024;
    unit = unit + 1;
  }
  if (unit === 0) {
    return `${size} ${SIZE_UNITS[unit]}`;
  }
  return `${size.toFixed(2)} ${SIZE_UNITS[unit]}`;
}
