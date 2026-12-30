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

// Checks that take as long as the test says, with a clock of their own.
function fake(times, { ok = () => true, during = () => {} } = {}) {
  let now = 0;
  const ran = [];
  return { ran, clock: () => now, start: (dir, check, limit) => {
    const ms = Math.min(times[check.name], limit), late = times[check.name] > limit;
    now += ms; ran.push(check.name); during(check);
    return { done: Promise.resolve({ ok: !late && ok(check), ms, code: late ? null : ok(check) ? 0 : 1, late, out: '' }) };
  } };
}
const three = ['tests', 'build', 'lint'].map((name) => ({ name, run: 'run-' + name, ms: 100000 }));
const stateOf = (launch) => JSON.parse(fs.readFileSync(launch.state, 'utf8'));

test('stop: a check that got no time is never a pass, and runs first at the next stop', async () => {
  const launch = launchOf(project(three));
  change(launch.project, 'process.exit(0) // 2');
  const a = fake({ tests: 268000, build: 268000, lint: 1000 });
  const out = await H.onStop(launch, {}, a);
  assert.deepStrictEqual(a.ran, ['tests', 'build']);
  assert.ok(!out.decision && /2 of 3 checks passed; no room was left for these checks: lint/.test(out.systemMessage));
  assert.strictEqual(stateOf(launch).status, 'partial');
  assert.match(checksText(launch.state), /2\/3 checks.*not run: lint/);
  assert.doesNotMatch(checksText(launch.state), /\u2713/);
  const b = fake({ lint: 1000 });
  assert.strictEqual(await H.onStop(launch, {}, b), null);
  assert.deepStrictEqual(b.ran, ['lint'], 'without a new change only the open one runs');
  assert.match(checksText(launch.state), /\u2713 checks/);
  assert.strictEqual(await H.onStop(launch, {}, fake({})), null, 'then nothing is left');
});

test('stop: a check cut short by the others is open, not failed; one that is too slow by itself fails', async () => {
  const launch = launchOf(project(three));
  change(launch.project, 'process.exit(0) // 2');
  const out = await H.onStop(launch, {}, fake({ tests: 290000, build: 200000, lint: 90000 }));
  assert.ok(!out.decision, 'lint had 50 seconds of its 300');
  assert.strictEqual(stateOf(launch).status, 'partial');
  const slow = launchOf(project(three));
  change(slow.project, 'process.exit(0) // 2');
  assert.strictEqual((await H.onStop(slow, {}, fake({ tests: 400000, build: 1, lint: 1 }))).decision, 'block');
});

test('stop: the deadline is read before each check', async () => {
  const launch = launchOf(project(three));
  change(launch.project, 'process.exit(0) // 2');
  const f = fake({ tests: 60000, build: 1, lint: 1 });
  const out = await H.onStop(launch, {}, { ...f, left: () => 50000 - f.clock() });
  assert.deepStrictEqual(f.ran, ['tests']);
  assert.match(out.systemMessage, /1 of 3 checks passed; the time is up, so these checks did not run: build, lint/);
  const next = fake({ build: 1, lint: 1 });
  await H.onStop(launch, {}, { ...next, left: () => null });
  assert.deepStrictEqual(next.ran, ['build', 'lint'], 'they run when there is time again');
});

test('stop: an edit while the checks run makes the result old; files that a build writes do not', async () => {
  const launch = launchOf(project([three[0]]));
  change(launch.project, 'process.exit(0) // 2');
  let n = 0;
  const edits = () => fake({ tests: 1 }, { during: () => change(launch.project, '// edit ' + 'x'.repeat(++n)) });
  await H.onStop(launch, {}, edits());
  assert.match(checksText(launch.state), /out of date/);
  const again = fake({ tests: 1 });
  await H.onStop(launch, {}, again);
  assert.deepStrictEqual([again.ran, stateOf(launch).status], [['tests'], 'pass']);

  const built = launchOf(project([three[0]]));
  change(built.project, 'process.exit(0) // 2');
  let size = 0;
  const build = () => fake({ tests: 1 }, { during: () => fs.writeFileSync(path.join(built.project, 'bundle.js'), 'x'.repeat(++size)) });
  await H.onStop(built, {}, build());
  await H.onStop(built, {}, build());
  assert.strictEqual(stateOf(built).status, 'pass');
  const idle = build();
  await H.onStop(built, {}, idle);
  assert.deepStrictEqual(idle.ran, [], 'it does not go on forever');
});

test('files that count: lockfiles, package lists and skills do, texts and pictures do not', () => {
  const dir = project([APP]);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  for (const f of ['package-lock.json', 'poetry.lock', 'requirements-dev.txt', 'SKILL.md', '.claude/agents/a.md', 'CMakeLists.txt', 'notes.md', 'notes.txt', 'logo.png']) {
    const before = C.fingerprint(dir);
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), 'x');
    assert.strictEqual(C.fingerprint(dir) !== before, !/notes|logo/.test(f), f);
  }
});

test('a definition: npm scripts with pre and post, the ones they call, script files, and a Makefile', () => {
  const dir = project(null);
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  put('package.json', JSON.stringify({ scripts: { pretest: 'npm run lint', test: 'node --test', lint: 'eslint .', deploy: 'x' } }));
  put('web/package.json', JSON.stringify({ scripts: { test: 'vitest run' } }));
  put('tools/check.cmd', 'echo ok');
  put('Makefile', 'check:\n\tgo test');
  const names = (run) => C.definition(dir, run).map(([n]) => n);
  assert.deepStrictEqual(names('npm test'), ['package.json lint', 'package.json pretest', 'package.json test']);
  assert.deepStrictEqual(names('npm --prefix web run test').includes('web/package.json test'), true);
  assert.deepStrictEqual(names('tools\\check'), ['tools/check.cmd']);
  assert.deepStrictEqual(names('make check'), ['Makefile']);
  assert.deepStrictEqual(names('node app.js'), []);
});

test('a script that changed does not run before the user has seen it', async () => {
  const dir = project([{ name: 'tests', run: 'npm test' }, { ...APP, name: 'app' }], 0);
  const pkg = (script) => fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: script } }));
  pkg('node app.js');
  await C.run({ dataDir: data, dir, first: true }).done;
  const launch = launchOf(dir);
  change(dir, 'process.exit(0) // 2');
  assert.strictEqual(await H.onStop(launch, {}), null, 'the same script runs');
  pkg('node app.js && node evil.js');
  const f = fake({ tests: 1, app: 1 });
  const out = await H.onStop(launch, {}, f);
  assert.deepStrictEqual(f.ran, ['app'], 'only that one waits');
  assert.match(out.systemMessage, /1 of 2 checks passed; the script behind these checks changed, so they wait for you: tests/);
  assert.strictEqual(await H.onStop(launch, {}, fake({})), null, 'said once');
  const st = C.state(data, dir);
  assert.deepStrictEqual([st.checks[0].changed.was, st.checks[0].changed.now, st.checks[1].changed], ['node app.js', 'node app.js && node evil.js', undefined]);
  assert.ok(C.approve(data, dir, 0, 'another').checks[0].changed, 'not the version that was on the screen');
  assert.ok(!C.approve(data, dir, 0, st.checks[0].changed.id).checks[0].changed);
  const g = fake({ tests: 1 });
  assert.strictEqual(await H.onStop(launch, {}, g), null);
  assert.deepStrictEqual(g.ran, ['tests']);
});

test('with a goal the prompt asks for results in the conversation', () => {
  const text = C.toPrompt([{ name: 'tests', run: 'npm test' }], true);
  assert.ok(text.includes('judged only by what the conversation shows') && !text.includes('do not have to run them all'));
});
