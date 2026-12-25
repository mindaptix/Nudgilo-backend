import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCommand, readCommand } from './commands.js';

// Friday, 10 AM.
const parse = (command, now = '2030-05-10T10:00:00', allowRepeat = true) =>
  parseCommand(readCommand(command), now, { allowRepeat });
const summary = command => {
  const result = parse(command);
  if (!result) return null;
  if (result.clarification) return 'ask';
  const [{ title, localDateTime, schedule, daysOfWeek }] = result.reminders;
  return [title, localDateTime.slice(11), schedule === 'custom' ? daysOfWeek.join('') : schedule].join('|');
};

test('reads complete repeating commands in Hinglish, Hindi, and English', () => {
  const cases = {
    'Roz subah 8 baje dawai yaad dila dena': 'Dawai|08:00|allDays',
    'Roz subah 8 baje dawai yaad dila dena.': 'Dawai|08:00|allDays',
    'Har Monday aur Wednesday shaam 6 baje gym': 'Gym|18:00|13',
    'Har Monday aur Wednesday 6 PM gym': 'Gym|18:00|13',
    'har somvar, budhvar aur shukravar ko raat 9:30 baje kachra bahar rakhna': 'Kachra bahar rakhna|21:30|135',
    'mujhe roz raat 10 baje dawai lene ke liye yaad dilana': 'Dawai lene|22:00|allDays',
    'weekdays subah 7 baje utha dena': 'Wake up|07:00|weekdays',
    'har weekend dopahar 12 baje paudhon ko paani dena': 'Paudhon ko paani dena|12:00|weekends',
    'Roz raat 12 baje light band karna': 'Light band karna|00:00|allDays',
    'Every day at 8:00 AM remind me to take medicine': 'Take medicine|08:00|allDays',
    'Remind me to call Mom every Sunday at 7 p.m.': 'Call Mom|19:00|7',
    'Remind me to stretch every day at 8 in the morning': 'Stretch|08:00|allDays',
    'रोज़ सुबह 8 बजे दवाई याद दिला देना': 'दवाई|08:00|allDays',
    'हर सोमवार और बुधवार शाम ६ बजे जिम': 'जिम|18:00|13',
  };
  for (const [command, expected] of Object.entries(cases)) assert.equal(summary(command), expected, command);
});

test('asks for AM or PM only when the command does not say', () => {
  assert.equal(summary('Roz 8 baje dawai'), 'ask');
  assert.equal(summary('Every Monday at 6 gym'), 'ask');
  assert.match(parse('Roz 8 baje dawai').clarification, /^8 baje subah/);
});

test('leaves uncertain commands to the AI', () => {
  for (const command of [
    'Kal subah 8 baje dawai aur doodh yaad dila dena',
    'Aaj se roz subah 8 baje dawai',
    'Kal se subah 8 baje gym',
    'Kal raat 2 baje train',
    'Next week subah 8 baje gym',
    'Aaj 10 baje meeting hai. 10 minute pehle remind kara dena.',
    'At 10 AM I have to go to the office. Remind me to pick up my charger, earphones and lunch',
    'Monday ko shaam 6 baje gym',
    'Roz subah 8 baje dawai aur raat 9 baje doodh',
    'Roz subah 8 baje office, charger aur lunch le jana',
    'Roz subah 8 baje meeting hai, 10 minute pehle yaad dilana',
    'Roz subah sadhe 8 baje dawai',
    'Every other day at 8 AM water plants',
    'Every month at 8 AM pay rent',
    'Every day except Sunday at 8 AM gym',
    'Roz subah 8 baje',
    'Roz subah 5 baje se 6 baje tak padhai',
    'Every 2 hours drink water',
  ]) assert.equal(summary(command), null, command);
});

test('still reports a certain time for commands the AI completes', () => {
  assert.equal(readCommand('Kal subah 8 baje dawai yaad dila dena').time, '08:00');
  assert.equal(readCommand('Kal shaam 6 baje Rahul se milna').time, '18:00');
  assert.equal(readCommand('10 and 12 baje').time, undefined);
  assert.equal(readCommand('Subah 8 baje dawai aur raat 9 baje doodh').time, undefined);
});

test('reads complete one-off commands for today, tomorrow, and later', () => {
  const cases = {
    'Kal subah 8 baje dawai yaad dila dena': ['Dawai', '2030-05-11T08:00', 'personal'],
    'Kal shaam 6 baje Rahul se milna hai': ['Rahul se milna', '2030-05-11T18:00', 'personal'],
    'Mujhe kal subah 7 baje utha dena': ['Wake up', '2030-05-11T07:00', 'wake'],
    'Meri aaj shaam 5 baje Rahul ke saath meeting hai': ['Rahul ke saath meeting', '2030-05-10T17:00', 'meeting'],
    'Parso dopahar 1 baje train hai': ['Train', '2030-05-12T13:00', 'travel'],
    'Aaj raat 12 baje light band karna': ['Light band karna', '2030-05-11T00:00', 'personal'],
    'Shaam 6 baje gym': ['Gym', '2030-05-10T18:00', 'personal'],
    'Remind me tomorrow at 9:30 AM to call Mom': ['Call Mom', '2030-05-11T09:30', 'personal'],
    'कल सुबह 8 बजे दवाई याद दिला देना': ['दवाई', '2030-05-11T08:00', 'personal'],
  };
  for (const [command, expected] of Object.entries(cases)) {
    for (const allowRepeat of [true, false]) {
      const [reminder] = parse(command, undefined, allowRepeat)?.reminders ?? [];
      assert.deepEqual([reminder?.title, reminder?.localDateTime, reminder?.category], expected, command);
      assert.equal('schedule' in reminder, false);
    }
  }
  assert.match(parse('Aaj subah 8 baje dawai').clarification, /already passed/);
  assert.match(parse('Kal 8 baje dawai').clarification, /subah/);
  assert.equal(parse('Roz subah 8 baje dawai', undefined, false), null);
  assert.equal(parse('Aaj raat 2 baje dawai', '2030-05-10T00:30:00').reminders[0].localDateTime, '2030-05-10T02:00');
});
