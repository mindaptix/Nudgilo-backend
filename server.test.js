import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from './server.js';
import { openStore } from './store.js';

const credentials = { name: 'First user', email: 'first@example.test', password: 'test-password' };

test('explicit reminder time works without AI and a past time asks for clarification', async t => {
  const store = openStore(':memory:');
  let now = new Date('2026-12-14T11:15:00Z');
  const server = createApp({
    store, clock: () => now,
    ai: { parse() { assert.fail('Explicit reminder should not call the AI provider'); } },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const parse = (command) => fetch(`http://127.0.0.1:${server.address().port}/api/v1/voice/parse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      command,
      timeZone: 'Asia/Kolkata',
    }),
  });
  const future = await parse('set a reminder for today 4:50 p.m. for bag pack');
  assert.equal(future.status, 200);
  const { reminders: [reminder] } = await future.json();
  assert.equal(reminder.eventAt, '2026-12-14T11:20:00.000Z');
  assert.equal(reminder.title, 'bag pack');
  const timeFirst = 'set a reminder of 4:52 p.m. for picking backpack for today';
  const second = await parse(timeFirst);
  assert.equal(second.status, 200);
  const { reminders: [backpack] } = await second.json();
  assert.equal(backpack.eventAt, '2026-12-14T11:22:00.000Z');
  assert.equal(backpack.title, 'picking backpack');
  const conversational = await parse('Remind me to drink water tomorrow at 10 AM');
  assert.equal(conversational.status, 200);
  const { reminders: [water] } = await conversational.json();
  assert.equal(water.title, 'drink water');
  assert.equal(water.localDateTime, '2026-12-15T10:00');
  now = new Date('2026-12-14T11:23:00Z');
  const expired = await parse(timeFirst);
  assert.equal(expired.status, 200);
  const result = await expired.json();
  assert.match(result.clarification, /already passed/);
  assert.deepEqual(result.reminders, []);
});

test('manual and voice reminders persist, become due, play audio and can be snoozed', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'nudgilo-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'reminders.sqlite');
  const store = openStore(filename);
  let now = new Date('2030-05-10T04:00:00Z');
  let generated = 0;
  const entry = { title: 'Call Mom', localDateTime: '2030-05-10T10:00', leadMinutes: 5 };
  const ai = {
    parse(command, zone, local) {
      assert.equal(zone, 'Asia/Kolkata');
      assert.equal(local, '2030-05-10T09:30:00');
      return command === 'Ambiguous'
        ? { clarification: 'Which time?', reminders: [entry] }
        : { clarification: null, reminders: [entry] };
    },
    transcribe(bytes, type, extension) {
      assert.equal(bytes.toString(), 'recording');
      assert.equal(type, 'audio/mp4');
      assert.equal(extension, 'm4a');
      return 'Call Mom at ten AM';
    },
    async speak(text) {
      assert.equal(text, 'Reminder: Call Mom');
      generated++;
      return Buffer.from('mock mp3');
    },
  };
  const server = createApp({ store, ai, token: 'test', clock: () => now });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/api/v1`;
  let sessionToken;
  const request = (path, method = 'GET', body, token = sessionToken) => {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(url + path, { method, headers, body: JSON.stringify(body) });
  };

  assert.equal((await request('/health', 'GET', undefined, false)).status, 200);
  assert.equal((await request('/reminders', 'GET', undefined, false)).status, 401);
  assert.equal((await request('/reminders', 'GET', undefined, 'test')).status, 401);
  const registered = await request('/auth/sign-up', 'POST', credentials);
  assert.equal(registered.status, 201);
  const first = await registered.json();
  sessionToken = first.token;
  const otherResponse = await request('/auth/sign-up', 'POST', {
    ...credentials, email: 'second@example.test',
  }, null);
  assert.equal(otherResponse.status, 201);
  const other = await otherResponse.json();
  const voice = await fetch(url + '/voice/transcribe', {
    method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'audio/mp4' }, body: 'recording',
  });
  assert.deepEqual(await voice.json(), { transcript: 'Call Mom at ten AM' });

  const timeZone = 'Asia/Kolkata';
  const parse = async command => (await request('/voice/parse', 'POST', { timeZone, command })).json();
  assert.deepEqual(await parse('Ambiguous'), { clarification: 'Which time?', reminders: [] });
  const draft = await parse('Call Mom at ten AM');
  assert.equal(draft.reminders[0].nudgeAt, '2030-05-10T04:25:00.000Z');
  const rejected = await request('/reminders', 'POST', { timeZone, reminders: [entry, { ...entry, localDateTime: '2030-02-30T10:00' }] });
  assert.equal(rejected.status, 422);
  assert.deepEqual(await (await request('/reminders')).json(), { reminders: [] });

  const manual = await request('/reminders', 'POST', { ...entry, timeZone, alertStyle: 'notification' });
  assert.equal(manual.status, 201);
  const { reminders: [silent] } = await manual.json();
  assert.equal((await request(`/reminders/${silent.id}/audio`)).status, 409);
  assert.equal((await request(`/reminders/${silent.id}`, 'DELETE')).status, 204);

  const saved = await request('/reminders', 'POST', { ...draft, source: 'voice' });
  assert.equal(saved.status, 201);
  const { reminders: [reminder] } = await saved.json();
  assert.equal(reminder.source, 'voice');
  const path = `/reminders/${reminder.id}`;
  const otherReminders = await request('/reminders', 'GET', undefined, other.token);
  assert.deepEqual(await otherReminders.json(), { reminders: [] });
  for (const [target, method, body] of [
    [path, 'GET'], [path + '/audio', 'GET'],
    [path, 'PATCH', { status: 'acknowledged' }], [path, 'DELETE'],
  ]) {
    assert.equal((await request(target, method, body, other.token)).status, 404);
  }
  const audioResponses = await Promise.all([request(path + '/audio'), request(path + '/audio')]);
  for (const audio of audioResponses) {
    assert.equal(audio.headers.get('content-type'), 'audio/mpeg');
    assert.equal(await audio.text(), 'mock mp3');
  }
  assert.equal(generated, 1);
  const reopened = openStore(filename);
  try {
    assert.deepEqual(reopened.get(first.account.id, reminder.id), reminder);
    assert.equal(Buffer.from(reopened.audio(first.account.id, reminder.id)).toString(), 'mock mp3');
  } finally {
    reopened.close();
  }

  const due = async () => (await (await request('/reminders/due')).json()).reminders;
  assert.deepEqual(await due(), []);
  now = new Date('2030-05-10T04:25:00Z');
  assert.deepEqual(await due(), [reminder]);
  const snoozed = await request(path, 'PATCH', { status: 'snoozed', snoozeMinutes: 5 });
  assert.equal((await snoozed.json()).nudgeAt, '2030-05-10T04:30:00.000Z');
  assert.deepEqual(await due(), []);
  now = new Date('2030-05-10T04:30:00Z');
  assert.equal((await due()).length, 1);
  await request(path, 'PATCH', { status: 'acknowledged' });
  assert.deepEqual(await due(), []);
  const reopenedReminder = await request(path, 'PATCH', { status: 'upcoming' });
  const restored = await reopenedReminder.json();
  assert.equal(restored.nudgeAt, reminder.nudgeAt);
  assert.equal(restored.snoozedUntil, null);
  assert.deepEqual(await due(), [restored]);
  assert.equal((await request('/auth/sign-out', 'POST', { token: sessionToken })).status, 204);
  assert.equal((await request('/reminders')).status, 401);
  const signedIn = await request('/auth/sign-in', 'POST', credentials, null);
  assert.equal(signedIn.status, 200);
  sessionToken = (await signedIn.json()).token;
  assert.deepEqual(await due(), [restored]);
});

test('rejects repeated or skipped wall times during DST transitions', async t => {
  const store = openStore(':memory:');
  const server = createApp({ store, clock: () => new Date('2029-01-01Z') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const { token } = await store.accounts.register(credentials);
  for (const localDateTime of ['2029-03-11T02:30', '2029-11-04T01:30']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/reminders`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Call Mom', timeZone: 'America/New_York', localDateTime }),
    });
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /skipped or repeated/);
  }
});

test('a 10 AM office command remains one alarm and speaks the whole packing list', async t => {
  const store = openStore(':memory:');
  const zone = 'Asia/Kolkata';
  const items = ['charger', 'earphones', 'lunch'];
  const spokenText = "It's time to go to the office. Remember to take your charger, earphones, and lunch.";
  const server = createApp({
    store,
    clock: () => new Date('2030-05-10T04:00:00Z'),
    ai: {
      parse(command, timeZone, nowLocal) {
        assert.match(command, /10 AM.*office.*charger.*earphones.*lunch/);
        assert.equal(timeZone, zone);
        assert.equal(nowLocal, '2030-05-10T09:30:00');
        return {
          clarification: null,
          reminders: [{
            title: 'Go to the office', category: 'personal', localDateTime: '2030-05-10T10:00',
            leadMinutes: 0, items, spokenText,
          }],
        };
      },
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const { token } = await store.accounts.register(credentials);
  const post = (path, input) => fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const parsed = await post('/voice/parse', {
    command: 'At 10 AM I have to go to the office. Remind me to pick up my charger, earphones and lunch.',
    timeZone: zone,
  });
  assert.equal(parsed.status, 200);
  const draft = await parsed.json();
  assert.equal(draft.reminders.length, 1);
  assert.equal(draft.reminders[0].spokenText, spokenText);
  assert.deepEqual(draft.reminders[0].items, items);
  const response = await post('/reminders', { ...draft, source: 'voice' });
  assert.equal(response.status, 201);
  const { reminders: [alarm] } = await response.json();
  assert.equal(alarm.nudgeAt, '2030-05-10T04:30:00.000Z');
  assert.equal(alarm.nudgeAt, alarm.eventAt);
  assert.equal(alarm.spokenText, spokenText);
  assert.deepEqual(alarm.items.map(item => item.label), items);

  const missingItems = await post('/reminders', {
    ...draft.reminders[0], timeZone: zone, spokenText: "It's time to go to the office.",
  });
  const { reminders: [fallback] } = await missingItems.json();
  assert.equal(fallback.spokenText, 'Reminder: Go to the office. Checklist: charger, earphones, lunch.');
});

async function start(t, options) {
  const store = openStore(':memory:');
  const server = createApp({ store, ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const post = (path, input, token) => fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(input),
  });
  return { store, post };
}

test('deleting an account needs its password and removes only its data', async t => {
  const { store, post } = await start(t, { clock: () => new Date('2030-05-10T04:00:00Z') });
  const first = await store.accounts.register(credentials);
  const other = await store.accounts.register({ ...credentials, email: 'second@example.test' });
  const entry = { title: 'Call Mom', timeZone: 'Asia/Kolkata', localDateTime: '2030-05-10T10:00' };
  for (const { token } of [first, other]) assert.equal((await post('/reminders', entry, token)).status, 201);

  const { email, password } = credentials;
  assert.equal((await post('/auth/delete-account', { email, password: 'wrong-password' })).status, 401);
  assert.equal(store.list(first.account.id).length, 1);

  assert.equal((await post('/auth/delete-account', { email, password })).status, 204);
  assert.equal(store.accounts.accountIdForToken(first.token), null);
  assert.deepEqual(store.list(first.account.id), []);
  assert.equal((await post('/auth/sign-in', { email, password })).status, 401);
  assert.equal(store.accounts.accountIdForToken(other.token), other.account.id);
  assert.equal(store.list(other.account.id).length, 1);
  assert.equal((await post('/auth/sign-up', credentials)).status, 201);
});

test('voice repeats are returned only to clients that support them', async t => {
  let entry;
  const seen = [];
  const { post } = await start(t, {
    clock: () => new Date('2030-05-10T04:00:00Z'), // Friday 09:30 in Kolkata
    ai: { parse: (command, zone, now, options) => (seen.push(options.repeat), { clarification: null, reminders: [entry] }) },
  });
  const parse = async (reminder, supportsRepeat = true) => {
    entry = { title: 'Dawai', leadMinutes: 0, ...reminder };
    const response = await post('/voice/parse', { command: 'Dawai ka schedule', timeZone: 'Asia/Kolkata', supportsRepeat });
    return { status: response.status, reminder: (await response.json()).reminders?.[0] };
  };

  // 08:00 has passed today, so a daily reminder starts tomorrow.
  const daily = await parse({ localDateTime: '2030-05-10T08:00', schedule: 'allDays', daysOfWeek: [] });
  assert.equal(daily.reminder.localDateTime, '2030-05-11T08:00');
  assert.equal(daily.reminder.eventAt, '2030-05-11T02:30:00.000Z');
  assert.deepEqual(daily.reminder.daysOfWeek, [1, 2, 3, 4, 5, 6, 7]);

  const custom = await parse({ localDateTime: '2030-05-10T20:00', schedule: 'custom', daysOfWeek: [3, 1, 3] });
  assert.equal(custom.reminder.schedule, 'custom');
  assert.deepEqual(custom.reminder.daysOfWeek, [1, 3]);
  assert.equal(custom.reminder.localDateTime, '2030-05-13T20:00');

  const named = await parse({ localDateTime: '2030-05-10T20:00', schedule: 'custom', daysOfWeek: [7, 6] });
  assert.equal(named.reminder.schedule, 'weekends');
  assert.equal((await parse({ localDateTime: '2030-05-10T20:00', schedule: 'custom', daysOfWeek: [] })).status, 422);

  const direct = await post('/voice/parse', {
    command: 'Har Monday aur Wednesday shaam 6 baje gym', timeZone: 'Asia/Kolkata', supportsRepeat: true,
  });
  const { reminders: [gym] } = await direct.json();
  assert.equal(seen.length, 4); // The AI was not needed.
  assert.equal(gym.localDateTime, '2030-05-13T18:00');
  assert.deepEqual([gym.title, gym.schedule, gym.daysOfWeek], ['Gym', 'custom', [1, 3]]);

  const once = await (await post('/voice/parse', {
    command: 'Kal subah 8 baje dawai yaad dila dena', timeZone: 'Asia/Kolkata', supportsRepeat: true,
  })).json();
  assert.equal(seen.length, 4);
  assert.equal(once.reminders[0].eventAt, '2030-05-11T02:30:00.000Z');
  assert.equal(once.reminders[0].schedule, 'once');
  assert.equal(once.reminders[0].spokenText, 'Reminder: Dawai');

  const legacy = await parse({ localDateTime: '2030-05-10T20:00' }, false);
  assert.equal('schedule' in legacy.reminder, false);
  assert.equal(seen.at(-1), false);
});
