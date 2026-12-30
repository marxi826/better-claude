'use strict';
const test = require('node:test');
const assert = require('node:assert');
const B = require('../src/brief');
const { msLeft, report } = require('../src/timeleft');

test('a small task stays exactly the prompt', () => {
  assert.strictEqual(B.message({ prompt: ' Fix the login button. ' }), 'Fix the login button.');
});

test('a brief: prompt, done, review and deadline, in this order', () => {
  const t = B.message({ prompt: 'Build it.', done: 'it runs.', review: 'critic', minutes: 60 });
  const at = ['Build it.', 'Done means: it runs.', 'Get a rough version working', 'Have a fresh "reviewer" subagent critique', 'You have 1 hour from now (the command timeleft'].map((s) => t.indexOf(s));
  assert.ok(at.every((x, i) => x >= 0 && (!i || x > at[i - 1])), t);
  assert.ok(!t.includes('Nobody will answer') && !t.includes('{first}'));
});

test('a follow-up improves what is there: no rough version first', () => {
  const t = B.message({ prompt: 'Bigger pictures.', review: 'critic', followup: true });
  assert.ok(t.includes('\n\nSpend most of your time looking') && !t.includes('rough version'));
});

test('autonomous: nobody answers, and a "done" becomes a /goal', () => {
  const auto = { mode: 'autonomous', style: 'normal' };
  const t = B.message({ prompt: 'Migrate it.', done: 'all tests pass.' }, auto);
  assert.ok(t.startsWith('/goal Migrate it.') && t.includes('Nobody will answer questions'));
  assert.ok(!B.message({ prompt: 'Migrate it.' }, auto).startsWith('/goal'), 'nothing to check');
  assert.ok(!B.message({ prompt: 'Find out.', done: 'a report.' }, { mode: 'autonomous', style: 'research' }).startsWith('/goal'), 'research has its own hook');
  assert.ok(B.message({ prompt: '/code-review', done: 'x.' }, auto).startsWith('/code-review'));
  assert.ok(B.message({ prompt: 'x'.repeat(B.MAX_GOAL), done: 'y.' }, auto).startsWith('/goal'), 'a long one stays a goal: core puts it into a file');
});

test('times: read, write and step', () => {
  for (const [text, want] of [['90', 90], ['45m', 45], ['1h30m', 90], ['1.5 hours', 90], ['2h', 120], ['30 min', 30], ['none', 0], ['', null], ['soon', null], ['99h', null]]) assert.strictEqual(B.parseMinutes(text), want, text);
  assert.deepStrictEqual([60, 1, 90, 121].map(B.formatMinutes), ['1 hour', '1 minute', '1 hour 30 minutes', '2 hours 1 minute']);
  assert.deepStrictEqual([B.stepDeadline(75, 1), B.stepDeadline(75, -1), B.stepDeadline(480, 1), B.stepDeadline(0, -1)], [120, 60, 0, 480]);
});

test('timeleft says how much is left, and when the time is up', () => {
  assert.strictEqual(report(msLeft({ BETTER_CLAUDE_DEADLINE: String(1000 + 41.5 * 60000) }, 1000)), '41 minutes left.');
  assert.match(report(20000), /Less than 1 minute/);
  assert.match(report(-1), /time is up/);
  assert.match(report(msLeft({})), /no deadline/);
});

test('a goal with a deadline ends when the time is up', () => {
  const brief = { prompt: 'x', done: 'y.', minutes: 30 };
  assert.match(B.message(brief, { mode: 'autonomous', style: 'normal' }), /Stop when the time is up/);
  assert.doesNotMatch(B.message(brief, { mode: 'interactive', style: 'normal' }), /Stop when the time is up/);
});

test('the goal for a long message: short enough, with what it is judged by', () => {
  const file = 'C:/data/message.md';
  const t = B.shortGoal(file, { done: 'all tests pass.', minutes: 30 });
  assert.ok(t.startsWith('/goal Read the file "' + file + '"') && t.includes('Done means: all tests pass.') && t.includes('Stop when the time is up') && t.includes('30 minutes'));
  assert.ok(!B.shortGoal(file).includes('Done means') && !B.shortGoal(file).includes('time is up'));
  assert.ok(B.shortGoal(file, { done: 'y'.repeat(9000), minutes: 95 }).length - '/goal '.length <= B.MAX_GOAL);
});
