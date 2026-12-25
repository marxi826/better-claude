'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const C = require('../src/checks');
const H = require('../src/check-hooks');
const { checksText } = require('../src/statusline');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-checks-'));
const data = path.join(root, 'data');
const node = '"' + process.execPath + '"';
let count = 0;
function project(checks, approved = 1) {
  const dir = path.join(root, 'p' + ++count);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'app.js'), 'process.exit(0)');
  if (checks) C.store(C.fileOf(data, dir), { approved, checks: checks.map((c) => ({ what: 'x', on: true, ...c })), missing: '' });
  return dir;
}
const launchOf = (dir) => ({ project: dir, checks: C.fileOf(data, dir), state: path.join(root, path.basename(dir) + '.state.json'), print: C.fingerprint(dir) });
const change = (dir, text) => fs.writeFileSync(path.join(dir, 'app.js'), text);
const APP = { name: 'tests', run: node + ' app.js' };

test('the answer of Opus: only complete checks, five at most, and none that changes things for good', () => {
  const good = (i) => ({ name: 'c' + i, run: 'npm run c' + i, what: 'w' });
  const bad = ['git push', 'npm publish', 'npm run deploy', 'npm install && npm test', 'del /q x', 'rm -rf dist', 'eslint . --fix', 'vitest --watch', 'curl http://x'].map((run) => ({ name: 'bad', run, what: 'w' }));
  assert.deepStrictEqual(C.readChecks({ checks: [...bad, { name: 'x' }, null, good(1), good(1), good(2)], missing: 'much' }), { checks: [{ ...good(1), on: true }, { ...good(2), on: true }], missing: 'much' });
  assert.strictEqual(C.readChecks({ checks: [1, 2, 3, 4, 5, 6, 7].map(good) }).checks.length, C.MAX);
  assert.deepStrictEqual(C.readChecks(null), { checks: [], missing: '' });
  assert.strictEqual(C.readChecks({ checks: [{ name: 'format', run: 'prettier --check .', what: 'w' }] }).checks.length, 1);
});

test('nothing runs before the user turned it on; the first run keeps only what passes', async () => {
  const dir = project([APP, { name: 'lint', run: node + ' -e "console.log(\'3 problems\');process.exit(1)"' }], 0);
  assert.strictEqual(C.state(data, dir).status, 'found');
  assert.deepStrictEqual(C.active(C.load(C.fileOf(data, dir))), []);
  const seen = [];
  const st = await C.run({ dataDir: data, dir, first: true, onProgress: (p) => seen.push(p.name) }).done;
  assert.deepStrictEqual(seen, ['tests', 'lint']);
  assert.strictEqual(st.status, 'on');
  assert.deepStrictEqual(st.checks.map((c) => [c.on, c.ok, c.out]), [[true, true, ''], [false, false, '3 problems']]);
  assert.strictEqual(C.toggle(data, dir, 0).status, 'off');
  assert.strictEqual(C.state(data, os.homedir()).status, 'big');
  assert.strictEqual(C.state(data, project(null)).status, 'none');
  assert.deepStrictEqual(fs.readdirSync(dir), ['app.js'], 'nothing is written into the project');
});

test('a check that hangs is stopped with everything it started', async () => {
  const mark = path.join(root, 'alive.txt');
  const code = 'setInterval(()=>require("fs").writeFileSync(' + JSON.stringify(mark.replace(/\\/g, '/')) + ',String(Date.now())),50)';
  const file = path.join(root, 'hang.js');
  fs.writeFileSync(file, code);
  const r = await C.start(root, { run: node + ' hang.js' }, 1500).done;
  assert.deepStrictEqual([r.ok, r.late], [false, true]);
  await new Promise((f) => setTimeout(f, 300));
  const last = fs.readFileSync(mark, 'utf8');
  await new Promise((f) => setTimeout(f, 400));
  assert.strictEqual(fs.readFileSync(mark, 'utf8'), last, 'the program itself has ended, not only cmd.exe');
});

test('a check does not see the Claude session, and its output is plain text', async () => {
  assert.deepStrictEqual(Object.keys(C.checkEnv({ PATH: 'x', BETTER_CLAUDE_TIME: '1', CLAUDECODE: '1', Claude_Project_Dir: 'y' })).sort(), ['CI', 'NO_COLOR', 'PATH', 'PYTHONIOENCODING']);
  assert.strictEqual(C.plain('\x1b[31mred\x1b[0m\r\n10%\r50%\r100%\n'), 'red\n100%\n');
});

test('stop: no change, no run; a failure sends Claude back with the output; fixed means done', async () => {
  const dir = project([APP]);
  const launch = launchOf(dir);
  assert.strictEqual(await H.onStop(launch, {}), null);
  assert.ok(!fs.existsSync(launch.state), 'nothing ran');
  fs.writeFileSync(path.join(dir, 'notes.md'), 'x');
  assert.strictEqual(await H.onStop(launch, {}), null);
  assert.ok(!fs.existsSync(launch.state), 'a text is no reason to run');

  change(dir, 'console.error("expected 2, got 3");process.exit(1)');
  const out = await H.onStop(launch, {});
  assert.strictEqual(out.decision, 'block');
  assert.match(out.reason, /Failed: tests\.[\s\S]*exit code 1[\s\S]*expected 2, got 3[\s\S]*Fix the cause, not the check/);
  assert.match(checksText(launch.state), /\u00d7 tests/);

  change(dir, 'process.exit(0) // fixed');
  assert.strictEqual(await H.onStop(launch, { stop_hook_active: true }), null);
  assert.match(checksText(launch.state), /\u2713 checks/);
  assert.strictEqual(checksText(path.join(root, 'none.json')), '');
});

test('stop: Claude can stop to ask or explain, and after three tries', async () => {
  const dir = project([APP]);
  const launch = launchOf(dir);
  change(dir, 'process.exit(1)');
  assert.strictEqual((await H.onStop(launch, {})).decision, 'block');
  assert.match((await H.onStop(launch, { stop_hook_active: true })).systemMessage, /still failing: tests/, 'no new change: it is not held again');
  for (const n of [2, 3]) { change(dir, 'process.exit(1) // ' + n); assert.strictEqual((await H.onStop(launch, { stop_hook_active: true })).decision, 'block', 'try ' + n); }
  change(dir, 'process.exit(1) // four');
  const last = await H.onStop(launch, { stop_hook_active: true });
  assert.ok(!last.decision && /after 3 tries/.test(last.systemMessage));
  change(dir, 'process.exit(1) // a new message of the user');
  assert.strictEqual((await H.onStop(launch, { stop_hook_active: false })).decision, 'block', 'the count starts again');
});

test('stop: waits for subagents but not for a server, and does not hold Claude when the time is up', async () => {
  const dir = project([APP]);
  const launch = launchOf(dir);
  change(dir, 'process.exit(1)');
  assert.strictEqual(await H.onStop(launch, { background_tasks: [{ type: 'subagent', status: 'running' }] }), null);
  assert.match((await H.onStop(launch, { background_tasks: [{ type: 'shell', status: 'running' }] }, { left: () => 0 })).systemMessage, /time is up/);
  assert.strictEqual(await H.onStop({ ...launch, checks: 'missing.json' }, {}), null);
});

test('the hook as Claude Code starts it: JSON in, JSON out, silent on bad input', () => {
  const dir = project([APP]);
  const launch = launchOf(dir), file = path.join(root, 'launch.json');
  fs.writeFileSync(file, JSON.stringify(launch));
  change(dir, 'process.exit(1)');
  const hook = (f, input) => execFileSync(process.execPath, [path.join(__dirname, '..', 'src', 'check-hooks.js'), 'stop', f], { input, encoding: 'utf8' });
  assert.strictEqual(JSON.parse(hook(file, '{}')).decision, 'block');
  assert.strictEqual(hook('missing.json', 'no json'), '');
});

test('the prompt names the checks and says they need no extra run', () => {
  const text = C.toPrompt([{ name: 'tests', run: 'npm test' }]);
  assert.match(text, /- tests: npm test/);
  assert.match(text, /do not have to run them all/);
  assert.strictEqual(C.toPrompt([]), '');
  assert.ok(C.isTests({ name: 'unit tests' }) && !C.isTests({ name: 'type check' }));
});
