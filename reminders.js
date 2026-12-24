import { randomUUID } from 'node:crypto';

export const categories = ['meeting', 'travel', 'hotel', 'personal', 'wake'];

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requiredText(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new HttpError(422, `${label} must be a nonempty string of up to ${maxLength} characters.`);
  }
  return value.trim();
}

export function timeFormatter(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone || /^[+-]/.test(timeZone)) {
    throw new HttpError(422, 'Provide an IANA time zone, such as Asia/Kolkata.');
  }
  try {
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone, calendar: 'iso8601', numberingSystem: 'latn',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  } catch {
    throw new HttpError(422, 'Provide a valid IANA time zone.');
  }
}

export function localTime(formatter, date) {
  return formatter.format(date).replace(' ', 'T');
}

export function resolveLocalTime(value, formatter) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    throw new HttpError(422, 'Use a local date and time in YYYY-MM-DDTHH:mm format.');
  }
  const wall = new Date(value + ':00Z');
  if (!Number.isFinite(+wall) || wall.toISOString().slice(0, 16) !== value) {
    throw new HttpError(422, 'The reminder date or time is invalid.');
  }

  // Sample the offsets on both sides of a possible daylight-saving transition.
  const offsets = new Set([-36, 0, 36].map(hours => {
    const sample = new Date(+wall + hours * 3_600_000);
    return Date.parse(localTime(formatter, sample) + 'Z') - +sample;
  }));
  const matches = [...offsets]
    .map(offset => new Date(+wall - offset))
    .filter(date => localTime(formatter, date).slice(0, 16) === value);
  if (matches.length !== 1) {
    throw new HttpError(422, 'That local time is skipped or repeated by a clock change. Choose another time.');
  }
  return matches[0];
}

const scheduleDays = {
  once: [],
  weekdays: [1, 2, 3, 4, 5],
  weekends: [6, 7],
  allDays: [1, 2, 3, 4, 5, 6, 7],
};
export const schedules = [...Object.keys(scheduleDays), 'custom'];

// Returns the named schedule and its ISO weekdays (Monday = 1 .. Sunday = 7).
export function normalizeSchedule({ schedule = 'once', daysOfWeek }) {
  if (schedule !== 'custom') {
    if (!Object.hasOwn(scheduleDays, schedule)) throw new HttpError(422, 'Choose a valid repeat schedule.');
    return { schedule, daysOfWeek: scheduleDays[schedule] };
  }
  if (!Array.isArray(daysOfWeek) || !daysOfWeek.length ||
      !daysOfWeek.every(day => Number.isInteger(day) && day >= 1 && day <= 7)) {
    throw new HttpError(422, 'Choose the days to repeat on.');
  }
  const days = [...new Set(daysOfWeek)].sort();
  const named = Object.keys(scheduleDays).find(name => String(scheduleDays[name]) === String(days));
  return { schedule: named ?? 'custom', daysOfWeek: days };
}

// Moves a repeating reminder to its first occurrence that can still alert.
export function firstOccurrence(localDateTime, { daysOfWeek, leadMinutes = 0, formatter, now }) {
  if (!daysOfWeek.length) return localDateTime;
  const start = new Date(`${localDateTime}:00Z`);
  if (!Number.isFinite(+start)) return localDateTime;
  const today = new Date(`${localTime(formatter, now).slice(0, 10)}T00:00:00Z`);
  if (start < today) start.setTime(+today + (+start % 86_400_000));
  for (let offset = 0; offset < 15; offset++) {
    const candidate = new Date(+start + offset * 86_400_000);
    if (!daysOfWeek.includes(candidate.getUTCDay() || 7)) continue;
    const local = candidate.toISOString().slice(0, 16);
    try {
      if (+resolveLocalTime(local, formatter) - leadMinutes * 60_000 > +now) return local;
    } catch (error) {
      // A clock change skips or repeats this time on this day, so use the next one.
      if (!(error instanceof HttpError)) throw error;
    }
  }
  return localDateTime;
}

export function makeReminder(input, { formatter, timeZone, source, now }) {
  const title = requiredText(input.title, 'Title', 160);
  const category = input.category ?? 'personal';
  const leadMinutes = input.leadMinutes ?? 0;
  const alertStyle = input.alertStyle ?? 'voiceAlarm';
  const items = input.items ?? [];
  if (!categories.includes(category) || !['voiceAlarm', 'notification'].includes(alertStyle) ||
      !Number.isInteger(leadMinutes) || leadMinutes < 0 || leadMinutes > 1440 ||
      !Array.isArray(items) || items.length > 20) {
    throw new HttpError(422, 'Invalid reminder category, alert style, lead time, or checklist.');
  }

  const eventAt = resolveLocalTime(input.localDateTime, formatter);
  const nudgeAt = new Date(+eventAt - leadMinutes * 60_000);
  if (nudgeAt <= now) {
    throw new HttpError(422, 'The alert time must be in the future. Choose a later time or shorten the lead time.');
  }
  const checklist = items.map(item => requiredText(item, 'Checklist item', 160));
  const fallback = checklist.length
    ? `Reminder: ${title}. Checklist: ${checklist.join(', ')}.`
    : `Reminder: ${title}`;
  const proposed = input.spokenText == null
    ? null
    : requiredText(input.spokenText, 'Spoken reminder', 3500);
  const spokenText = proposed && checklist.every(item => proposed.toLowerCase().includes(item.toLowerCase()))
    ? proposed
    : fallback;

  return {
    id: randomUUID(), title, category, eventAt: eventAt.toISOString(),
    nudgeAt: nudgeAt.toISOString(), timeZone, leadMinutes, alertStyle, source,
    status: 'upcoming', note: input.note == null ? null : requiredText(input.note, 'Note', 1000),
    items: checklist.map(label => ({ label, checked: false })),
    spokenText,
  };
}
