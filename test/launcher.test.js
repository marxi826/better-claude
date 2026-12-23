'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { banner, sessionEnv } = require('../src/launcher');

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const spec = (over = {}) => ({ model: { name: 'Opus 5.6', accent: '#c49bff' }, effort: 'high', mode: 'interactive', promptTokens: 900, cwd: 'C:\\p', session: 'new', ...over });

test('the session env drops the variables the spec unsets, in any letter case', () => {
  const env = sessionEnv({ env: { BETTER_CLAUDE: '1' }, unsetEnv: ['CLAUDE_CODE_EFFORT_LEVEL'] },
    { claude_code_effort_level: 'low', PATH: 'x' });
  assert.deepStrictEqual(env, { PATH: 'x', BETTER_CLAUDE: '1' });
  assert.deepStrictEqual(sessionEnv({ env: {} }, { PATH: 'x' }), { PATH: 'x' });
});

test('the banner says a resumed conversation keeps the prompt it started with', () => {
  assert.doesNotMatch(strip(banner(spec())), /started with/);
  assert.match(strip(banner(spec({ session: 'continue' }))), /keeps the system prompt it started with/);
});

test('the banner names the research style', () => {
  assert.match(strip(banner(spec({ style: 'research' }))), /research/);
});

test('a start that Windows refuses is reported, not swallowed', () => {
  const code = 'require("./src/launcher").run({ claude: process.execPath, args: ["x".repeat(40000)], cwd: process.cwd(), env: {}, model: { name: "Opus 5.6" }, mode: "interactive", effort: "auto", session: "new" })';
  const r = spawnSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /could not start Claude Code .*ENAMETOOLONG/);
});

test('the banner shows version warnings', () => {
  assert.match(strip(banner(spec({ warnings: ['Fable 5.2 needs Claude Code 2.1.321 or later.'] }))), /Fable 5\.2 needs Claude Code 2\.1\.321 or later/);
});

test('addPath goes first on PATH, whatever its letter case; the banner shows the deadline', () => {
  assert.deepStrictEqual(sessionEnv({ env: {}, addPath: 'C:\\bin' }, { Path: 'x' }), { Path: 'C:\\bin;x' });
  assert.match(strip(banner(spec({ minutes: 90 }))), /deadline 1 hour 30 minutes/);
  assert.doesNotMatch(strip(banner(spec())), /deadline/);
});
