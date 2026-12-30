'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const H = require('../src/research-hooks');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-hooks-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

function project(name, plans) {
  const p = path.join(dir, name);
  for (const [topic, text] of Object.entries(plans)) {
    fs.mkdirSync(path.join(p, 'research', topic), { recursive: true });
    fs.writeFileSync(path.join(p, 'research', topic, 'plan.md'), text);
  }
  fs.mkdirSync(p, { recursive: true });
  return p;
}

// Runs the hook as Claude Code does: the input JSON on stdin, the answer on stdout.
function hook(event, launch, input = {}) {
  const file = path.join(dir, 'launch-' + Math.random().toString(36).slice(2) + '.json');
  fs.writeFileSync(file, JSON.stringify(launch));
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'research-hooks.js'), event, file], { input: JSON.stringify(input), encoding: 'utf8' });
  return out.trim().startsWith('{') ? JSON.parse(out) : out;
}

test('openItems: "- [ ]" lines are open; done and blocked ones are not', () => {
  assert.deepStrictEqual(H.openItems('# Plan\n- [ ] market size\n- [x] players\n- [!] pricing: paywalled\n* [ ] rules\n1. [ ] trends\n- [ ]\n  - [ ] nested part\n'),
    ['market size', 'rules', 'trends', 'nested part']);
});

test('findPlans: only plans changed since the launch count', () => {
  const p = project('old-and-new', { old: '- [ ] stale', fresh: '- [ ] current' });
  const past = new Date(Date.now() - 3600e3);
  fs.utimesSync(path.join(p, 'research', 'old', 'plan.md'), past, past);
  assert.deepStrictEqual(H.findPlans(p, Date.now() - 60e3).map((x) => x.rel), ['research/fresh/plan.md']);
  assert.deepStrictEqual(H.findPlans(path.join(dir, 'missing'), 0), []);
});

test('stopDecision: open items keep the turn going and are named in the reason', () => {
  const plans = [{ rel: 'research/a/plan.md', text: '- [ ] one\n- [x] two\n- [ ] three' }];
  const { output, state } = H.stopDecision({ input: { stop_hook_active: false }, plans });
  assert.strictEqual(output.decision, 'block');
  assert.match(output.reason, /research\/a\/plan\.md\) still has open items: one; three\. Continue with them\./);
  assert.deepStrictEqual(state, { stalls: 0, open: 2 });
});

test('stopDecision: a finished or blocked plan, or a background task, lets the turn end', () => {
  assert.deepStrictEqual(H.stopDecision({ input: {}, plans: [{ rel: 'p', text: '- [x] a\n- [!] b: no access' }] }), { output: null, state: null });
  const open = [{ rel: 'p', text: '- [ ] a' }];
  // Claude Code wakes the model again when the task finishes.
  assert.strictEqual(H.stopDecision({ input: { background_tasks: [{ type: 'shell', status: 'running' }] }, plans: open }).output, null);
  assert.strictEqual(H.stopDecision({ input: { background_tasks: [{ type: 'shell', status: 'completed' }] }, plans: open }).output.decision, 'block');
});

test('stopDecision: three continuations in a row that close nothing end the run; progress resets the count', () => {
  const plans = (n) => [{ rel: 'p', text: Array.from({ length: n }, (_, i) => '- [ ] item ' + i).join('\n') }];
  let r = H.stopDecision({ input: { stop_hook_active: false }, plans: plans(3) });
  const outcomes = [];
  for (let i = 0; i < 3; i++) {
    r = H.stopDecision({ input: { stop_hook_active: true }, plans: plans(3), state: r.state });
    outcomes.push(r.output.decision || 'stop');
  }
  assert.deepStrictEqual(outcomes, ['block', 'block', 'stop']);
  assert.match(r.output.systemMessage, /3 open items, but 3 automatic continuations in a row closed none/);
  const closed = H.stopDecision({ input: { stop_hook_active: true }, plans: plans(2), state: { stalls: 2, open: 3 } });
  assert.deepStrictEqual([closed.output.decision, closed.state.stalls], ['block', 0]);
  const fresh = H.stopDecision({ input: { stop_hook_active: false }, plans: plans(3), state: { stalls: 3, open: 3 } });
  assert.strictEqual(fresh.output.decision, 'block', 'a new turn starts a new count');
});

test('the stop hook keeps its count per session in the state folder', () => {
  const p = project('counted', { topic: '- [ ] left' });
  const launch = { project: p, since: 0, stateDir: dir };
  assert.strictEqual(hook('stop', launch, { session_id: 'abc', stop_hook_active: false }).decision, 'block');
  assert.strictEqual(hook('stop', launch, { session_id: 'abc', stop_hook_active: true }).decision, 'block');
  assert.strictEqual(hook('stop', launch, { session_id: 'abc', stop_hook_active: true }).decision, 'block');
  assert.ok(hook('stop', launch, { session_id: 'abc', stop_hook_active: true }).systemMessage);
  fs.writeFileSync(path.join(p, 'research', 'topic', 'plan.md'), '- [x] left');
  assert.strictEqual(hook('stop', launch, { session_id: 'abc', stop_hook_active: true }), '');
  assert.ok(!fs.existsSync(H.stateFile(dir, 'abc')), 'a finished plan forgets the count');
});

test('compaction: the summary is told what to keep, and the plan comes back afterwards', () => {
  const p = project('compacted', { 'llm-pricing': '# Question\nWhat do the APIs cost?\n- [x] list providers\n- [ ] compare prices' });
  const launch = { project: p, since: 0, stateDir: dir };
  assert.match(hook('precompact', launch, {}), /keep: the path of the research plan research\/llm-pricing\/plan\.md; the parts of the plan that are still open/);
  assert.ok(hook('precompact', launch, {}).startsWith(require('../src/compact-hooks').KEEP), 'and the limits and corrections of the user, as in every style');
  const after = hook('start', launch, { source: 'compact' });
  assert.strictEqual(after.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(after.hookSpecificOutput.additionalContext, /research\/llm-pricing\/plan\.md:\n# Question\nWhat do the APIs cost\?\n- \[x\] list providers\n- \[ \] compare prices/);
  assert.strictEqual(hook('start', { project: path.join(dir, 'no-plan'), since: 0 }, {}), '', 'no plan: nothing to add');
});

test('a hook never breaks the session: bad input gives no output', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'research-hooks.js'), 'stop', path.join(dir, 'missing.json')], { input: 'not json', encoding: 'utf8' });
  assert.strictEqual(out, '');
});

test('stopDecision: when the time is up, the open items are reported and Claude is not sent back', () => {
  const plans = [{ rel: 'p', text: '- [ ] one\n- [ ] two' }];
  const { output } = H.stopDecision({ input: {}, plans, left: -1 });
  assert.ok(!output.decision && /time is up.*2 open items: one; two\./.test(output.systemMessage));
  assert.strictEqual(H.stopDecision({ input: {}, plans, left: 60000 }).output.decision, 'block');
  assert.strictEqual(H.stopDecision({ input: {}, plans: [], left: -1 }).output, null);
});
