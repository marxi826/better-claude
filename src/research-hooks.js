'use strict';
// Hooks for the research style. Better Claude passes them to Claude Code for one session
// with --settings; they read the hook input (JSON) on stdin.
//
//   node research-hooks.js stop <launch.json>        Autonomous mode: while plan.md has open items, the
//                                                    turn goes on (Opus 5.5 guide, "Unattended agentic runs")
//   node research-hooks.js precompact <launch.json>  tells the compaction summary what to keep
//   node research-hooks.js start <launch.json>       after a compaction: puts the plan back into the context
//
// launch.json: { project, since, stateDir }. A plan counts only when it changed after "since" (the
// launch), so an old research folder in the project never keeps a new session going.
// A hook must never break the session: every error ends it quietly with no output.
const fs = require('fs');
const path = require('path');
const { KEEP } = require('./compact-hooks');
const { msLeft } = require('./timeleft');

const RESEARCH_DIR = 'research';
// The Opus 5.5 guide: stop after two or three automatic continuations, so a run that is
// really stuck ends and can be reviewed. Here: three in a row that close no item.
const MAX_STALLS = 3;
const MAX_PLAN_CHARS = 6000;

function findPlans(project, since = 0) {
  const root = path.join(project, RESEARCH_DIR);
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { return []; }
  const plans = [];
  for (const d of dirs) {
    const file = path.join(root, d.name, 'plan.md');
    try {
      const st = fs.statSync(file);
      if (st.mtimeMs >= since) plans.push({ rel: RESEARCH_DIR + '/' + d.name + '/plan.md', text: fs.readFileSync(file, 'utf8'), mtimeMs: st.mtimeMs });
    } catch { /* no plan in this folder */ }
  }
  return plans.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// Checklist lines that are still open: "- [ ] part" (also "*", "+" and "1."). "[x]" is done, "[!]" is blocked.
function openItems(text) {
  return String(text || '').split(/\r?\n/)
    .map((l) => l.match(/^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s+(.*\S)/))
    .filter(Boolean).map((m) => m[1]);
}

// Background shell commands and subagents the model started. When the turn ends while one
// runs, Claude Code wakes the model again when it finishes, so that stop is not early.
function runningTasks(tasks) {
  return (Array.isArray(tasks) ? tasks : []).filter((t) => t && (!t.status || /running|pending|starting/i.test(String(t.status))));
}

// The Stop decision. state: what this session's earlier stops saw ({ stalls, open }), or null.
// Returns { output, state }: output is the hook's JSON answer (null lets the turn end).
// left: milliseconds to the deadline, null without one.
function stopDecision({ input = {}, plans = [], state = null, left = null }) {
  if (runningTasks(input.background_tasks).length) return { output: null, state };
  const open = plans.flatMap((p) => openItems(p.text).map((item) => ({ item, plan: p.rel })));
  if (!open.length) return { output: null, state: null };
  if (left !== null && left <= 0) {
    return { output: { systemMessage: 'Better Claude: the time is up, and the research plan still has ' + open.length + ' open item' + (open.length === 1 ? '' : 's') + ': ' + open.slice(0, 8).map((o) => o.item).join('; ') + (open.length > 8 ? '; and ' + (open.length - 8) + ' more' : '') + '.' }, state };
  }
  const before = state || { stalls: 0, open: Infinity };
  // A stop the model chose itself starts a new count, and so does a continuation that closed an item.
  const progress = !input.stop_hook_active || open.length < before.open;
  const stalls = progress ? 0 : before.stalls + 1;
  const next = { stalls, open: open.length };
  if (stalls >= MAX_STALLS) {
    return { output: { systemMessage: 'Better Claude: the research plan still has ' + open.length + ' open item' + (open.length === 1 ? '' : 's') + ', but ' + MAX_STALLS + ' automatic continuations in a row closed none of them, so the session stops here for you to review.' }, state: next };
  }
  const plansNamed = [...new Set(open.map((o) => o.plan))].join(', ');
  const shown = open.slice(0, 8).map((o) => o.item).join('; ') + (open.length > 8 ? '; and ' + (open.length - 8) + ' more' : '');
  return {
    output: { decision: 'block', reason: 'Your research plan (' + plansNamed + ') still has open items: ' + shown + '. Continue with them. If one is blocked, or the user asked you to stop, mark it "- [!] part: reason" in the plan and say what is blocking it.' },
    state: next,
  };
}

function compactInstructions(plans) {
  const where = plans.length ? 'the research plan' + (plans.length > 1 ? 's ' : ' ') + plans.map((p) => p.rel).join(', ') : 'the research folder under research/';
  return 'This session does research for the user. In the summary, keep: the path of ' + where + '; the parts of the plan that are still open; the current hypotheses and how sure you are of each; which researcher subagents are still running and what each one covers; and the decisions made so far.';
}

function afterCompact(plans) {
  if (!plans.length) return null;
  const shown = plans.map((p) => p.rel + ':\n' + (p.text.length > MAX_PLAN_CHARS ? p.text.slice(0, MAX_PLAN_CHARS) + '\n[... the rest is in the file]' : p.text)).join('\n\n');
  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: 'Better Claude: your context was just compacted. Your research plan is below. The notes, sources and claims are in the same folder: read what you need from there before you continue.\n\n' + shown,
    },
  };
}

function stateFile(stateDir, sessionId) {
  return path.join(stateDir, 'research-' + String(sessionId || 'session').replace(/[^\w-]/g, '') + '.json');
}

function run(event, launch, input) {
  const plans = findPlans(launch.project, launch.since);
  // This hook stands in for the one of the other styles, so it says what that one says too.
  if (event === 'precompact') return KEEP + '\n\n' + compactInstructions(plans);
  if (event === 'start') return afterCompact(plans);
  if (event !== 'stop' || !launch.stateDir) return null;
  const file = stateFile(launch.stateDir, input.session_id);
  let state = null;
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first stop of this session */ }
  const { output, state: next } = stopDecision({ input, plans, state, left: msLeft() });
  try {
    if (next) fs.writeFileSync(file, JSON.stringify(next));
    else fs.rmSync(file, { force: true });
  } catch { /* the count is a help, not a requirement */ }
  return output;
}

function main(argv = process.argv.slice(2)) {
  const [event, launchFile] = argv;
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { raw += d; });
  process.stdin.on('end', () => {
    try {
      const launch = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
      const out = run(event, launch, JSON.parse(raw || '{}'));
      if (out) process.stdout.write(typeof out === 'string' ? out : JSON.stringify(out));
    } catch { /* see the note at the top */ }
  });
}

if (require.main === module) main();

module.exports = { RESEARCH_DIR, MAX_STALLS, findPlans, openItems, runningTasks, stopDecision, compactInstructions, afterCompact, stateFile, run };
