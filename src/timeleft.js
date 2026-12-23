#!/usr/bin/env node
'use strict';
// The "timeleft" command of a session with a deadline: prints how much time is left. Better Claude
// puts src/bin on the session's PATH and the end time in BETTER_CLAUDE_DEADLINE (milliseconds).
const { formatMinutes } = require('./brief');

// Milliseconds left, or null when the session has no deadline.
function msLeft(env = process.env, now = Date.now()) {
  const end = Number(env.BETTER_CLAUDE_DEADLINE);
  return end ? end - now : null;
}

function report(left) {
  if (left === null) return 'This session has no deadline.';
  if (left <= 0) return 'The time is up. Stop starting new work, leave everything in a working state and report.';
  return left < 60000 ? 'Less than 1 minute left.' : formatMinutes(Math.floor(left / 60000)) + ' left.';
}

module.exports = { msLeft, report };

if (require.main === module) console.log(report(msLeft()));
