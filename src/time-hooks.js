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
const NOT = '(?!\\s*(?:ago|old|delay|timeout|interval|cache|video|audio|long|chart|candle|window|timer))';
const find = (text, ...patterns) => { for (const p of patterns) { const m = text.match(new RegExp(p, 'i')); if (m) return m[1]; } return null; };

function toMinutes(t) {
  const s = t.toLowerCase().replace(/\s+and\s+/, ' ');
  if (/^half an/.test(s)) return 30;
  const n = s.replace(/^(an|one)\s*/, '1 ');
  const m = n.match(/^(\d+\.\d+)\s*m/); // "1.5 min"
  return m ? Math.round(Number(m[1])) || null : parseMinutes(n);
}

// { minutes, add } when the user's words set a time limit, else null. Careful on purpose: "the job takes 2 hours" is not one.
function timeFrom(prompt) {
  const text = String(prompt).replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>/g, ' ').replace(/```[\s\S]*?```/g, ' ');
  if (/\b(?:no|without (?:a |any )?|remove (?:the |that )?|forget (?:the |that )?|drop (?:the |that )?|ignore (?:the |that )?)\s*(?:deadline|time limit)\b/i.test(text)) return { minutes: 0, add: false };
  const more = find(text,
    '\\b(?:another|(?:give|add|extend|take|have|you get)\\b[^.\\n]{0,30}?\\b(?:by|extra|another|more))\\s+' + TIME + NOT,
    '\\badd\\s+' + TIME + NOT,
    '\\b(\\d+(?:\\.\\d+)?)\\s*more\\s*(?:hours?|minutes?|mins?|hrs?)\\b',
    TIME.replace(/\\\\b$/, '') + '\\s+(?:more|extra)\\b');
  if (more) {
    const unit = /^[\d.]+$/.test(more) ? more + (new RegExp(more.replace('.', '\\.') + '\\s*more\\s*h', 'i').test(text) ? 'h' : 'm') : more;
    const minutes = toMinutes(unit);
    if (minutes) return { minutes, add: true };
  }
  const t = find(text,
    '\\b(?:deadline|time limit|timebox)\\b[^.\\n\\d]{0,25}?' + TIME,
    TIME + '\\s*(?:deadline|time limit|limit|max(?:imum)?)\\b',
    '\\b(?:you|u|he|claude)(?:\\s+(?:have|has|got|get)|\\\'ve(?: got)?)\\s+(?:only |just |about |up to |max |now )*' + TIME + NOT,
    '\\b(?:work|continue|keep going|keep working|go on|spend)\\b[^.\\n\\d]{0,30}?\\b(?:for|up to|max)?\\s*' + TIME + NOT,
    '\\b(?:finish|be done|be ready|do (?:it|this|that|all))\\b[^.\\n\\d]{0,20}?\\b(?:in|within)\\s+' + TIME + NOT);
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
  const hint = /\d\s*(?:h|hours?|hrs?|m|mins?|minutes?)\b|\bdeadline\b/i.test(prompt) ? ' If the user gives you a time limit in this message, set it with the command "timeleft 45m".' : '';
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
