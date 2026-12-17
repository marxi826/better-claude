'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const cli = require('../src/cli');

function fakeState(over = {}) {
  const saved = [];
  const launched = [];
  const calls = [];
  const S = cli.createState({
    config: { model: 'opus', mode: 'interactive', effort: {}, overrides: {}, statusLine: true, newProjectRoot: 'C:\\projects' },
    env: { claude: 'claude.exe', node: 'node.exe' },
    userEffort: { fable: 'xhigh', opus: 'xhigh', sonnet: 'xhigh', haiku: 'medium' },
    projects: over.projects || [
      { path: 'C:\\work\\alpha', name: 'alpha', exists: true, model: 'fable', lastOpened: Date.now() - 1000 },
      { path: 'C:\\work\\beta', name: 'beta', exists: true },
      { path: 'C:\\work\\gone', name: 'gone', exists: false },
    ],
    cwd: over.cwd || 'C:\\work\\here',
    version: '9.9.9',
    actions: {
      save: (p) => saved.push(p),
      projectContext: (p) => ({ exists: true, path: p, name: path.basename(p), memory: [], memoryTokens: 0, sessions: 2 }),
      createProject: ({ parent, name }) => ({ path: path.join(parent, name), git: false }),
      launch: (o) => launched.push(o),
      assist: (input) => {
        const call = { input, cancelled: false };
        call.done = new Promise((resolve, reject) => { call.resolve = resolve; call.reject = reject; });
        calls.push(call);
        return { done: call.done, cancel: () => { call.cancelled = true; } };
      },
      exit: () => { S.exited = true; },
    },
  });
  S.width = 100; S.rows = 30;
  return { S, saved, launched, calls };
}
const key = (S, name, str) => cli.handleKey(S, str, { name });
const type = (S, text) => [...text].forEach((c) => cli.handleKey(S, c, {}));

test('parseArgs reads folder, model, effort and flags; rejects bad values', () => {
  const a = cli.parseArgs(['.', '-m', 'fable', '-e', 'high', '-c', '--dry-run']);
  assert.strictEqual(a.path, '.');
  assert.strictEqual(a.model, 'fable');
  assert.strictEqual(a.effort, 'high');
  assert.strictEqual(a.session, 'continue');
  assert.ok(a.dryRun);
  assert.deepStrictEqual(a.errors, []);
  assert.ok(cli.parseArgs(['-m', 'gpt']).errors.length);
  assert.ok(cli.parseArgs(['-e', 'huge']).errors.length);
  assert.ok(cli.parseArgs(['--nope']).errors.length);
  assert.ok(cli.parseArgs(['--version']).version);
});

test('resolveModel accepts keys, IDs and names', () => {
  assert.strictEqual(cli.resolveModel('claude-opus-5-5'), 'opus');
  assert.strictEqual(cli.resolveModel('Sonnet 5.5'), 'sonnet');
  assert.strictEqual(cli.resolveModel('HAIKU'), 'haiku');
  assert.strictEqual(cli.resolveModel('fable'), 'fable');
  assert.strictEqual(cli.resolveModel('gpt'), null);
});

test('project list starts with this folder, hides missing folders, ends with new/open', () => {
  const { S } = fakeState();
  const items = cli.projectItems(S);
  assert.strictEqual(items[0].kind, 'cwd');
  assert.ok(!items.some((i) => i.name === 'gone'));
  assert.deepStrictEqual(items.slice(-2).map((i) => i.kind), ['new', 'open']);
  type(S, 'bet');
  assert.deepStrictEqual(cli.projectItems(S).map((i) => i.name), ['beta', 'New project\u2026', 'Open a folder by path\u2026']);
});

test('default: this folder -> your model -> launch, without the assistant', () => {
  const { S, saved, launched, calls } = fakeState();
  key(S, 'return');
  assert.strictEqual(S.screen, 'model');
  cli.handleKey(S, '3', {});
  assert.strictEqual(S.screen, 'launch');
  assert.strictEqual(S.model, 'sonnet');
  assert.ok(saved.some((p) => p.model === 'sonnet'));
  key(S, 'return');
  assert.deepStrictEqual(launched[0], { project: 'C:\\work\\here', model: 'sonnet', effort: 'auto', mode: 'interactive', style: 'normal', codeMode: 'auto', session: 'new' });
});

test('a project with a remembered model opens on the launch screen; esc goes back', () => {
  const { S } = fakeState();
  key(S, 'down');
  key(S, 'return');
  assert.strictEqual(S.screen, 'launch');
  assert.strictEqual(S.model, 'fable');
  key(S, 'escape');
  assert.strictEqual(S.screen, 'project');
});

test('launch screen arrows change effort, mode and session', () => {
  const { S, saved } = fakeState();
  key(S, 'return'); cli.handleKey(S, '1', {});
  S.sel.launch = cli.launchRows(S).indexOf('effort');
  key(S, 'right');
  assert.strictEqual(S.effort.fable, 'low');
  key(S, 'left'); key(S, 'left');
  assert.strictEqual(S.effort.fable, 'max');
  S.sel.launch = cli.launchRows(S).indexOf('mode');
  key(S, 'right');
  assert.strictEqual(S.mode, 'autonomous');
  S.sel.launch = cli.launchRows(S).indexOf('session');
  key(S, 'right');
  assert.strictEqual(S.session, 'continue');
  assert.ok(saved.some((p) => p.mode === 'autonomous'));
});

test('slash commands filter, complete and run', () => {
  const { S, saved } = fakeState();
  type(S, '/eff');
  assert.deepStrictEqual(cli.slashMatches(S).map((c) => c.name), ['effort']);
  S.input = '';
  type(S, '/effort high');
  key(S, 'return');
  assert.strictEqual(S.effort.opus, 'high');
  assert.ok(saved.some((p) => p.effort && p.effort.opus === 'high'));
  type(S, '/effort huge');
  key(S, 'return');
  assert.strictEqual(S.message.kind, 'err');
  type(S, '/model haiku');
  key(S, 'return');
  assert.strictEqual(S.model, 'haiku');
  type(S, '/exit');
  key(S, 'return');
  assert.ok(S.exited);
});

test('profile screen toggles blocks and stores only real overrides', () => {
  const { S, saved } = fakeState();
  key(S, 'return'); cli.handleKey(S, '1', {});
  type(S, '/profile'); key(S, 'return');
  assert.strictEqual(S.screen, 'profile');
  key(S, 'space'); // first Fable block: code ownership, on by default -> off
  assert.strictEqual(S.cfg.overrides.fable['fable-ownership'], false);
  key(S, 'space'); // back to default -> override removed
  assert.ok(!('fable-ownership' in S.cfg.overrides.fable));
  assert.ok(saved.length >= 2);
});

test('new project screen creates the folder and selects it', () => {
  const { S } = fakeState();
  const items = cli.projectItems(S);
  S.sel.project = items.findIndex((i) => i.kind === 'new');
  key(S, 'return');
  assert.strictEqual(S.screen, 'new');
  type(S, 'gamma');
  key(S, 'return');
  assert.strictEqual(S.project, path.join('C:\\projects', 'gamma'));
  assert.strictEqual(S.screen, 'model');
});

test('ctrl+c clears the input first, then exits', () => {
  const { S } = fakeState();
  type(S, 'abc');
  cli.handleKey(S, '', { name: 'c', ctrl: true });
  assert.strictEqual(S.input, '');
  assert.ok(!S.exited);
  cli.handleKey(S, '', { name: 'c', ctrl: true });
  assert.ok(S.exited);
});

const PLAN = { prompt: 'Fix the login button. Nothing happens when I click it.', reason: 'A small bug fix.', model: 'sonnet', effort: 'medium', mode: 'interactive', style: 'exact', codeMode: 'on', overrides: { 'general-evidence': true } };
const settle = () => new Promise((r) => setImmediate(r));
const focusRow = (S, row) => { S.sel.launch = cli.launchRows(S).indexOf(row); };
const screenText = (S) => cli.renderFrame(S).map(cli.strip).join('\n');

// Project -> "5. Automatic" in the model list.
const automatic = (S) => { key(S, 'return'); cli.handleKey(S, '5', {}); assert.strictEqual(S.screen, 'ask'); };

test('assistant: request -> review -> start, without changing the saved settings', async () => {
  const { S, saved, launched, calls } = fakeState();
  automatic(S);
  const before = saved.length;
  type(S, 'fix the login button 1 it does nothing?');
  key(S, 'return');
  assert.strictEqual(S.screen, 'busy');
  assert.deepStrictEqual(calls[0].input, { project: 'C:\\work\\here', request: 'fix the login button 1 it does nothing?' });
  calls[0].resolve({ questions: [], plan: PLAN });
  await settle(); await settle();
  assert.strictEqual(S.screen, 'review');
  const text = screenText(S).replace(/\s+/g, ' ');
  for (const part of ['Sonnet 5.5', 'effort medium', 'Exact task', 'code mode on', 'Back every progress claim with evidence (added)', 'A small bug fix.', PLAN.prompt]) assert.ok(text.includes(part), 'review shows: ' + part);
  key(S, 'return');
  assert.deepStrictEqual(launched[0], { project: 'C:\\work\\here', model: 'sonnet', effort: 'medium', mode: 'interactive', style: 'exact', codeMode: 'on', session: 'new', prompt: PLAN.prompt, overrides: PLAN.overrides, auto: true });
  assert.strictEqual(saved.length, before, 'a setup for one task must not become the default');
});

test('assistant: questions are asked one by one, then sent back', async () => {
  const { S, calls } = fakeState();
  automatic(S); type(S, 'make an app'); key(S, 'return');
  calls[0].resolve({ questions: [{ question: 'Phone or web?', options: ['Web', 'Phone'] }, { question: 'Login?', options: ['Yes', 'No'] }], plan: PLAN });
  await settle(); await settle();
  assert.match(screenText(S), /One thing to know first \(1 of 2\)[\s\S]*Phone or web\?[\s\S]*Decide for me/);
  cli.handleKey(S, '2', {});
  assert.match(screenText(S), /2 of 2/);
  type(S, 'only with google'); key(S, 'return');
  assert.deepStrictEqual(calls[1].input.answers, [{ question: 'Phone or web?', answer: 'Phone' }, { question: 'Login?', answer: 'only with google' }]);
  calls[1].resolve({ questions: [], plan: PLAN });
  await settle(); await settle();
  assert.strictEqual(S.screen, 'review');
});

test('assistant: "decide for me" everywhere uses the first guess without another call', async () => {
  const { S, calls } = fakeState();
  automatic(S); type(S, 'make an app'); key(S, 'return');
  calls[0].resolve({ questions: [{ question: 'Phone or web?', options: ['Web', 'Phone'] }], plan: PLAN });
  await settle(); await settle();
  cli.handleKey(S, '3', {});
  assert.strictEqual(S.screen, 'review');
  assert.strictEqual(calls.length, 1);
});

test('assistant: typing on the review screen changes the setup', async () => {
  const { S, calls } = fakeState();
  automatic(S); type(S, 'fix it'); key(S, 'return');
  calls[0].resolve({ questions: [], plan: PLAN });
  await settle(); await settle();
  type(S, 'use opus'); key(S, 'return');
  assert.strictEqual(calls[1].input.change, 'use opus');
  assert.deepStrictEqual(calls[1].input.current, { prompt: PLAN.prompt, model: 'sonnet', effort: 'medium', mode: 'interactive', style: 'exact', code_mode: 'on', blocks_on: ['general-evidence'], blocks_off: [] });
  calls[1].resolve({ questions: [], plan: { ...PLAN, model: 'opus' } });
  await settle(); await settle();
  assert.strictEqual(S.model, 'opus');
});

test('assistant: own words, changes by hand, and esc restores the user\'s settings', async () => {
  const { S, saved, launched, calls } = fakeState();
  automatic(S); type(S, 'my own words'); key(S, 'return');
  calls[0].resolve({ questions: [], plan: PLAN });
  await settle(); await settle();
  const before = saved.length;
  key(S, 'down'); key(S, 'down'); key(S, 'return');
  assert.strictEqual(cli.promptOf(S), 'my own words');
  key(S, 'up'); key(S, 'return');
  assert.strictEqual(S.screen, 'launch');
  S.sel.launch = cli.launchRows(S).indexOf('effort');
  key(S, 'right');
  S.sel.launch = cli.launchRows(S).indexOf('launch');
  key(S, 'return');
  assert.deepStrictEqual([launched[0].prompt, launched[0].effort], ['my own words', 'high']);
  assert.strictEqual(saved.length, before);
  key(S, 'escape'); key(S, 'escape');
  assert.deepStrictEqual([S.screen, S.input, S.model, S.style, S.codeMode, S.plan], ['ask', 'my own words', 'opus', 'normal', 'auto', null]);
});

test('assistant: esc cancels, and an error keeps the text for another try', async () => {
  const { S, calls } = fakeState();
  automatic(S); type(S, 'fix it'); key(S, 'return');
  key(S, 'escape');
  assert.ok(calls[0].cancelled);
  assert.deepStrictEqual([S.screen, S.input], ['ask', 'fix it']);
  calls[0].resolve({ questions: [], plan: PLAN }); // late answer is ignored
  await settle(); await settle();
  assert.strictEqual(S.screen, 'ask');
  key(S, 'return');
  calls[1].reject(new Error('Haiku did not answer: no network'));
  await settle(); await settle();
  assert.deepStrictEqual([S.screen, S.input], ['ask', 'fix it']);
  assert.match(S.message.text, /no network/);
});

test('pasted text keeps its line breaks and does not submit', () => {
  const { S, calls } = fakeState();
  automatic(S);
  key(S, 'paste-start'); type(S, '/api fails'); key(S, 'return', '\r'); type(S, 'second line'); key(S, 'paste-end');
  assert.strictEqual(S.input, '/api fails\nsecond line');
  assert.strictEqual(calls.length, 0);
  key(S, 'return');
  assert.strictEqual(calls[0].input.request, '/api fails\nsecond line');
});

test('automatic is a choice, never the default or remembered', () => {
  const { S, saved, launched } = fakeState();
  key(S, 'return');
  assert.notStrictEqual(S.sel.model, 4);
  assert.match(screenText(S), /5\. . Automatic/);
  cli.handleKey(S, '5', {});
  key(S, 'return'); // nothing typed
  assert.strictEqual(S.screen, 'model');
  cli.handleKey(S, '2', {});
  assert.strictEqual(S.screen, 'launch');
  assert.match(screenText(S), /Launch Claude Code[\s\S]*Automatic/);
  key(S, 'down'); key(S, 'return');
  assert.deepStrictEqual([S.screen, S.auto], ['ask', true]);
  key(S, 'escape');
  key(S, 'up'); key(S, 'return');
  assert.deepStrictEqual([launched[0].model, 'prompt' in launched[0], 'overrides' in launched[0]], ['opus', false, false]);
  assert.ok(!saved.some((p) => 'auto' in p));
});

// Project -> Fable -> "/prompt" -> Haiku's answer.
async function ownModel(S, calls, plan = PLAN) {
  key(S, 'return'); cli.handleKey(S, '1', {}); // Fable
  type(S, '/effort high'); key(S, 'return');
  type(S, '/prompt'); key(S, 'return');
  type(S, 'fix it'); key(S, 'return');
  calls[calls.length - 1].resolve({ questions: [], plan });
  await settle(); await settle();
  assert.strictEqual(S.screen, 'review');
}

test('your own model: Sonnet writes the prompt and tunes the profile, for this session only', async () => {
  const { S, saved, launched, calls } = fakeState();
  S.mode = 'autonomous';
  key(S, 'return'); cli.handleKey(S, '1', {}); type(S, '/prompt'); key(S, 'return');
  assert.match(screenText(S), /Your model stays: Fable 5\.2/);
  key(S, 'escape'); key(S, 'escape'); key(S, 'escape');
  await ownModel(S, calls); // the answer names Sonnet, exact, interactive, code mode on
  assert.deepStrictEqual(calls[0].input, { project: 'C:\\work\\here', request: 'fix it', own: { model: 'fable', mode: 'autonomous', style: 'normal', overrides: {}, fixed: [] } });
  const before = saved.length;
  const text = screenText(S).replace(/\s+/g, ' ');
  for (const part of ['Fable 5.2 · effort high', 'Exact task · for this task, yours is Normal', 'interactive · for this task, yours is autonomous', 'Back every progress claim with evidence (added)', 'A small bug fix.', PLAN.prompt]) assert.ok(text.includes(part), 'review shows: ' + part);
  assert.ok(!text.includes('Sonnet'));
  key(S, 'return');
  assert.deepStrictEqual(launched[0], { project: 'C:\\work\\here', model: 'fable', effort: 'high', mode: 'interactive', style: 'exact', codeMode: 'auto', session: 'new', prompt: PLAN.prompt, overrides: PLAN.overrides });
  assert.strictEqual(saved.length, before, 'the tuned profile must not become the default');
  key(S, 'escape');
  assert.deepStrictEqual([S.screen, S.model, S.mode, S.style, S.plan], ['ask', 'fable', 'autonomous', 'normal', null]);
});

test('your own model: what you choose by hand is remembered, what Sonnet tuned is not', async () => {
  const { S, saved, launched, calls } = fakeState();
  S.cfg.overrides = { opus: { 'opus-frontend': false } };
  await ownModel(S, calls);
  key(S, 'down'); key(S, 'return'); // change the setup yourself
  let before = saved.length;
  type(S, '/style normal'); key(S, 'return');
  type(S, '/profile'); key(S, 'return'); key(S, 'space'); key(S, 'escape');
  assert.strictEqual(saved.length, before, 'style and blocks belong to this session');
  cli.handleKey(S, '2', {}); // Opus: the blocks were picked for Fable, so your own for Opus apply
  type(S, '/effort low'); key(S, 'return');
  assert.deepStrictEqual(saved.slice(before), [{ model: 'opus' }, { effort: { fable: 'high', opus: 'low' } }]);
  focusRow(S, 'launch'); key(S, 'return');
  assert.deepStrictEqual([launched[0].model, launched[0].effort, launched[0].style, launched[0].overrides, 'auto' in launched[0]], ['opus', 'low', 'normal', { 'opus-frontend': false }, false]);
});

test('your own model: a typed change starts from the tuned setup, and knows your own', async () => {
  const { S, calls } = fakeState();
  await ownModel(S, calls);
  type(S, 'normal style'); key(S, 'return');
  assert.deepStrictEqual([calls[1].input.change, calls[1].input.current.style, calls[1].input.own.style], ['normal style', 'exact', 'normal']);
  calls[1].resolve({ questions: [], plan: { ...PLAN, style: 'normal' } });
  await settle(); await settle();
  assert.deepStrictEqual([S.screen, S.style], ['review', 'normal']);
});

test('your own model: choosing the team by hand lasts for the session, then your model is back', async () => {
  const { S, calls } = fakeState();
  key(S, 'return'); cli.handleKey(S, '2', {}); type(S, '/prompt'); key(S, 'return'); type(S, 'fix it'); key(S, 'return');
  calls[0].resolve({ questions: [], plan: PLAN });
  await settle(); await settle();
  key(S, 'down'); key(S, 'return');
  type(S, '/style team'); key(S, 'return');
  assert.deepStrictEqual([S.model, S.style], ['fable', 'team']);
  key(S, 'escape'); key(S, 'escape');
  assert.deepStrictEqual([S.screen, S.model, S.style, S.cfg.model], ['ask', 'opus', 'normal', 'opus']);
});

test('team style needs Fable: it switches the model there and back', () => {
  const { S, saved } = fakeState();
  key(S, 'return'); cli.handleKey(S, '2', {});
  type(S, '/style team'); key(S, 'return');
  assert.deepStrictEqual([S.model, S.style], ['fable', 'team']);
  type(S, '/style exact'); key(S, 'return');
  assert.deepStrictEqual([S.model, S.style], ['opus', 'exact']);
  type(S, '/style team'); key(S, 'return');
  cli.handleKey(S, '3', {}); // choosing Sonnet ends the team
  assert.deepStrictEqual([S.model, S.style], ['sonnet', 'normal']);
  type(S, '/code on'); key(S, 'return');
  assert.ok(saved.some((p) => p.codeMode === 'on'));
});

test('wrapText keeps line breaks and cuts long words', () => {
  assert.deepStrictEqual(cli.wrapText('one two three\n\nfour', 8), ['one two', 'three', '', 'four']);
  assert.deepStrictEqual(cli.wrapText('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
});

test('every screen fits the terminal width and height', () => {
  for (const width of [60, 100, 160]) {
    for (const setup of [
      (S) => S,
      (S) => { key(S, 'return'); },
      (S) => { key(S, 'return'); cli.handleKey(S, '2', {}); },
      (S) => { key(S, 'return'); cli.handleKey(S, '1', {}); type(S, '/profile'); key(S, 'return'); },
      (S) => { type(S, '/'); },
      (S) => { cli.handleKey(S, '?', {}); },
      (S) => { S.input = '/new'; key(S, 'return'); type(S, 'demo'); },
      (S) => { S.input = '/open'; key(S, 'return'); type(S, 'C:\\'); },
      (S) => { automatic(S); type(S, 'a long request '.repeat(60)); },
      (S) => { automatic(S); type(S, 'fix it'); key(S, 'return'); },
      (S) => { key(S, 'return'); cli.handleKey(S, '1', {}); type(S, '/prompt'); key(S, 'return'); },
      (S) => { key(S, 'return'); S.screen = 'quiz'; S.quiz = { questions: [{ question: 'Which one? '.repeat(12), options: ['first option '.repeat(8), 'b', 'c', 'd'] }], answers: [], plan: PLAN }; },
      (S) => { key(S, 'return'); S.screen = 'review'; S.model = 'fable'; S.mode = 'interactive'; S.style = 'exact'; S.request = 'x'; S.plan = { ...PLAN, auto: false, before: { mode: 'autonomous', style: 'team' } }; },
      (S) => { key(S, 'return'); S.screen = 'review'; S.model = 'fable'; S.request = 'x'; S.auto = true; S.plan = { ...PLAN, auto: true, prompt: 'Long prompt sentence. '.repeat(90), reason: 'Because. '.repeat(40), before: {} }; },
      (S) => { key(S, 'return'); S.screen = 'review'; S.model = 'opus'; S.style = 'research'; S.request = 'x'; S.auto = true; S.plan = { ...PLAN, auto: true, sources: 'the source files in src/, '.repeat(12), prompt: 'Long prompt sentence. '.repeat(90), reason: 'Because. '.repeat(40), before: {} }; },
    ]) {
      const { S } = fakeState({ projects: Array.from({ length: 80 }, (_, i) => ({ path: 'C:\\p\\project-' + i, name: 'project-' + i, exists: true })) });
      S.width = width; S.rows = 24;
      setup(S);
      const frame = cli.renderFrame(S);
      assert.ok(frame.length <= S.rows - 1, S.screen + ' frame is ' + frame.length + ' lines at ' + width);
      for (const l of [...frame, ...cli.renderHeader(S)]) assert.ok(cli.vlen(l) <= width - 1, S.screen + ' line too wide at ' + width + ': ' + cli.strip(l));
    }
  }
});

const tick = () => new Promise((r) => setImmediate(r));
test('/graph maps the project in the background and shows progress', async () => {
  const { S } = fakeState();
  type(S, '/gra');
  assert.deepStrictEqual(cli.slashMatches(S), []); // hidden without graphify
  S.input = '';
  S.env.graphify = 'graphify.exe';
  type(S, '/graph'); key(S, 'return');
  assert.match(S.message.text, /Choose a project/);
  key(S, 'return'); cli.handleKey(S, '1', {});
  let finish;
  S.actions.buildGraph = (dir, onLine) => { onLine('AST extraction: 100/3043 uncached files'); return new Promise((r) => { finish = r; }); };
  type(S, '/graph'); key(S, 'return');
  assert.match(S.task, /100 of 3043 files/);
  finish({ builtAt: Date.now(), summary: 'Rebuilt: 5 nodes' });
  await tick();
  assert.strictEqual(S.task, null);
  assert.ok(S.ctx.graph);
  assert.match(S.message.text, /Code graph ready: 5 nodes/);
});

test('the whole command menu can be reached with the arrow keys', () => {
  const { S } = fakeState();
  type(S, '/');
  for (let i = 1, n = cli.slashMatches(S).length; i < n; i++) key(S, 'down');
  const last = cli.COMMANDS[cli.COMMANDS.length - 1].name;
  assert.ok(cli.renderFrame(S).map(cli.strip).some((l) => l.includes('/' + last)));
});

test('checkbox and list symbols exist in Cascadia Mono (others are drawn off-center)', () => {
  const src = require('fs').readFileSync(require.resolve('../src/cli.js'), 'utf8');
  assert.ok(!/[\u2714\u2605\u2387\u21b3\u2717\u2611]|\\u(2714|2605|2387|21b3|2717|2611)/i.test(src));
});

test('parseArgs: audit is a command, everything else is a folder', () => {
  const a = cli.parseArgs(['audit', '.']);
  assert.deepStrictEqual([a.command, a.path], ['audit', '.']);
  assert.strictEqual(cli.parseArgs(['./audit']).command, null);
  assert.strictEqual(cli.parseArgs(['setup']).path, 'setup');
  const b = cli.parseArgs(['.', '-a', '-t', 'fix it']);
  assert.deepStrictEqual([b.auto, b.task, b.errors], [true, 'fix it', []]);
  assert.ok(cli.parseArgs(['.', '-a', '-y']).errors.length);
  assert.ok(cli.parseArgs(['.', '-a', '-m', 'opus']).errors.length);
});

test('/audit hands the project to Claude, or explains why it cannot', () => {
  const { S } = fakeState();
  const audited = [];
  S.actions.audit = (p) => audited.push(p);
  key(S, 'return'); cli.handleKey(S, '1', {});
  type(S, '/audit'); key(S, 'return');
  assert.match(S.message.text, /or later/); // the pretend Claude Code has no version
  S.env.claudeVersion = '2.1.346';
  type(S, '/audit'); key(S, 'return');
  assert.deepStrictEqual(audited, ['C:\\work\\here']);
});

test('trunc keeps styling and adds an ellipsis', () => {
  const s = '\x1b[1mhello world\x1b[22m';
  const t = cli.trunc(s, 6);
  assert.strictEqual(cli.strip(t), 'hello\u2026');
  assert.ok(t.startsWith('\x1b[1m'));
});

test('the launch screen warns when Claude Code is too old, and suggests Fable effort by mode', () => {
  const { S } = fakeState();
  S.env.claudeVersion = '2.1.300 (Claude Code)';
  key(S, 'return'); cli.handleKey(S, '1', {});
  assert.strictEqual(S.model, 'fable');
  const text = screenText(S);
  assert.match(text, /Fable 5\.2 needs Claude Code 2\.1\.321 or later/);
  assert.match(text, /guide suggests medium/);
  S.mode = 'autonomous';
  assert.match(screenText(S), /guide suggests high/);
  S.env.claudeVersion = '2.1.347 (Claude Code)';
  assert.doesNotMatch(screenText(S), /needs Claude Code/);
});

test('research: the review shows what the model explores, and the launch takes the sources along', async () => {
  const { S, launched, calls } = fakeState();
  automatic(S);
  type(S, 'compare the three biggest vector databases');
  key(S, 'return');
  calls[0].resolve({ questions: [], plan: { ...PLAN, model: 'opus', style: 'research', codeMode: 'auto', overrides: {}, sources: '' } });
  await settle(); await settle();
  const text = screenText(S).replace(/\s+/g, ' ');
  assert.ok(text.includes('Research'), text);
  assert.ok(text.includes('Explores nothing in the project · and current sources on the web'), text);
  key(S, 'return');
  assert.strictEqual(launched[0].style, 'research');
  assert.strictEqual(launched[0].sources, '');
});

test('parseArgs: research is a style', () => {
  assert.strictEqual(cli.parseArgs(['.', '--style', 'research']).style, 'research');
});
