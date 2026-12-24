import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenAI } from './openai.js';

test('createOpenAI routes parse requests to Kryvo when KRYVO_API_KEY is set', async () => {
  let capturedUrl;
  let capturedInit;
  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedInit = init;
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            clarification: null,
            reminders: [{
              title: 'Call Mom',
              category: 'work',
              localDateTime: '2030-05-10T18:30',
              leadMinutes: 0,
              items: [],
              spokenText: "It's time to call Mom.",
            }],
          }),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const ai = createOpenAI({ KRYVO_API_KEY: 'kryvo_test_key' }, mockFetch);
  const result = await ai.parse('Call Mom at 6:30 PM', 'Asia/Kolkata', '2030-05-10T10:00:00');

  assert.equal(capturedUrl, 'https://kryvo.devmindaptix.com/api/v1/chat/completions');
  assert.equal(capturedInit.headers.Authorization, 'Bearer kryvo_test_key');
  const body = JSON.parse(capturedInit.body);
  assert.equal(body.model, 'kryvo');
  assert.match(body.messages[0].content, /two top-level keys: "clarification" and "reminders"/);
  assert.match(body.messages[0].content, /"clarification":"What time should I remind you\?","reminders":\[\]/);
  assert.equal(result.clarification, null);
  assert.equal(result.reminders[0].title, 'Call Mom');
  assert.equal(result.reminders[0].category, 'personal');
});

test('parse asks for repeat fields only when the client supports them', async () => {
  const bodies = [];
  const ai = createOpenAI({ OPENAI_API_KEY: 'test' }, async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ choices: [{ message: { content: '{"clarification":null,"reminders":[]}' } }] });
  });
  await ai.parse('Roz 8 baje dawai', 'Asia/Kolkata', '2030-05-10T10:00:00');
  await ai.parse('Roz 8 baje dawai', 'Asia/Kolkata', '2030-05-10T10:00:00', { repeat: true });
  const [oneOff, repeat] = bodies.map(body => ({
    prompt: body.messages[0].content,
    required: body.response_format.json_schema.schema.properties.reminders.items.required,
  }));
  assert.match(oneOff.prompt, /requests recurrence, ask for a complete, one-off schedule/);
  assert.equal(oneOff.required.includes('schedule'), false);
  assert.doesNotMatch(repeat.prompt, /one-off schedule/);
  assert.match(repeat.prompt, /"schedule":"once","daysOfWeek":\[\]/);
  assert.match(repeat.prompt, /"spokenText", "schedule", and "daysOfWeek"/);
  assert.deepEqual(repeat.required.slice(-2), ['schedule', 'daysOfWeek']);
});
