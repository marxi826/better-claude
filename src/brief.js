'use strict';
// The brief: the first message of a session that the setup assistant prepared. The assistant writes
// the prompt and says what "done" means; the review and the deadline are choices the user can
// change on the review screen, so their wording lives here and is the same every time.
//
// The parts follow Anthropic's Opus 5.6 playbook (https://claude.dev/blog/getting-the-most-out-of-opus-5-6/):
// the full problem, a way to check the result, how long it may take, and a fresh reviewer.

const REVIEWS = {
  none: { label: 'none', hint: 'the model checks its own work', text: '' },
  // Adapted from "Review against your spec" (https://code.claude.com/docs/en/best-practices).
  check: {
    label: 'fresh reviewer',
    hint: 'a new subagent checks the result against your request',
    text: 'When you think you are done, have the "reviewer" subagent, which has not worked on this, check the result against this request: is everything I asked for there, and does it work? It should report gaps that matter and skip style. Check what it reports yourself, and fix what is right.',
  },
  // The playbook's prompt for work that people will see, with the limit on rounds it suggests.
  critic: {
    label: 'picky critic',
    hint: 'draft, critique by a new subagent, second pass; takes longer',
    first: 'Get a rough version working end to end. Then spend', // a follow-up already has a version
    text: '{first} most of your time looking at what you made and improving it. Look at it the way I would, zoom in, and fix whatever looks worst. If it is interactive, use it like I would.\n\nWhen you think you\'re done, treat that as your first draft. Have a fresh "reviewer" subagent critique it like a picky expert would, and then take another full pass. Two rounds max. At the end, tell me what\'s still weak or what you couldn\'t check.',
  },
};

const DEADLINES = [0, 15, 30, 60, 120, 240, 480]; // minutes, for the arrow keys; any other value can be typed
const MAX_MINUTES = 24 * 60;
const MAX_GOAL = 4000; // characters Claude Code accepts after /goal

// "90", "90m", "1h30m", "1.5 hours", "none" -> minutes; null when it is not a time.
function parseMinutes(text) {
  const t = String(text == null ? '' : text).trim().toLowerCase();
  if (/^(0|none|off|no)$/.test(t)) return 0;
  const m = t.match(/^(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*(?:m(?:in(?:ute)?s?)?)?)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  const minutes = Math.round(Number(m[1] || 0) * 60 + Number(m[2] || 0));
  return minutes > 0 && minutes <= MAX_MINUTES ? minutes : null;
}

function formatMinutes(minutes) {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  const n = (v, unit) => v + ' ' + unit + (v === 1 ? '' : 's');
  return [h ? n(h, 'hour') : '', m || !h ? n(m, 'minute') : ''].filter(Boolean).join(' ');
}

// The next deadline for the arrow keys, also from a value that is not in the list.
function stepDeadline(minutes, dir) {
  const next = dir > 0 ? DEADLINES.find((d) => d > minutes) : [...DEADLINES].reverse().find((d) => d < minutes);
  return next !== undefined ? next : dir > 0 ? DEADLINES[0] : DEADLINES[DEADLINES.length - 1];
}

// followup: the work exists already, so there is no rough version to make first.
function reviewText(review, followup) {
  const r = REVIEWS[review] || REVIEWS.none;
  return r.text.replace('{first}', followup ? 'Spend' : r.first);
}

// The whole first message. brief: { prompt, done, review, minutes, followup }.
// In autonomous mode nobody answers, and a "done" the model can prove becomes a /goal: Claude Code
// then checks after every turn whether it is met and sends the model back to work when it is not.
// The deadline is part of the goal, or it would be sent back to work after the time is up.
// The research style has its own hook for that.
function message({ prompt, done = '', review = 'none', minutes = 0, followup = false }, { mode = 'interactive', style = 'normal' } = {}) {
  const alone = mode === 'autonomous';
  const text = [
    prompt.trim(),
    done.trim() && 'Done means: ' + done.trim(),
    reviewText(review, followup),
    [
      minutes ? 'You have ' + formatMinutes(minutes) + ' from now (the command timeleft prints what is left). After that I look at the work as it stands.' : '',
      minutes && usesGoal({ prompt, done }, { mode, style }) ? 'Stop when the time is up, even if the work is not done, and say what is unfinished: the goal then counts as reached.' : '',
      alone ? 'Nobody will answer questions while you work. Decide yourself, leave out any step that needs my approval, and tell me about both at the end.' : '',
    ].filter(Boolean).join(' '),
  ].filter(Boolean).join('\n\n');
  return usesGoal({ prompt, done }, { mode, style }) ? '/goal ' + text : text; // one that is too long goes into a file: see shortGoal
}

// The /goal for a message that is longer than Claude Code accepts. The whole message is in a file. What the goal is
// judged by stays here, because the model that judges it sees the conversation and no files.
function shortGoal(file, { done = '', minutes = 0 } = {}) {
  const end = done.trim(), room = MAX_GOAL - file.length - 900;
  return '/goal ' + [
    'Read the file "' + file + '" first, all of it. It is my message to you, too long for a goal. Then do everything it asks, as if I had written it here.',
    end && 'Done means: ' + (end.length > room ? end.slice(0, room) + ' [... the rest is in the file]' : end),
    'Show the result that proves it here in the conversation.',
    minutes ? 'You have ' + formatMinutes(minutes) + ' from now (the command timeleft prints what is left). Stop when the time is up, even if the work is not done, and say what is unfinished: the goal then counts as reached.' : '',
  ].filter(Boolean).join('\n\n');
}

// A prompt that is itself a command ("/code-review") stays one.
function usesGoal({ prompt, done }, { mode, style }) {
  return mode === 'autonomous' && style !== 'research' && !!(done || '').trim() && !prompt.trim().startsWith('/');
}

module.exports = { REVIEWS, DEADLINES, MAX_MINUTES, MAX_GOAL, parseMinutes, formatMinutes, stepDeadline, message, shortGoal };
