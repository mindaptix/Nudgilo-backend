import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from './server.js';
import { openStore } from './store.js';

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
  const request = (path, method = 'GET', body, auth = true) => {
    const headers = auth ? { Authorization: 'Bearer test' } : {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(url + path, { method, headers, body: JSON.stringify(body) });
  };

  assert.equal((await request('/health', 'GET', undefined, false)).status, 200);
  assert.equal((await request('/reminders', 'GET', undefined, false)).status, 401);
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
  const audioResponses = await Promise.all([request(path + '/audio'), request(path + '/audio')]);
  for (const audio of audioResponses) {
    assert.equal(audio.headers.get('content-type'), 'audio/mpeg');
    assert.equal(await audio.text(), 'mock mp3');
  }
  assert.equal(generated, 1);
  const reopened = openStore(filename);
  try {
    assert.deepEqual(reopened.get(reminder.id), reminder);
    assert.equal(Buffer.from(reopened.audio(reminder.id)).toString(), 'mock mp3');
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
});

test('rejects repeated or skipped wall times during DST transitions', async t => {
  const store = openStore(':memory:');
  const server = createApp({ store, clock: () => new Date('2029-01-01Z') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  for (const localDateTime of ['2029-03-11T02:30', '2029-11-04T01:30']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/reminders`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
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
  const post = (path, input) => fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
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
