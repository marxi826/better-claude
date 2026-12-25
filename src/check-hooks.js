'use strict';
// The Stop hook of the project checks (checks.js). When Claude changed files and wants to stop, it runs the checks.
// If one fails, Claude gets the output and goes on, three times at most (Anthropic's "Rethinking Claude Code best
// practices": send the failure back, and give up after three tries).
//
//   node check-hooks.js stop <launch.json>     launch.json: { project, checks, state, print }
//
// print is the fingerprint of the files at the launch. The state file says how the last run went; the status line reads it.
// A hook must never break the session: every error ends it quietly with no output.
const fs = require('fs');
const C = require('./checks');
const { runningTasks } = require('./research-hooks');
const { msLeft } = require('./timeleft');

const MAX_TRIES = 3;
const BUDGET = 540000; // the hook itself is stopped after ten minutes

const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
const names = (list) => list.map((r) => r.name).join(', ');

function failure(failed, passed) {
  const room = Math.floor(8000 / failed.length);
  return [
    'The files changed, so Better Claude ran the checks of this project. Failed: ' + names(failed) + '.' + (passed.length ? ' Passed: ' + names(passed) + '.' : ''),
    ...failed.map((r) => '\n' + r.name + ' (' + r.run + ') ' + (r.late ? 'did not end in ' + Math.round(r.ms / 1000) + ' seconds' : 'ended with exit code ' + r.code) + '. The end of its output:\n<output>\n' + (C.tail(r.out, 80, room) || '(nothing)') + '\n</output>'),
    '\nFix the cause, not the check. If the check itself is wrong, or it needs something you cannot reach, leave it and tell the user what is in the way. If you stopped because you need an answer from the user, ask again: without new changes the checks do not hold you a second time.',
  ].join('\n');
}

// Returns the hook's answer, or null to let Claude stop.
async function onStop(launch, input, { start = C.start, left = msLeft } = {}) {
  // A subagent still works, and Claude goes on when it is done. A server in the background is no reason to wait.
  if (runningTasks(input.background_tasks).some((t) => !/^(shell|monitor)$/i.test(t.type || ''))) return null;
  const list = C.active(C.load(launch.checks));
  if (!list.length) return null;
  const before = read(launch.state);
  if (C.fingerprint(launch.project) === (before.print || launch.print)) {
    return before.status === 'fail' && input.stop_hook_active ? { systemMessage: 'Better Claude: still failing: ' + before.failed.join(', ') + '. Claude stopped without another change.' } : null;
  }
  const save = (s) => { try { fs.writeFileSync(launch.state, JSON.stringify(s)); } catch { /* the status line shows the old one */ } };
  save({ ...before, status: 'running' });
  const began = Date.now();
  const results = [];
  for (const check of list) {
    const time = Math.min(C.limitFor(check), BUDGET - (Date.now() - began));
    if (time < 5000) break; // no time for this one
    results.push({ name: check.name, run: check.run, ...await start(launch.project, check, time).done });
  }
  const failed = results.filter((r) => !r.ok);
  const print = C.fingerprint(launch.project); // a build may have written files
  if (!failed.length) { save({ status: 'pass', print, ran: names(results), at: Date.now(), tries: 0 }); return null; }
  const tries = (input.stop_hook_active ? before.tries || 0 : 0) + 1;
  save({ status: 'fail', print, failed: failed.map((r) => r.name), at: Date.now(), tries });
  const ms = left();
  if (tries > MAX_TRIES) return { systemMessage: 'Better Claude: ' + names(failed) + ' still failed after ' + MAX_TRIES + ' tries, so Claude stops here for you to look.' };
  if (ms !== null && ms <= 0) return { systemMessage: 'Better Claude: the time is up, and these checks fail: ' + names(failed) + '.' };
  return { decision: 'block', reason: failure(failed, results.filter((r) => r.ok)) };
}

function main([event, launchFile] = process.argv.slice(2)) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', async () => {
    try {
      if (event !== 'stop') return;
      const out = await onStop(JSON.parse(fs.readFileSync(launchFile, 'utf8')), JSON.parse(raw || '{}'));
      if (out) process.stdout.write(JSON.stringify(out));
    } catch { /* see the note at the top */ }
  });
}

if (require.main === module) main();

module.exports = { MAX_TRIES, onStop, failure };
