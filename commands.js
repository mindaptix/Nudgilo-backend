// Understands the common parts of spoken commands in English, Hinglish, and Hindi
// without an AI provider. Anything uncertain is left to the AI.

const word = pattern => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${pattern})(?![\\p{L}\\p{M}\\p{N}])`, 'giu');

const periods = [
  // For each part of the day, converts a 12-hour clock hour or returns null if it does not fit.
  [word('subah|subha|savere|morning|सुबह|सवेरे'), hour => (hour <= 11 ? hour : null)],
  [word('dopahar|dopeher|afternoon|दोपहर'), hour => (hour === 11 || hour === 12 ? hour : hour <= 4 ? hour + 12 : null)],
  [word('shaam|sham|evening|शाम'), hour => (hour >= 3 && hour <= 9 ? hour + 12 : null)],
  [word('raat|night|रात'), hour => (hour === 12 ? 0 : hour >= 7 ? hour + 12 : hour <= 4 ? hour : null)],
];
const clock = word(String.raw`(?<!\d[:.])(1[0-2]|0?[1-9])(?:[:.]([0-5]\d))?(?:\s*(a\.?m|p\.?m)\.?|\s*(?:baje|bajkar|o'?clock|बजे))`);
const bareClock = word(String.raw`(?:at|by)\s+(1[0-2]|0?[1-9])(?:[:.]([0-5]\d))?`);

const dayNames = [
  'mondays?|mon|som[vw]aa?r|सोमवार',
  'tuesdays?|tues?|mangal[vw]aa?r|मंगलवार',
  'wednesdays?|wed|budh[vw]aa?r|बुधवार',
  'thursdays?|thurs?|guru[vw]aa?r|[vb]rihaspati[vw]aa?r|गुरुवार|गुरूवार|बृहस्पतिवार',
  'fridays?|fri|shukra?[vw]aa?r|शुक्रवार',
  'saturdays?|sat|shani[vw]aa?r|शनिवार',
  'sundays?|sun|ra[vw]i[vw]aa?r|it[vw]aa?r|रविवार|इतवार',
];
const anyDay = dayNames.join('|');
const dayList = word(
  `(?:on\\s+)?(?:har|every|each|हर)\\s+((?:${anyDay})(?:(?:\\s*,\\s*|\\s+)(?:(?:aur|or|and|और|har|every|हर)\\s+)*(?:${anyDay}))*)(?:\\s+(?:ko|को))?`,
);
const named = [
  ['weekdays', word('(?:on\\s+|har\\s+|every\\s+)?week\\s?days?(?:\\s+ko)?')],
  ['weekends', word('(?:on\\s+|har\\s+|every\\s+)?week\\s?ends?(?:\\s+ko)?')],
  ['allDays', word('har\\s+roz|roz\\s+roz|rozaa?na|roz|har\\s+din|every\\s?day|daily|हर\\s+रोज़?|रोज़ाना|रोजाना|रोज़|रोज|हर\\s+दिन')],
];

// "kal" can also mean yesterday, but a reminder is always for the future.
const relativeDay = word('day\\s+after\\s+tomorrow|today|tomorrow|aaj|kal|parson?|आज|कल|परसों');
const dayOffset = name => (/^(?:today|aaj|आज)$/iu.test(name) ? 0 : /^(?:tomorrow|kal|कल)$/iu.test(name) ? 1 : 2);

const categories = [
  ['meeting', word('meetings?|मीटिंग')],
  ['hotel', word('hotel|check\\s?out|होटल')],
  ['travel', word('bus|train|flight|बस|ट्रेन|फ्लाइट')],
];

// Words that change the meaning in ways this parser does not handle.
const uncertain = word(
  'today|tonight|tomorrow|aaj|kal|parson?|आज|कल|परसों|next|this|agl[aei]|weeks?|hafte|अगले|हफ्ते|other|alternate|second|except|chhod\\S*|chod\\S*|si[vw]a\\S*|not|nahi|mat|नहीं|'
  + 'month\\S*|mahin\\S*|year\\S*|saal|hours?|hourly|ghant\\S*|minutes?|minat|before|after|pehle|baad|until|till|tak|from|starting|'
  + 'sadhe|saadhe|sa[vw]a|paune|साढ़े|सवा|पौने|महीन\\S*|घंट\\S*|मिनट|पहले|बाद|तक|'
  + `har|every|each|हर|then|phir|lekin|but|and|aur|और|ya|or|baje|बजे|am|pm|remind\\S*|yaad|याद|${anyDay}`,
);
const requestWords = [
  /^(?:please|hey|ok|mujhe|mujhko|मुझे)\s+/iu,
  /^(?:set|create|add|make)\s+(?:a\s+|an\s+)?(?:reminder|alarm)\s*/iu,
  /^remind\s+me\s*/iu,
  /^i\s+(?:have|need)\s+to\s+/iu,
  /^(?:meri|mera|mere|मेरी|मेरा|मेरे)\s+/iu,
  /\s+(?:hai|hain|है|हैं)$/iu,
  /^(?:to|for|at|ka|ki|ke|ko|का|की|के|को)\s+/iu,
  /\s*(?:please|at|for|on)$/iu,
  /\s*(?:yaad|remind|याद)\s+(?:dila|dilaa|kara|karaa|kar|karwa|दिला|करा|कर)\s*(?:dena|dana|do|na|o|दीजिए|देना|दो|ना)?$/iu,
  /\s*yaad\s+(?:dilana|dilao|karana|karao|rakhna)$/iu,
  /\s*याद\s+(?:दिलाना|दिलाओ|कराना)$/iu,
  /\s*(?:ka\s+|ki\s+|का\s+|की\s+)?(?:reminder|alarm|रिमाइंडर|अलार्म)\s+(?:laga|set\s+kar|लगा|सेट\s+कर)\s*(?:dena|do|na|o|देना|दो|ना)?$/iu,
  /\s+(?:ke\s+liye|ka|ki|ke|ko|के\s+लिए|का|की|के|को)$/iu,
  /\s+(?:mujhe|mujhko|मुझे)$/iu,
];
const wakeUp = /^(?:(?:utha|jaga|uthaa)\s*(?:dena|do|na)?|uthna|wake\s+(?:me\s+)?up|उठा\s*(?:देना|दो|ना)?|उठना|जगा\s*(?:देना|दो|ना)?)$/iu;

const pad = value => String(value).padStart(2, '0');

/**
 * Finds what the command states with certainty.
 * `time` is HH:mm. `hour` without `time` means AM or PM is unknown.
 * `rest` is the command without the recognized parts.
 */
export function readCommand(command) {
  let rest = command.normalize('NFC').replace(/[०-९]/g, digit => String(digit.charCodeAt(0) - 0x966))
    .replace(/[“”"।.!?]+\s*$/u, '').trim();
  const take = pattern => {
    const found = [...rest.matchAll(pattern)];
    if (found.length === 1) rest = rest.replace(found[0][0], ' ').replace(/\s+/g, ' ').trim();
    return found;
  };
  const result = {};

  let times = take(clock);
  if (!times.length) times = take(bareClock);
  if (times.length === 1) {
    const [, rawHour, minutes = '00', meridiem] = times[0];
    const hour = Number(rawHour);
    const parts = periods.filter(([pattern]) => rest.match(pattern));
    let resolved = null;
    if (meridiem) resolved = (hour % 12) + (/^p/i.test(meridiem) ? 12 : 0);
    else if (parts.length === 1) resolved = parts[0][1](hour);
    // "subah" or "in the morning" describes the time, not the task.
    if (parts.length === 1 && resolved !== null) {
      const [source] = rest.match(parts[0][0]);
      rest = rest.replace(new RegExp(`(?:in\\s+the\\s+|at\\s+)?${source}(?:\\s+(?:ko|को|mein|me|में))?(?=\\s|$)`, 'iu'), ' ')
        .replace(/\s+/g, ' ').trim();
    }
    if (!meridiem && parts[0] === periods[3] && resolved < 5) result.afterMidnight = true;
    if (resolved !== null) result.time = `${pad(resolved)}:${minutes}`;
    else if (!parts.length) result.hour = minutes === '00' ? `${hour}` : `${hour}:${minutes}`;
  }

  const repeats = [];
  for (const [, list] of take(dayList)) {
    repeats.push({
      schedule: 'custom',
      daysOfWeek: dayNames.flatMap((names, index) => (word(names).test(list) ? [index + 1] : [])),
    });
  }
  for (const [schedule, pattern] of named) {
    for (const _ of take(pattern)) repeats.push({ schedule, daysOfWeek: [] });
  }
  if (repeats.length === 1) result.repeat = repeats[0];

  const days = take(relativeDay);
  if (days.length === 1) result.dayOffset = dayOffset(days[0][0]);
  return { ...result, rest };
}

const ask = clarification => ({ clarification, reminders: [] });

/**
 * Parses a complete command, or returns null to use the AI.
 * `nowLocal` is the user's local time. Only some clients can save repeats.
 */
export function parseCommand({ time, hour, repeat, rest, dayOffset: offset, afterMidnight }, nowLocal, { allowRepeat }) {
  if (!time && !hour) return null;
  if (repeat && (!allowRepeat || offset !== undefined)) return null;
  let title = rest.replace(/^[\s,]+|[\s,]+$/g, '');
  for (let previous; previous !== title;) {
    previous = title;
    for (const pattern of requestWords) title = title.replace(pattern, '').trim();
  }
  if (!/^[\p{L}\p{M}][\p{L}\p{M}' -]{0,159}$/u.test(title) || title.match(uncertain)) return null;
  if (periods.some(([pattern]) => title.match(pattern))) return null;
  // "8 baje se" starts a range or a series, unlike "Rahul se milna".
  if (/^(?:se|से)\s|\s(?:se|से)$/iu.test(title)) return null;
  const hindi = /[\u0900-\u097f]/u.test(rest);
  if (!time) {
    return ask(hindi ? `${hour} बजे सुबह या शाम/रात?` : `${hour} baje subah (AM) ya shaam/raat (PM)?`);
  }
  let days = offset ?? 0;
  if (!repeat && afterMidnight) {
    // "aaj raat 12 baje" is the coming midnight. Which night "kal raat 2 baje" means is unclear.
    if (days !== 0) return null;
    if (nowLocal.slice(11, 16) >= '05:00') days = 1;
  }
  const date = new Date(`${nowLocal.slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  const localDateTime = `${date.toISOString().slice(0, 10)}T${time}`;
  if (!repeat && localDateTime <= nowLocal.slice(0, 16)) {
    return ask(hindi ? 'यह समय निकल चुका है। किस दिन और किस समय याद दिलाऊँ?'
      : 'Yeh time nikal chuka hai (that time has already passed). Kis din aur kis time yaad dilaun?');
  }
  const wake = wakeUp.test(title);
  return {
    clarification: null,
    reminders: [{
      title: wake ? 'Wake up' : title[0].toUpperCase() + title.slice(1),
      category: wake ? 'wake' : categories.find(([, pattern]) => title.match(pattern))?.[0] ?? 'personal',
      localDateTime,
      ...repeat,
    }],
  };
}
