#!/usr/bin/env node
'use strict';
// The handover of the /fresh skill: Claude writes it to a file of this session, and after /clear a hook gives it
// to the new conversation, once.
//   node handover.js          prints the path of the file (the command "handover" in src/bin)
//   node handover.js start    the SessionStart hook for /clear
const fs = require('fs');

const MAX_AGE = 24 * 3600000;

function take(env = process.env, now = Date.now()) {
  const file = env.BETTER_CLAUDE_HANDOVER;
  if (!file || !fs.existsSync(file)) return null;
  const old = now - fs.statSync(file).mtimeMs > MAX_AGE;
  const text = fs.readFileSync(file, 'utf8').trim();
  fs.renameSync(file, file.replace(/\.md$/, '') + '.used.md'); // only the next conversation gets it
  if (!text || old) return null;
  return {
    systemMessage: 'Better Claude: the handover is loaded. Write "go" to start with the next step',
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: 'The user cleared the conversation to start clean. This is the handover from the conversation before. If the user writes only "go" or the like, do its next step. If they ask for something else, do that, and use the handover only as background. The files in the project are the truth if they differ.\n\n<handover>\n' + text + '\n</handover>',
    },
  };
}

module.exports = { take };

if (require.main === module) {
  if (process.argv[2] === 'start') {
    try { const out = take(); if (out) process.stdout.write(JSON.stringify(out)); } catch { /* a hook must never break the session */ }
  } else if (process.env.BETTER_CLAUDE_HANDOVER) console.log(process.env.BETTER_CLAUDE_HANDOVER);
  else { console.error('This session was not started by Better Claude 2.5 or later.'); process.exitCode = 1; }
}
