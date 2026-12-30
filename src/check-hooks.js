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

// What did not run, and why, for the user. A check without a result never counts as passed.
function notRun(open) {
  const because = (why) => open.filter((p) => p.why === why);
  return [
    because('time').length && 'the time is up, so these checks did not run: ' + names(because('time')) + '.',
    because('budget').length && 'no room was left for these checks: ' + names(because('budget')) + '. They run first when Claude stops again.',
    because('script').length && 'the script behind these checks changed, so they wait for you: ' + names(because('script')) + '. Look at them with /check in bcc.',
  ].filter(Boolean).join(' ');
}

function failure(failed, passed, open = []) {
  const room = Math.floor(8000 / failed.length);
  return [
    'The files changed, so Better Claude ran the checks of this project. Failed: ' + names(failed) + '.' + (passed.length ? ' Passed: ' + names(passed) + '.' : '') + (open.length ? ' Not run: ' + names(open) + '.' : ''),
    ...failed.map((r) => '\n' + r.name + ' (' + r.run + ') ' + (r.late ? 'did not end in ' + Math.round(r.ms / 1000) + ' seconds' : 'ended with exit code ' + r.code) + '. The end of its output:\n<output>\n' + (C.tail(r.out, 80, room) || '(nothing)') + '\n</output>'),
    '\nFix the cause, not the check. If the check itself is wrong, or it needs something you cannot reach, leave it and tell the user what is in the way. If you stopped because you need an answer from the user, ask again: without new changes the checks do not hold you a second time.',
  ].join('\n');
}

// Returns the hook's answer, or null to let Claude stop.
// The state: { status: running | pass | partial | stale | fail, print, ran, open, wrote, failed, tries }.
//   partial   nothing failed, but the checks in "open" have no result yet
//   stale     nothing failed, but files changed while the checks ran, so the result may be for older files
async function onStop(launch, input, { start = C.start, left = msLeft, clock = Date.now } = {}) {
  // A subagent still works, and Claude goes on when it is done. A server in the background is no reason to wait.
  if (runningTasks(input.background_tasks).some((t) => !/^(shell|monitor)$/i.test(t.type || ''))) return null;
  const list = C.active(C.load(launch.checks));
  if (!list.length) return null;
  const before = read(launch.state);
  const files = C.snapshot(launch.project);
  const same = C.printOf(files) === (before.print || launch.print);
  if (same && before.status === 'fail') return input.stop_hook_active ? { systemMessage: 'Better Claude: still failing: ' + before.failed.join(', ') + '. Claude stopped without another change.' } : null;

  // What had no result last time comes first. Without a change, only that is left to do.
  const waiting = new Set((before.open || []).map((p) => p.run));
  const todo = [...list.filter((c) => waiting.has(c.run)), ...(same ? [] : list.filter((c) => !waiting.has(c.run)))];
  const timeUp = () => { const ms = left(); return ms !== null && ms <= 0; };
  const ready = (c) => !C.changedScript(launch.project, c);
  if (same && (timeUp() || !todo.some(ready))) return null; // nothing new to do, and the user knows

  const save = (s) => { try { fs.writeFileSync(launch.state, JSON.stringify(s)); } catch { /* the status line shows the old one */ } };
  save({ ...before, status: 'running' });
  const began = clock();
  const results = [], open = [];
  for (const check of todo) {
    const later = (why) => open.push({ name: check.name, run: check.run, why });
    const limit = C.limitFor(check), room = BUDGET - (clock() - began);
    if (!ready(check)) { later('script'); continue; }
    if (timeUp()) { later('time'); continue; } // read each time: the deadline can move while the checks run
    if (room < 5000) { later('budget'); continue; }
    const r = await start(launch.project, check, Math.min(limit, room)).done;
    if (r.late && room < limit) { later('budget'); continue; } // it got less than its own time, so this is no failure
    results.push({ name: check.name, run: check.run, ...r });
  }
  const failed = results.filter((r) => !r.ok);
  const after = C.snapshot(launch.project);
  const wrote = C.changedFiles(files, after);
  if (!failed.length) {
    // A build may write files, and those are the same ones every time. Anything else is an edit that no check has seen.
    const known = new Set(before.wrote || []);
    const stale = wrote.some((f) => !known.has(f));
    const ran = [...(same ? before.ran || [] : []), ...results.map((r) => r.name)];
    save({ status: stale ? 'stale' : open.length ? 'partial' : 'pass', print: C.printOf(stale ? files : after), ran, open, wrote, at: clock(), tries: 0 });
    return open.length ? { systemMessage: 'Better Claude: ' + ran.length + ' of ' + list.length + ' checks passed; ' + notRun(open) } : null;
  }
  const tries = (input.stop_hook_active ? before.tries || 0 : 0) + 1;
  save({ status: 'fail', print: C.printOf(after), failed: failed.map((r) => r.name), open, wrote, at: clock(), tries });
  if (tries > MAX_TRIES) return { systemMessage: 'Better Claude: ' + names(failed) + ' still failed after ' + MAX_TRIES + ' tries, so Claude stops here for you to look.' };
  if (timeUp()) return { systemMessage: 'Better Claude: the time is up, and these checks fail: ' + names(failed) + '.' + (open.length ? ' Not run: ' + names(open) + '.' : '') };
  return { decision: 'block', reason: failure(failed, results.filter((r) => r.ok), open) };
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

module.exports = { MAX_TRIES, BUDGET, onStop, failure };
