const timeFmt = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const fullFmt = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const dayFmt = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: 'long',
  day: 'numeric',
  weekday: 'short',
});

const dayKeyFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function formatJst(ts) {
  return timeFmt.format(new Date(ts));
}

export function formatJstFull(ts) {
  return `${fullFmt.format(new Date(ts))} JST`;
}

export function jstDateKey(ts) {
  return dayKeyFmt.format(new Date(ts));
}

export function jstDateLabel(ts) {
  return dayFmt.format(new Date(ts));
}

export function displayName(user) {
  const nick = user?.nickname?.trim();
  return nick || user?.username || '';
}

export function clip(text, max) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max)}…`;
}
