'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const U = require('../src/update');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bcc-update-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const commit = (cwd, text) => { fs.writeFileSync(path.join(cwd, 'v.txt'), text); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', text); };

test('newer compares numbers, not text', () => {
  assert.deepStrictEqual([U.newer('2.10.0', '2.9.9'), U.newer('2.4.0', '2.4.0'), U.newer('2.3.9', '2.4.0'), U.newer('3.0.0', '2.9.0')], [true, false, false, true]);
});

test('a cloned folder is pulled only on main, clean and without own commits', async () => {
  const origin = path.join(dir, 'origin'), copy = path.join(dir, 'copy');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main'); commit(origin, 'one');
  git(dir, 'clone', '-q', origin, copy); commit(origin, 'two');
  const go = () => U.update({ current: '1.0.0', root: copy, getLatest: async () => '1.1.0' });
  const text = () => fs.readFileSync(path.join(copy, 'v.txt'), 'utf8');
  fs.writeFileSync(path.join(copy, 'mine.txt'), 'x');
  let u = await go();
  assert.deepStrictEqual([u.status, text(), /changes of your own/.test(u.why)], ['available', 'one', true]);
  fs.rmSync(path.join(copy, 'mine.txt'));
  git(copy, 'switch', '-qc', 'work');
  assert.match((await go()).why, /another branch/);
  git(copy, 'switch', '-q', 'main');
  assert.deepStrictEqual([(await go()).status, text()], ['updated', 'two']);
  commit(copy, 'own'); commit(origin, 'three');
  u = await go();
  assert.deepStrictEqual([u.status, text(), /commits of its own/.test(u.why)], ['available', 'own', true]);
});

test('npm copies are installed again; the newest version does nothing; failures are told', async () => {
  const calls = [];
  const run = async (cmd, args) => { calls.push(args.join(' ')); };
  const opts = { current: '1.0.0', root: path.join('C:', 'npm', 'node_modules', 'better-claude'), run };
  assert.strictEqual((await U.update({ ...opts, getLatest: async () => '1.0.1' })).status, 'updated');
  assert.match(calls[0], /npm install -g --allow-git=all github:marxi826\/better-claude$/);
  assert.strictEqual((await U.update({ ...opts, getLatest: async () => '1.0.0' })).status, 'current');
  assert.strictEqual(calls.length, 1);
  const bad = await U.update({ ...opts, getLatest: async () => '1.0.1', run: async () => { throw new Error('EPERM'); } });
  assert.deepStrictEqual([bad.status, bad.why], ['available', 'EPERM']);
});
