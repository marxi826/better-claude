'use strict';
// Hooks that keep the deadline alive during a session (Claude Code runs them, see core.sessionSettings).
//   node time-hooks.js prompt   for each message: takes a new time limit from the user's words, drops one that has
//                               run out when the user writes again, and otherwise tells Claude what is left
//   node time-hooks.js tools    after tool calls: tells Claude once when time gets short, and once when it is up
// A hook must never break the session: every error ends it quietly with no output.
const fs = require('fs');
const { parseMinutes, formatMinutes } = require('./brief');
const { readTime, setTime, report } = require('./timeleft');

const UNIT = '(?:h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?)';
const TIME = '((?:\\d+(?:\\.\\d+)?\\s*h(?:ours?|rs?)?\\s*(?:and\\s+)?\\d+\\s*m(?:in(?:ute)?s?)?)|(?:\\d+(?:\\.\\d+)?|half an|an|one)\\s*' + UNIT + ')\\b';
// A time limit is a clause of its own: "you have 2 hours", not "add 2 hour candles" or "you have 1h, 4h and 1d charts".
const END = '(?=\\s*(?:$|[.!?;:)\\n]|,(?!\\s*\\d)|(?:and|so|but|then)\\b(?!\\s+\\d)|(?:please|pls|max(?:imum)?|total|left|now|from now|until|or less|for (?:this|it|that|all|everything|now)|to (?:finish|do|fix|build|make|complete|work|get|write|solve|implement))\\b))';
const LEAD = '(?:(?:please|pls|now|ok(?:ay)?|yes|no|just|then|so|and|alright|good|great|nice|thanks|perfect|claude|(?:you|u) (?:can|should|must|may|have to))[,\\s]+)*';
const SENTENCE = '(?:^|[.!?\\n])\\s*' + LEAD; // where an order to Claude starts
const CLAUSE = '(?:^|[.!?,;:\\n])\\s*' + LEAD;
const ME = '(?:it|you|u|yourself|him|claude)';

function toMinutes(t) {
  const s = t.toLowerCase().replace(/\s+and\s+/, ' ');
  if (/^half an/.test(s)) return 30;
  const n = s.replace(/^(an|one)\s*/, '1 ');
  const m = n.match(/^(\d+\.\d+)\s*m/); // "1.5 min"
  return m ? Math.round(Number(m[1])) || null : parseMinutes(n);
}

// The first pattern that fits, unless "not" fits what stands before the time in the same sentence.
function find(text, patterns, not) {
  for (const p of patterns) {
    for (const m of text.matchAll(new RegExp(p, 'gi'))) {
      const at = m.index + m[0].lastIndexOf(m[1]);
      if (!not || !not.test(text.slice(0, at).split(/[.!?\n]/).pop())) return m[1];
    }
  }
  return null;
}
// "no deadline" cancels it only as a clause of its own: not "do not remove the deadline", "a task has no deadline" or
// "remove the deadline column".
const CANCEL = new RegExp(CLAUSE + '(?:(?:(?:there is|there\'s|you have|i want|we have|set|with|do it|fix it|finish it|take your time|continue|keep going|keep working|go on|work)\\s+)(?:(?:on )?(?:it|this|that)\\s+)?)?'
  + '(?:no|without(?: a| any)?|(?:remove|forget|drop|ignore|cancel)(?: about)?(?: the| that| this| my| your)?)\\s+(?:deadline|time limit)'
  + '(?=\\s*(?:$|[.!?,;:)\\n]|(?:and|so|but|then|please|pls|now|any ?more|this time|today|just|for (?:this|it|now|you|the rest))\\b))', 'i');
// The time belongs to the thing that is built, not to Claude.
const PRODUCT = /\b(?:if|when|once|unless|users?|customers?|players?|visitors?|clients?|says?|saying|label|banner|popup)\b/i;
const FEATURE = /\b(?:add|implement|build|create|show|display|make)\b|\b(?:users?|customers?|players?|visitors?|clients?)\b/i;

// { minutes, add } when the user's words set a time limit, else null. Careful on purpose: a wrong deadline makes Claude
// stop early, and a missed one costs little, because onPrompt then asks Claude to set it with "timeleft".
function timeFrom(prompt) {
  const text = String(prompt).replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>/g, ' ').replace(/`{3}[\s\S]*?`{3}/g, ' ')
    .replace(/"[^"\n]*"|\u201c[^\u201d\n]*\u201d|`[^`\n]*`/g, ' x ').trim().replace(/^\/[\w:-]+\s+/, ''); // "/next you have 1 hour"
  if (CANCEL.test(text)) return { minutes: 0, add: false };
  const more = find(text, [
    CLAUSE + '(?:(?:take|have|use|add|give ' + ME + ')\\s+)?(?:another|an extra|extra)\\s+' + TIME + END,
    SENTENCE + '(?:work|continue|keep going|keep working|go on|spend)\\s+(?:on (?:it|this|that)\\s+)?(?:for\\s+)?(?:another|an extra|extra)\\s+' + TIME + END,
    '\\bextend\\s+(?:it|the deadline|the time(?: limit)?)\\s+by\\s+' + TIME + END,
    SENTENCE + 'add\\s+(\\d+(?:\\.\\d+)?\\s*(?:hours?|min(?:ute)?s?))(?=\\s*(?:$|[.!?\\n]|(?:please|pls|more|to the (?:deadline|time|clock))\\b))',
    CLAUSE + TIME + '\\s+(?:more|extra)' + END,
  ]) || find(text, [CLAUSE + '(?:(?:take|have|use|add|give ' + ME + ')\\s+)?(\\d+(?:\\.\\d+)?\\s*more\\s*(?:hours?|minutes?|mins?|hrs?))' + END]);
  if (more) {
    const minutes = toMinutes(more.replace(/\s*more\s*/i, ' '));
    if (minutes) return { minutes, add: true };
  }
  const limit = '(?:deadline|time limit|timebox)';
  const t = find(text, [
    '(?:^|[.!?,;:\\n]\\s*|\\b(?:the|a|your|my|new|hard|now|with|and|has|have|is)\\s+)' + limit + '\\b[^.\\n\\d]{0,15}?' + TIME + END,
    TIME + '\\s*' + limit + END,
  ], FEATURE) || find(text, [
    '\\b(?:you|u|he|claude)(?:\\s+(?:have|has|got|get)|\\\'ve(?: got)?)\\s+(?:only |just |about |up to |max |now )*' + TIME + END,
  ], PRODUCT) || find(text, [
    CLAUSE + '(?:in |within )?' + TIME + '\\s*(?:limit|max(?:imum)?)' + END,
    SENTENCE + '(?:work|continue|keep going|keep working|go on|spend)\\b[^.\\n\\d]{0,30}?\\b(?:for|up to|max)\\s+(?:about |up to |max )?' + TIME + END,
    CLAUSE + 'spend\\s+' + TIME + END,
    CLAUSE + '(?:finish|be done|be ready|do (?:it|this|that|all))\\b[^.\\n\\d]{0,20}?\\b(?:in|within)\\s+' + TIME + END,
    '\\band finish (?:it|this|that|all|everything)\\s+(?:in|within)\\s+' + TIME + END,
  ]);
  const minutes = t && toMinutes(t);
  return minutes ? { minutes, add: false } : null;
}

// Messages that Claude Code writes itself, such as the report of a background subagent.
const automatic = (prompt) => /^\s*<(?!pasted_content|ide_)[a-z][\w-]*[\s>]/.test(prompt);

const context = (event, text, systemMessage) => ({ ...(systemMessage ? { systemMessage } : {}), hookSpecificOutput: { hookEventName: event, additionalContext: text } });
const LIMIT = 'It is a request, not a hard stop: plan the work so that it fits, and report in time.';

function onPrompt(prompt, env = process.env, now = Date.now()) {
  if (automatic(prompt) || prompt.includes('(the command timeleft prints')) return null; // bcc's own message: its clock runs already
  const old = readTime(env);
  const wanted = timeFrom(prompt);
  if (wanted && !wanted.minutes) {
    if (!old.end) return null;
    setTime(0, { env, now });
    return context('UserPromptSubmit', 'The user removed the deadline. There is none now.', 'Better Claude: no deadline now');
  }
  if (wanted) {
    const { total } = setTime(wanted.minutes, { add: wanted.add, env, now });
    const left = formatMinutes(Math.round(total / 60000));
    return context('UserPromptSubmit', 'The user set a new time limit in this message: ' + left + ' from now. It replaces any earlier deadline. The command timeleft prints what is left. ' + LIMIT, 'Better Claude: deadline in ' + left);
  }
  if (old.end && old.end <= now) { // the time was up, and the user goes on
    setTime(0, { env, now });
    return context('UserPromptSubmit', 'The earlier deadline is over and no longer counts: the user wrote again and wants this done. There is no deadline now.', 'Better Claude: the old deadline is over. Write "you have 30 minutes" to set a new one');
  }
  const hint = /\d\s*(?:h|hours?|hrs?|m|mins?|minutes?)\b|\b(?:an|another|one) hour\b|\bdeadline\b/i.test(prompt) ? ' If the user gives you a time limit for your own work in this message, and not a time that is part of the task, set it with the command "timeleft 45m". If they cancel the time limit, use "timeleft none".' : '';
  if (old.end) return context('UserPromptSubmit', 'Deadline: ' + report(old.end - now) + hint);
  return hint ? context('UserPromptSubmit', hint.trim() + ' Otherwise ignore this note.') : null;
}

// Short: the last fifth, at most 10 minutes and at least 2.
function onTools(env = process.env, now = Date.now()) {
  const time = readTime(env);
  if (!time.end || !env.BETTER_CLAUDE_TIME) return null;
  const left = time.end - now;
  const level = left <= 0 ? 2 : left <= Math.max(120000, Math.min(600000, (time.total || 0) / 5)) ? 1 : 0;
  if (level <= (time.warned || 0)) return null;
  fs.writeFileSync(env.BETTER_CLAUDE_TIME, JSON.stringify({ ...time, warned: level }));
  return context('PostToolBatch', 'Deadline: ' + report(left) + (level === 1 ? ' Start nothing big now. Finish what is open, check it, and report.' : ''));
}

function run(event, input, env = process.env) {
  if (input.agent_id) return null; // the lead keeps the time, not its subagents
  return event === 'prompt' ? onPrompt(String(input.prompt || ''), env) : event === 'tools' ? onTools(env) : null;
}

module.exports = { timeFrom, onPrompt, onTools, run };

if (require.main === module) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    try {
      const out = run(process.argv[2], JSON.parse(raw || '{}'));
      if (out) process.stdout.write(JSON.stringify(out));
    } catch { /* see the note at the top */ }
  });
}
