'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const H = require('../src/time-hooks');
const { setTime, readTime, msLeft } = require('../src/timeleft');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcc-time-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const session = () => ({ BETTER_CLAUDE_TIME: path.join(dir, ++n + '.json') });
const MIN = 60000;

test('a time limit in the user\'s words', () => {
  const set = { 'you have 30 minutes, fix the page': 30, 'now he have 2 hours': 120, 'deadline 1h30m': 90, 'Deadline is 45 min': 45, 'set the deadline to 2 hours please': 120, 'continue for 1.5 hours': 90,
    'finish it in half an hour': 30, 'work on it for an hour': 60, "you've got 20m": 20, '15 minutes max': 15, 'keep going, 1 hour time limit': 60, 'u have 1 hour and 15 minutes': 75 };
  for (const [text, minutes] of Object.entries(set)) assert.deepStrictEqual(H.timeFrom(text), { minutes, add: false }, text);
  const add = { 'another 30 minutes': 30, 'take 1 more hour': 60, 'give it 20 more minutes': 20, 'add 15 min': 15, '30 min more': 30, 'extend the deadline by 1 hour': 60 };
  for (const [text, minutes] of Object.entries(add)) assert.deepStrictEqual(H.timeFrom(text), { minutes, add: true }, text);
  for (const text of ['no deadline', 'remove the deadline', 'continue without a deadline']) assert.deepStrictEqual(H.timeFrom(text), { minutes: 0, add: false }, text);
});

test('other times are not a time limit', () => {
  for (const text of ['continue', 'the build takes 5 minutes, make it faster', 'show the last 24 hours in the chart', 'you have a bug from 2 hours ago', 'the token expires after 30 minutes', 'cache it for 10 minutes',
    'you have 5 min timeout set in config', 'add a 15 minute delay', 'make the video 2 min long', '<pasted_content id="a">you have 30 minutes</pasted_content id="a"> what is this?', '```\ndeadline 2h\n``` explain'])
    assert.strictEqual(H.timeFrom(text), null, text);
});

test('a new message after the time is up drops the old deadline; a new limit replaces it', () => {
  const env = session();
  setTime(10, { env, now: 0 });
  const over = H.onPrompt('ok, now make the button blue', env, 11 * MIN);
  assert.match(over.hookSpecificOutput.additionalContext, /no longer counts/);
  assert.strictEqual(msLeft(env), null);
  const next = H.onPrompt('you have 30 minutes', env, 12 * MIN);
  assert.match(next.systemMessage, /deadline in 30 minutes/);
  assert.strictEqual(msLeft(env, 12 * MIN), 30 * MIN);
  H.onPrompt('take another 15 minutes', env, 22 * MIN);
  assert.strictEqual(msLeft(env, 22 * MIN), 35 * MIN);
  assert.match(H.onPrompt('go on', env, 22 * MIN).hookSpecificOutput.additionalContext, /35 minutes left/);
  H.onPrompt('no deadline', env, 23 * MIN);
  assert.strictEqual(msLeft(env), null);
  assert.strictEqual(H.onPrompt('go on', env), null);
});

test('messages from Claude Code itself and from bcc do not touch the deadline', () => {
  const env = session();
  setTime(10, { env, now: 0 });
  assert.strictEqual(H.onPrompt('<task-notification>\nyou have 5 minutes</task-notification>', env, 11 * MIN), null);
  assert.strictEqual(H.onPrompt('Build it.\n\nYou have 2 hours from now (the command timeleft prints what is left).', env, 0), null);
  assert.strictEqual(readTime(env).end, 10 * MIN);
});

test('while it works, Claude hears once that time is short and once that it is up; subagents never', () => {
  const env = session();
  setTime(60, { env, now: 0 });
  const said = [10, 49, 51, 55, 61, 62].map((m) => { const o = H.onTools(env, m * MIN); return o && o.hookSpecificOutput.additionalContext; });
  assert.deepStrictEqual(said.map(Boolean), [false, false, true, false, true, false]);
  assert.match(said[2], /9 minutes left\. Start nothing big/);
  assert.match(said[4], /time is up/);
  setTime(1, { env, now: 0 });
  assert.strictEqual(H.run('tools', { agent_id: 'a1' }, env), null);
});

test('the command changes the deadline, and the hook script answers in JSON', () => {
  const env = { ...process.env, ...session() };
  const js = (f, args, input = '') => execFileSync(process.execPath, [path.join(__dirname, '..', 'src', f), ...args], { env, input, encoding: 'utf8' });
  assert.match(js('timeleft.js', ['45m']), /Deadline set\. 45 minutes left/);
  assert.match(js('timeleft.js', ['+15m']), /1 hour left/);
  assert.match(js('timeleft.js', ['none']), /no deadline/);
  assert.throws(() => js('timeleft.js', ['soon']), /Write a time/);
  assert.match(JSON.parse(js('time-hooks.js', ['prompt'], JSON.stringify({ prompt: 'you have 1 hour' }))).systemMessage, /1 hour/);
  assert.strictEqual(js('time-hooks.js', ['prompt'], 'not json'), '');
});
