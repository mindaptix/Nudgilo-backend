import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createCallSignaling } from './calls.js';
import { parseRepeat, readCommand } from './commands.js';
import { createOpenAI } from './openai.js';
import {
  firstOccurrence, HttpError, localTime, makeReminder, normalizeSchedule, requiredText, resolveLocalTime, timeFormatter,
} from './reminders.js';
import { openStore } from './store.js';

const api = '/api/v1';
const supportPage = readFileSync(new URL('./public/support.html', import.meta.url));
const privacyPage = readFileSync(new URL('./public/privacy.html', import.meta.url));
const callPage = readFileSync(new URL('./public/call.html', import.meta.url));
const publicPages = new Map([
  ['/support', supportPage],
  ['/support/', supportPage],
  ['/privacy', privacyPage],
  ['/privacy/', privacyPage],
]);
const audioFormats = new Map([
  ['audio/mp4', 'm4a'],
  ['audio/x-m4a', 'm4a'],
  ['audio/mpeg', 'mp3'],
  ['audio/wav', 'wav'],
  ['audio/webm', 'webm'],
  ['audio/ogg', 'ogg'],
]);
const digest = value => createHash('sha256').update(value).digest();
const mediaType = request => request.headers['content-type']?.split(';')[0].trim().toLowerCase();

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function object(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(422, 'Expected an object.');
  }
  return value;
}

async function readJson(request) {
  if (mediaType(request) !== 'application/json') {
    throw new HttpError(415, 'Send an application/json request.');
  }
  const bytes = await readBody(request, 64 * 1024);
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
  return object(value);
}

function schedule(input, timeZone, source, now) {
  return makeReminder(object(input), { formatter: timeFormatter(timeZone), timeZone, source, now });
}

// Handle explicit one-off times without relying on a provider-generated draft.
function parseExplicitReminder(command, formatter, now) {
  const dayFirst = /^set (?:a )?reminder for (?<day>today|tomorrow)(?: at)? (?<hour>1[0-2]|[1-9]):(?<minutes>[0-5][0-9])\s*(?<period>[ap])\.?m\.? for (?<task>[\p{L}\p{M} ]{1,160})$/iu;
  const timeFirst = /^set (?:a )?reminder (?:of |for |at )?(?<hour>1[0-2]|[1-9]):(?<minutes>[0-5][0-9])\s*(?<period>[ap])\.?m\.? for (?<task>[\p{L}\p{M} ]{1,160}?) (?:for )?(?<day>today|tomorrow)$/iu;
  const conversational = /^remind me to (?<task>[\p{L}\p{M} ]{1,160}?) (?<day>today|tomorrow) at (?<hour>1[0-2]|[1-9])(?::(?<minutes>[0-5][0-9]))?\s*(?<period>[ap])\.?m\.?$/iu;
  const match = dayFirst.exec(command) ?? timeFirst.exec(command) ?? conversational.exec(command);
  if (!match) return null;
  const { day, hour, minutes = '00', period, task } = match.groups;
  const title = task.trim();
  if (!title || /\b(?:at|before|after|every|daily|weekly|weekdays?|weekends?|roz|rozana|har|tomorrow|today|am|pm|o'clock)\b/i.test(title)) return null;

  const date = new Date(localTime(formatter, now).slice(0, 10) + 'T00:00:00Z');
  if (day.toLowerCase() === 'tomorrow') date.setUTCDate(date.getUTCDate() + 1);
  const hours = String(Number(hour) % 12 + (period.toLowerCase() === 'p' ? 12 : 0)).padStart(2, '0');
  const localDateTime = `${date.toISOString().slice(0, 10)}T${hours}:${minutes}`;
  if (resolveLocalTime(localDateTime, formatter) <= now) {
    return { clarification: 'That time has already passed. What day and time should I remind you?', reminders: [] };
  }
  return { clarification: null, reminders: [{ title, localDateTime }] };
}

function changeStatus(reminder, input, now) {
  const { status, snoozeMinutes } = input;
  if (!['upcoming', 'done', 'acknowledged', 'snoozed', 'missed'].includes(status)) {
    throw new HttpError(422, 'Choose upcoming, done, acknowledged, snoozed, or missed.');
  }
  if (status === 'upcoming') {
    const nudgeAt = new Date(Date.parse(reminder.eventAt) - reminder.leadMinutes * 60_000).toISOString();
    return { ...reminder, status, nudgeAt, snoozedUntil: null };
  }
  if (status !== 'snoozed') return { ...reminder, status };
  if (!Number.isInteger(snoozeMinutes) || snoozeMinutes < 1 || snoozeMinutes > 1440) {
    throw new HttpError(422, 'Snooze must be between 1 and 1440 minutes.');
  }
  const nudgeAt = new Date(+now + snoozeMinutes * 60_000).toISOString();
  return { ...reminder, status, nudgeAt, snoozedUntil: nudgeAt };
}

export function createApp({ store, token, ai = createOpenAI(), clock = () => new Date(), calls = createCallSignaling() }) {
  const expectedToken = token ? digest(`Bearer ${token}`) : null;
  const pendingAudio = new Map();

  function callUrls(request, roomId) {
    const proto = request.headers['x-forwarded-proto']?.split(',')[0].trim() || 'http';
    const host = request.headers.host || 'localhost';
    const wsProto = proto === 'https' ? 'wss' : 'ws';
    return {
      callUrl: `${proto}://${host}/call/${roomId}`,
      wsUrl: `${wsProto}://${host}/ws/call/${roomId}`,
    };
  }

  function audioFor(accountId, reminder) {
    const { id, spokenText } = reminder;
    const saved = store.audio(accountId, id);
    if (saved) return saved;
    if (!pendingAudio.has(id)) {
      const generation = (async () => {
        const audio = await ai.speak(spokenText);
        if (!store.saveAudio(accountId, id, audio)) throw new HttpError(404, 'Reminder not found.');
        return audio;
      })().finally(() => pendingAudio.delete(id));
      pendingAudio.set(id, generation);
    }
    return pendingAudio.get(id);
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const method = request.method;
    try {
      const url = new URL(request.url, 'http://localhost');
      const path = url.pathname;
      const page = publicPages.get(path)
        ?? ((path === '/call' || /^\/call\/[A-Za-z0-9_-]{4,64}\/?$/.test(path)) ? callPage : null);
      if (page && (method === 'GET' || method === 'HEAD')) {
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': page.length,
        });
        return response.end(method === 'HEAD' ? undefined : page);
      }
      if (method === 'GET' && path === `${api}/health`) return json(response, 200, { ok: true });
      if (method === 'POST' && path === `${api}/auth/sign-up`) {
        return json(response, 201, await store.accounts.register(await readJson(request)));
      }
      if (method === 'POST' && path === `${api}/auth/sign-in`) {
        return json(response, 200, await store.accounts.signIn(await readJson(request)));
      }
      if (method === 'POST' && path === `${api}/auth/sign-out`) {
        const { token: sessionToken } = await readJson(request);
        if (typeof sessionToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(sessionToken)) {
          throw new HttpError(422, 'A session token is required.');
        }
        store.accounts.signOut(sessionToken);
        response.writeHead(204);
        return response.end();
      }

      if (method === 'POST' && path === `${api}/auth/delete-account`) {
        await store.accounts.remove(await readJson(request));
        response.writeHead(204);
        return response.end();
      }

      const authorization = request.headers.authorization ?? '';
      const session = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization);
      const accountId = session ? store.accounts.accountIdForToken(session[1]) : null;
      const reminderPath = path === `${api}/reminders` || path.startsWith(`${api}/reminders/`);
      if (reminderPath ? !accountId :
          expectedToken && !accountId && !timingSafeEqual(digest(authorization), expectedToken)) {
        response.setHeader('WWW-Authenticate', 'Bearer');
        throw new HttpError(401, 'A valid bearer token is required.');
      }

      if (method === 'GET' && (path === `${api}/reminders` || path === `${api}/reminders/due`)) {
        const dueAt = path.endsWith('/due') ? clock().toISOString() : undefined;
        return json(response, 200, { reminders: store.list(accountId, dueAt) });
      }

      if (method === 'POST' && path === `${api}/reminders`) {
        const input = await readJson(request);
        const entries = input.reminders ?? [input];
        const source = input.source ?? 'manual';
        if (!Array.isArray(entries) || entries.length < 1 || entries.length > 10 ||
            !['manual', 'voice'].includes(source)) {
          throw new HttpError(422, 'Provide 1 to 10 reminders and a manual or voice source.');
        }
        const now = clock();
        const reminders = entries.map(entry => schedule(entry, input.timeZone, source, now));
        store.insertAll(accountId, reminders);
        return json(response, 201, { reminders });
      }

      if (method === 'POST' && path === `${api}/voice/parse`) {
        const input = await readJson(request);
        const command = requiredText(input.command, 'Command', 2000);
        const formatter = timeFormatter(input.timeZone);
        const repeat = input.supportsRepeat === true;
        const parsedAt = clock();
        const nowLocal = localTime(formatter, parsedAt);
        const known = readCommand(command);
        const result = parseExplicitReminder(command, formatter, parsedAt)
          ?? (repeat ? parseRepeat(known, nowLocal.slice(0, 10)) : null)
          ?? await ai.parse(command, input.timeZone, nowLocal, {
            repeat, knownTime: known.time, knownRepeat: repeat ? known.repeat : undefined,
          });
        if (typeof result?.clarification === 'string' && result.clarification.trim()) {
          return json(response, 200, { clarification: result.clarification, reminders: [] });
        }
        if (!Array.isArray(result?.reminders) || result.reminders.length < 1 || result.reminders.length > 10) {
          console.warn('Reminder parser returned an unusable draft', {
            reminderCount: Array.isArray(result?.reminders) ? result.reminders.length : null,
          });
          throw new HttpError(502, 'The AI returned an invalid reminder draft. Try rephrasing the command.');
        }
        const now = clock();
        const reminders = result.reminders.map(entry => {
          const recurrence = normalizeSchedule(repeat ? object(entry) : {});
          const localDateTime = firstOccurrence(object(entry).localDateTime, {
            ...recurrence, leadMinutes: entry.leadMinutes, formatter, now,
          });
          const reminder = schedule({ ...entry, localDateTime }, input.timeZone, 'voice', now);
          const { eventAt, nudgeAt, title, category, leadMinutes, items, spokenText } = reminder;
          return {
            title, category, leadMinutes, eventAt, nudgeAt, spokenText,
            localDateTime, items: items.map(item => item.label),
            ...(repeat ? recurrence : {}),
          };
        });
        return json(response, 200, { clarification: null, timeZone: input.timeZone, reminders });
      }

      if (method === 'POST' && path === `${api}/voice/transcribe`) {
        const type = mediaType(request);
        const extension = audioFormats.get(type);
        if (!extension) throw new HttpError(415, 'Send raw M4A, MP3, WAV, WebM, or Ogg audio.');
        const bytes = await readBody(request, 10 * 1024 * 1024);
        if (!bytes.length) throw new HttpError(422, 'The recording is empty.');
        const transcript = await ai.transcribe(bytes, type, extension);
        if (typeof transcript !== 'string' || !transcript.trim()) {
          throw new HttpError(422, 'No speech was recognized. Try again.');
        }
        return json(response, 200, { transcript: transcript.trim() });
      }

      if (method === 'POST' && path === `${api}/calls`) {
        const room = calls.createRoom();
        return json(response, 201, { ...room, ...callUrls(request, room.roomId) });
      }

      const callMatch = /^\/api\/v1\/calls\/([A-Za-z0-9_-]{4,64})$/.exec(path);
      if (callMatch && method === 'GET') {
        const room = calls.getRoom(callMatch[1]);
        if (!room) throw new HttpError(404, 'Call room not found.');
        return json(response, 200, { ...room, ...callUrls(request, room.roomId) });
      }

      const match = /^\/api\/v1\/reminders\/([0-9a-f-]{36})(\/audio)?$/.exec(path);
      if (match) {
        const [, id, audio] = match;
        if (method === 'DELETE' && !audio && store.remove(accountId, id)) {
          response.writeHead(204);
          return response.end();
        }
        if (method === 'GET' || (method === 'PATCH' && !audio)) {
          const input = method === 'PATCH' ? await readJson(request) : null;
          const reminder = store.get(accountId, id);
          if (!reminder) throw new HttpError(404, 'Reminder not found.');
          if (audio) {
            if (reminder.alertStyle !== 'voiceAlarm') throw new HttpError(409, 'This reminder is notification-only.');
            const bytes = await audioFor(accountId, reminder);
            response.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': bytes.length });
            return response.end(bytes);
          }
          if (!input) return json(response, 200, reminder);
          const updated = changeStatus(reminder, input, clock());
          store.update(accountId, updated);
          return json(response, 200, updated);
        }
      }
      throw new HttpError(404, 'Endpoint or reminder not found.');
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(error);
      if (error.status === 413) response.setHeader('Connection', 'close');
      if (!response.destroyed) {
        json(response, error instanceof HttpError ? error.status : 500, {
          error: error instanceof HttpError ? error.message : 'Unexpected server error.',
        });
      }
    }
  });

  server.on('upgrade', (request, socket) => {
    calls.handleUpgrade(request, socket);
  });

  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  const token = process.env.NUDGILO_API_TOKEN?.trim();
  if (!token && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error('Set NUDGILO_API_TOKEN before listening outside localhost.');
  }
  const store = openStore(process.env.NUDGILO_DB_PATH || fileURLToPath(new URL('./data/reminders.sqlite', import.meta.url)));
  const server = createApp({ store, token });
  server.listen(port, host, () => console.log(`Nudgilo API listening on ${host}:${server.address().port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close(() => store.close()));
  }
}
