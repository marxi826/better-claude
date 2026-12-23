'use strict';
// What Claude still knows after a compaction (Claude Code runs these hooks, see core.sessionSettings).
//   node compact-hooks.js pre     before it: tells the summary what must not get lost
//   node compact-hooks.js start   after it: gives Claude the user's own messages again, word for word
// Claude Code's summary is written by a model and can drop a wish or a limit. The transcript on disk keeps everything.
// A hook must never break the session: every error ends it quietly with no output.
const fs = require('fs');
const path = require('path');

const MAX_ALL = 8000; // Claude Code shortens hook output from 10,000 characters
const MAX_ONE = 2500;

const KEEP = 'In the summary, keep: what the user asked for and what done means; every limit, decision and correction of the user, in their words; what is finished and checked, what is half done, and what is still open; approaches that failed and why; the files that matter; the commands that run and test the work; and which subagents or background commands are still running and what each one does.';

// The words of one transcript entry when the user typed them, else null.
function typed(entry) {
  if (!entry || entry.type !== 'user' || entry.isMeta || entry.isSidechain || entry.isCompactSummary || !entry.message) return null;
  const c = entry.message.content;
  if (Array.isArray(c) && c.some((x) => x.type === 'tool_result')) return null;
  const text = (typeof c === 'string' ? c : (c || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n')).trim();
  const command = text.match(/<command-name>\s*(\/[^<\s]+)\s*<\/command-name>/);
  if (command) {
    const args = (text.match(/<command-args>([\s\S]*?)<\/command-args>/) || [])[1];
    return args && args.trim() && !/^\/(compact|model|effort|autocompact|rename)$/.test(command[1]) ? command[1] + ' ' + args.trim() : null;
  }
  if (!text || /^<(?!pasted_content|ide_)[a-z][\w-]*[\s>]/.test(text) || text.startsWith('[Request interrupted')) return null;
  return text;
}

function userMessages(file) {
  const all = [];
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!l.includes('"user"')) continue;
    try { const t = typed(JSON.parse(l)); if (t && t !== all[all.length - 1]) all.push(t); } catch { /* a half-written line */ }
  }
  return all;
}

const short = (t) => (t.length > MAX_ONE ? t.slice(0, MAX_ONE - 500) + '\n[...]\n' + t.slice(-450) : t);

// The first message holds the task, and the newest ones hold the corrections: when room is short, the middle goes.
function pick(messages) {
  const list = messages.map((t, i) => (i + 1) + '. ' + short(t));
  if (!list.length) return { text: '', left: 0 };
  const last = [];
  let size = list[0].length;
  for (let i = list.length - 1; i > 0 && size + list[i].length <= MAX_ALL; i--) { last.unshift(list[i]); size += list[i].length + 2; }
  const left = list.length - 1 - last.length;
  return { text: [list[0], ...(left ? ['[' + left + ' messages left out here]'] : []), ...last].join('\n\n'), left };
}

function afterCompact({ transcript_path: file, cwd }) {
  const { text } = pick(userMessages(file));
  if (!text) return null;
  const notes = cwd && fs.existsSync(path.join(cwd, 'PROGRESS.md')) ? ' Read PROGRESS.md before you go on.' : '';
  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: 'Better Claude: this conversation was just compacted. Below are the user\'s own messages, oldest first. They are here so that no wish, limit or correction gets lost; most of them are done already, so go on where the summary says the work stands, and do not start over. Where two disagree, the newer one counts. The whole conversation is in ' + file + ' (one JSON object per line, large): when a detail is missing, search it for a word instead of guessing.' + notes + '\n\n<user_messages>\n' + text + '\n</user_messages>',
    },
  };
}

module.exports = { KEEP, typed, userMessages, pick, afterCompact };

if (require.main === module) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    try {
      const out = process.argv[2] === 'pre' ? KEEP : afterCompact(JSON.parse(raw));
      if (out) process.stdout.write(typeof out === 'string' ? out : JSON.stringify(out));
    } catch { /* see the note at the top */ }
  });
}
