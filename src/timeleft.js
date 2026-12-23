#!/usr/bin/env node
'use strict';
// The deadline of a session, and its command "timeleft". Better Claude puts src/bin on the session's PATH
// and the path of a small file in BETTER_CLAUDE_TIME: { end, total, warned }. The status line, this command
// and the hooks (time-hooks.js) share that file, so the deadline can change while the session runs.
//   timeleft          how much is left
//   timeleft 45m      a new deadline from now; "timeleft +30m" adds time, "timeleft none" removes it
const fs = require('fs');
const { formatMinutes, parseMinutes, MAX_MINUTES } = require('./brief');

function readTime(env = process.env) {
  try { return JSON.parse(fs.readFileSync(env.BETTER_CLAUDE_TIME, 'utf8')) || {}; } catch { /* none, or a session from before 2.4 */ }
  const end = Number(env.BETTER_CLAUDE_DEADLINE);
  return end ? { end } : {};
}

// minutes from now, 0 for none. add: on top of what is left. Returns the new state.
function setTime(minutes, { add = false, env = process.env, now = Date.now() } = {}) {
  if (!env.BETTER_CLAUDE_TIME) throw new Error('This session was not started by Better Claude 2.4 or later, so its deadline cannot change.');
  const old = readTime(env);
  const from = add && old.end > now ? old.end : now;
  const end = Math.min(from + minutes * 60000, now + MAX_MINUTES * 60000);
  const state = minutes ? { end, total: end - now } : {};
  fs.writeFileSync(env.BETTER_CLAUDE_TIME, JSON.stringify(state));
  return state;
}

// Milliseconds left, or null when the session has no deadline.
function msLeft(env = process.env, now = Date.now()) {
  const { end } = readTime(env);
  return end ? end - now : null;
}

function report(left) {
  if (left === null) return 'This session has no deadline.';
  if (left <= 0) return 'The time is up. Stop starting new work, leave everything in a working state and report.';
  return left < 60000 ? 'Less than 1 minute left.' : formatMinutes(Math.floor(left / 60000)) + ' left.';
}

module.exports = { msLeft, report, readTime, setTime };

if (require.main === module) {
  const text = process.argv.slice(2).join(' ').trim();
  try {
    if (text) {
      const minutes = parseMinutes(text.replace(/^\+/, ''));
      if (minutes === null) throw new Error('Write a time such as 45m, 2h, +30m or none (at most 24h).');
      setTime(minutes, { add: text.startsWith('+') });
    }
    // Half a second, so a new deadline of 45 minutes reads as 45.
    const left = msLeft();
    console.log((text && left !== null ? 'Deadline set. ' : '') + report(left === null ? null : left + (text ? 500 : 0)));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
