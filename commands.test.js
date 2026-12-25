import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRepeat, readCommand } from './commands.js';

const parse = command => parseRepeat(readCommand(command), '2030-05-10');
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
    'Kal subah 8 baje dawai yaad dila dena',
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
