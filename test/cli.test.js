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
  assert.strictEqual(cli.resolveModel('claude-opus-5-6'), 'opus');
  assert.strictEqual(cli.resolveModel('claude-opus-5-5'), null, 'an older version is not silently another model');
  assert.strictEqual(cli.resolveModel('Sonnet 5.6'), 'sonnet');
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
  assert.deepStrictEqual(launched[0], { project: 'C:\\work\\here', model: 'sonnet', effort: 'auto', mode: 'interactive', style: 'normal', codeMode: 'auto', session: 'new', agents: {} });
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
  for (const part of ['Sonnet 5.6', 'effort medium', 'Exact task', 'code mode on', 'Back every progress claim with evidence (added)', 'A small bug fix.', PLAN.prompt]) assert.ok(text.includes(part), 'review shows: ' + part);
  key(S, 'return');
  assert.deepStrictEqual(launched[0], { project: 'C:\\work\\here', model: 'sonnet', effort: 'medium', mode: 'interactive', style: 'exact', codeMode: 'on', session: 'new', agents: {}, prompt: PLAN.prompt, overrides: PLAN.overrides, auto: true });
  assert.strictEqual(saved.length, before, 'a setup for one task must not become the default');
});

test('assistant: questions are asked one by one, then sent back', async () => {
  const { S, calls } = fakeState();
  automatic(S); type(S, 'make an app'); key(S, 'return');
  calls[0].resolve({ questions: [{ question: 'Phone or web?', options: ['Web', 'Phone'] }, { question: 'Login?', options: ['Yes', 'No'] }], plan: PLAN });
  await settle(); await settle();
  assert.match(screenText(S), /A few things to know first \(1 of 2\)[\s\S]*Phone or web\?[\s\S]*Decide for me/);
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
  assert.deepStrictEqual(calls[1].input.current, { prompt: PLAN.prompt, done: '', review: 'none', minutes: 0, model: 'sonnet', effort: 'medium', mode: 'interactive', style: 'exact', code_mode: 'on', blocks_on: ['general-evidence'], blocks_off: [] });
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
  for (let i = 0; i < 4; i++) key(S, 'down');
  key(S, 'return');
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
  calls[1].reject(new Error('Opus did not answer: no network'));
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

// Project -> Fable -> "/prompt" -> the assistant's answer.
async function ownModel(S, calls, plan = PLAN) {
  key(S, 'return'); cli.handleKey(S, '1', {}); // Fable
  type(S, '/effort high'); key(S, 'return');
  type(S, '/prompt'); key(S, 'return');
  type(S, 'fix it'); key(S, 'return');
  calls[calls.length - 1].resolve({ questions: [], plan });
  await settle(); await settle();
  assert.strictEqual(S.screen, 'review');
}

test('your own model: Opus writes the prompt and tunes the profile, for this session only', async () => {
  const { S, saved, launched, calls } = fakeState();
  S.mode = 'autonomous';
  key(S, 'return'); cli.handleKey(S, '1', {}); type(S, '/prompt'); key(S, 'return');
  assert.match(screenText(S), /Your model stays: Fable 5\.2/);
  key(S, 'escape'); key(S, 'escape'); key(S, 'escape');
  await ownModel(S, calls); // the answer names Sonnet, exact, interactive, code mode on
  assert.deepStrictEqual(calls[0].input, { project: 'C:\\work\\here', request: 'fix it', own: { model: 'fable', mode: 'autonomous', style: 'normal', overrides: {}, fixed: [], effort: 'high', effortNow: 'xhigh' } });
  const before = saved.length;
  const text = screenText(S).replace(/\s+/g, ' ');
  for (const part of ['Fable 5.2 · effort high', 'Exact task · for this task, yours is Normal', 'interactive · for this task, yours is autonomous', 'Back every progress claim with evidence (added)', 'A small bug fix.', PLAN.prompt]) assert.ok(text.includes(part), 'review shows: ' + part);
  assert.ok(!text.includes('Sonnet'));
  key(S, 'return');
  assert.deepStrictEqual(launched[0], { project: 'C:\\work\\here', model: 'fable', effort: 'high', mode: 'interactive', style: 'exact', codeMode: 'auto', session: 'new', agents: {}, prompt: PLAN.prompt, overrides: PLAN.overrides });
  assert.strictEqual(saved.length, before, 'the tuned profile must not become the default');
  key(S, 'escape');
  assert.deepStrictEqual([S.screen, S.model, S.mode, S.style, S.plan], ['ask', 'fable', 'autonomous', 'normal', null]);
});

test('your own model: what you choose by hand is remembered, what Opus tuned is not', async () => {
  const { S, saved, launched, calls } = fakeState();
  S.cfg.overrides = { opus: { 'opus-frontend': false } };
  await ownModel(S, calls);
  for (let i = 0; i < 3; i++) key(S, 'down');
  key(S, 'return'); // change the setup yourself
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
  for (let i = 0; i < 3; i++) key(S, 'down');
  key(S, 'return');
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

const LONG_BRIEF = { done: 'it works. '.repeat(20), review: 'critic', minutes: 90 };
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
      (S) => { key(S, 'return'); S.screen = 'review'; S.model = 'fable'; S.mode = 'interactive'; S.style = 'exact'; S.request = 'x'; S.plan = { ...PLAN, ...LONG_BRIEF, auto: false, before: { mode: 'autonomous', style: 'team' } }; },
      (S) => { key(S, 'return'); S.screen = 'review'; S.model = 'fable'; S.request = 'x'; S.auto = true; S.plan = { ...PLAN, ...LONG_BRIEF, auto: true, prompt: 'Long prompt sentence. '.repeat(90), reason: 'Because. '.repeat(40), before: {} }; },
      (S) => { key(S, 'return'); S.screen = 'review'; S.model = 'opus'; S.style = 'research'; S.request = 'x'; S.auto = true; S.plan = { ...PLAN, ...LONG_BRIEF, auto: true, sources: 'the source files in src/, '.repeat(12), prompt: 'Long prompt sentence. '.repeat(90), reason: 'Because. '.repeat(40), before: {} }; },
    ]) {
      const { S } = fakeState({ projects: Array.from({ length: 80 }, (_, i) => ({ path: 'C:\\p\\project-' + i, name: 'project-' + i, exists: true })) });
      S.width = width; S.rows = 24;
      setup(S);
      const frame = cli.renderFrame(S);
      assert.ok(frame.length <= S.rows - 1, S.screen + ' frame is ' + frame.length + ' lines at ' + width);
      if (S.screen === 'review') for (const row of ['Start Claude Code', 'Deadline', 'Review', 'Change the setup', 'own words']) assert.ok(frame.some((l) => l.includes(row)), row + ' is visible at ' + width);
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
  assert.match(text, /medium is suggested/);
  S.mode = 'autonomous';
  assert.match(screenText(S), /high is suggested/);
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

const BRIEF = { ...PLAN, prompt: 'Build a page.', done: 'it opens on a phone.', review: 'critic', minutes: 60 };

test('review: deadline and review can be changed, and the whole message is shown and sent', async () => {
  const { S, launched, calls } = fakeState();
  await ownModel(S, calls, BRIEF);
  assert.match(cli.promptOf(S), /^Build a page\.\n\nDone means: it opens on a phone\.[\s\S]*picky expert[\s\S]*You have 1 hour from now/);
  key(S, 'down'); key(S, 'right'); // deadline
  assert.strictEqual(S.plan.minutes, 120);
  type(S, '/time 45m'); key(S, 'return');
  assert.strictEqual(S.plan.minutes, 45);
  key(S, 'down'); key(S, 'right'); // review: critic -> none
  const text = screenText(S);
  assert.match(text, /Deadline\s+45 minutes/);
  assert.match(text, /Review\s+. none/);
  key(S, 'up'); key(S, 'up'); key(S, 'return');
  assert.strictEqual(launched[0].minutes, 45);
  assert.ok(launched[0].prompt.includes('You have 45 minutes from now') && !launched[0].prompt.includes('picky'));
});

test('review: a long prompt can be read to its last line', async () => {
  const { S, calls } = fakeState();
  S.rows = 24;
  await ownModel(S, calls, BRIEF);
  assert.match(screenText(S), /page up\/down/);
  assert.doesNotMatch(screenText(S), /as it stands/);
  for (let i = 0; i < 9; i++) key(S, 'pagedown');
  assert.match(screenText(S), /as it stands/);
  for (let i = 0; i < 9; i++) key(S, 'pageup');
  assert.match(screenText(S), /Build a page/);
});

test('questions: the second round goes back with every answer', async () => {
  const { S, calls } = fakeState();
  automatic(S); type(S, 'make a game'); key(S, 'return');
  calls[0].resolve({ questions: [{ question: 'Against whom?', options: ['AI', 'Friends'] }], plan: PLAN });
  await settle(); await settle();
  cli.handleKey(S, '2', {});
  assert.strictEqual(calls[1].input.round, 1);
  calls[1].resolve({ questions: [{ question: 'How do they join?', options: ['Link', 'Code'] }], plan: PLAN });
  await settle(); await settle();
  cli.handleKey(S, '1', {});
  assert.strictEqual(calls[2].input.round, 2);
  assert.deepStrictEqual(calls[2].input.answers.map((a) => a.answer), ['Friends', 'Link']);
});

test('follow-up: /followup writes the next message and continues the conversation', async () => {
  const { S, launched, calls } = fakeState();
  key(S, 'return'); cli.handleKey(S, '2', {});
  type(S, '/followup'); key(S, 'return');
  assert.match(screenText(S), /What should change\?/);
  type(S, 'nicer'); key(S, 'return');
  assert.strictEqual(calls[0].input.followup, true);
  calls[0].resolve({ questions: [], plan: { ...BRIEF, model: 'opus', mode: 'interactive', style: 'normal', overrides: {} } });
  await settle(); await settle();
  assert.match(screenText(S), /continues the last conversation/);
  key(S, 'return');
  assert.strictEqual(launched[0].session, 'continue');
  assert.ok(launched[0].prompt.includes('Spend most of your time'));
  type(S, '/auto'); key(S, 'return');
  assert.strictEqual(S.session, 'new', 'Automatic always starts a new conversation');
});

test('--time: sets the deadline of a task and wins over the assistant', async () => {
  assert.strictEqual(cli.parseArgs(['.', '-t', 'x', '--time', '2h']).minutes, 120);
  assert.ok(cli.parseArgs(['.', '--time', 'soon']).errors.length);
  assert.ok(cli.parseArgs(['.', '-y', '--time', '2h']).errors.length, 'no task to put it in');
  assert.ok(cli.parseArgs(['.', '-a', '-c']).errors.length);
  const { S, calls } = fakeState();
  S.minutes = 30;
  await ownModel(S, calls, BRIEF);
  assert.strictEqual(S.plan.minutes, 30);
  type(S, 'two hours'); key(S, 'return');
  calls[1].resolve({ questions: [], plan: { ...BRIEF, minutes: 120 } });
  await settle(); await settle();
  assert.strictEqual(S.plan.minutes, 120, 'until the user asks for a change');
});

test('session: automatic with "continue last" becomes a follow-up with your setup, never a broken mix', async () => {
  const { S, calls } = fakeState();
  automatic(S);
  type(S, '/session continue'); key(S, 'return');
  type(S, 'nicer'); key(S, 'return');
  assert.ok(calls[0].input.followup && calls[0].input.own, 'the assistant needs the own setup to keep it');
  const b = fakeState();
  automatic(b.S); type(b.S, 'x'); key(b.S, 'return');
  b.calls[0].resolve({ questions: [], plan: BRIEF });
  await settle(); await settle();
  type(b.S, '/session continue'); key(b.S, 'return');
  type(b.S, 'shorter'); key(b.S, 'return');
  assert.ok(!b.calls[1].input.followup, 'the plan stays a full plan');
  b.calls[1].resolve({ questions: [], plan: BRIEF });
  await settle(); await settle();
  assert.strictEqual(b.S.session, 'continue', 'a change keeps the session you chose');
});

test('questions: a new request from the question screen, then esc all the way, always draws', async () => {
  const { S, calls } = fakeState();
  automatic(S); type(S, 'a game'); key(S, 'return');
  calls[0].resolve({ questions: [{ question: 'Q?', options: ['a'] }], plan: PLAN });
  await settle(); await settle();
  type(S, '/prompt'); key(S, 'return');
  type(S, '!'); key(S, 'return');
  calls[1].resolve({ questions: [], plan: PLAN });
  await settle(); await settle();
  for (let i = 0; i < 4; i++) { cli.renderFrame(S); key(S, 'escape'); }
  cli.renderFrame(S);
  assert.notStrictEqual(S.screen, 'quiz');
});

test('questions: a failed or cancelled call keeps every answer', async () => {
  const { S, calls } = fakeState();
  automatic(S); type(S, 'a game'); key(S, 'return');
  calls[0].resolve({ questions: [{ question: 'A?', options: ['a1'] }, { question: 'B?', options: ['b1'] }], plan: PLAN });
  await settle(); await settle();
  cli.handleKey(S, '1', {}); type(S, 'my own b'); key(S, 'return');
  calls[1].reject(new Error('offline'));
  await settle(); await settle();
  assert.strictEqual(S.screen, 'quiz');
  key(S, 'return'); // try again
  assert.deepStrictEqual(calls[2].input.answers.map((a) => a.answer), ['a1', 'my own b']);
  key(S, 'escape');
  key(S, 'return');
  assert.deepStrictEqual(calls[3].input.answers.map((a) => a.answer), ['a1', 'my own b']);
});

test('another project: the prepared prompt does not come along', async () => {
  const { S, launched, calls } = fakeState();
  await ownModel(S, calls, BRIEF);
  type(S, '/open ' + __dirname); key(S, 'return');
  if (S.screen === 'open') key(S, 'return');
  assert.strictEqual(S.plan, null);
  type(S, '/launch'); key(S, 'return');
  assert.ok(!launched[0].prompt && !launched[0].minutes);
});

test('follow-up: it cannot start a new conversation, keeps your mode, and esc puts the session back', async () => {
  const { S, calls } = fakeState();
  key(S, 'return'); cli.handleKey(S, '2', {});
  type(S, '/followup'); key(S, 'return'); key(S, 'escape');
  assert.strictEqual(S.session, 'new');
  type(S, '/followup'); key(S, 'return');
  type(S, 'nicer'); key(S, 'return');
  const plan = { ...BRIEF, model: 'opus', mode: 'interactive', style: 'normal', overrides: {} };
  calls[0].resolve({ questions: [], plan });
  await settle(); await settle();
  type(S, '/session new'); key(S, 'return');
  assert.strictEqual(S.session, 'continue');
  assert.match(screenText(S), /follow-up for the last conversation/);
  type(S, '/mode autonomous'); key(S, 'return');
  type(S, 'also z'); key(S, 'return');
  calls[1].resolve({ questions: [], plan });
  await settle(); await settle();
  assert.strictEqual(S.mode, 'autonomous');
});

test('--time is told to the assistant, so it does not ask about time', async () => {
  const { S, calls } = fakeState();
  S.minutes = 30;
  automatic(S); type(S, 'x'); key(S, 'return');
  assert.strictEqual(calls[0].input.minutes, 30);
});

test('review: page down shows every line of a long prompt, also in a small window', async () => {
  const { S, calls } = fakeState();
  S.rows = 24; S.width = 80;
  await ownModel(S, calls, { ...BRIEF, style: 'normal', prompt: Array.from({ length: 40 }, (_, i) => 'line-' + i + '.').join('\n') });
  const seen = new Set();
  for (let i = 0; i < 80; i++) { for (const m of screenText(S).match(/line-\d+\./g) || []) seen.add(m); key(S, 'pagedown'); }
  assert.strictEqual(seen.size, 40);
});

const MAP = { summary: 'A web shop.', places: [{ path: 'src/app.js', what: 'Starts the shop and the routes, '.repeat(4) }, { path: 'src/db', what: 'The database' }, { path: 'src/db/orders.js', what: 'Orders' }, { path: 'README.md', what: 'How to start' }],
  flows: [{ name: 'An order', steps: ['app.js takes the request', 'db/orders.js saves it'] }], find: [{ want: 'change the prices', path: 'src/db/orders.js' }], commands: [{ what: 'test', run: 'npm test' }], notes: ['Prices are in cents.'] };
const mapState = (over = {}) => ({ status: 'fresh', files: 20, made: Date.now(), by: 'Opus 5.6', map: MAP, changed: { edited: [], added: [], removed: [] }, count: 0, sizes: { 'src/app.js': 9000, 'src/db/orders.js': 3000, 'README.md': 500 }, ...over });
function withMap(state) {
  const f = fakeState();
  const builds = [];
  const context = f.S.actions.projectContext;
  f.S.actions.projectContext = (p) => ({ ...context(p), map: state });
  f.S.actions.buildMap = (dir, onProgress, fresh) => {
    const b = { dir, onProgress, fresh, cancelled: false };
    b.done = new Promise((resolve, reject) => { b.resolve = resolve; b.reject = reject; });
    builds.push(b);
    return { done: b.done, cancel: () => { b.cancelled = true; } };
  };
  key(f.S, 'return'); cli.handleKey(f.S, '2', {});
  return { ...f, builds };
}

test('map: a project without one gets it before the session starts, one with a map starts at once', async () => {
  const { S, launched, builds } = withMap({ status: 'none', files: 40 });
  assert.match(screenText(S), /Map\s+reading/, 'it starts when the project is opened');
  key(S, 'return');
  assert.deepStrictEqual([launched.length, builds.length], [0, 1]);
  builds[0].onProgress({ read: 3, file: 'src/app.js' });
  assert.match(screenText(S), /reading the project[\s\S]*3 files read[\s\S]*src\/app\.js/);
  builds[0].resolve(mapState());
  await settle(); await settle();
  assert.strictEqual(launched.length, 1);
  const b = withMap(mapState({ status: 'changed', count: 2 }));
  assert.match(screenText(b.S), /2 files changed/);
  key(b.S, 'return');
  assert.deepStrictEqual([b.launched.length, b.builds.length], [1, 0]);
});

test('map: enter does not wait, esc goes back, a failure does not block the session, off means off', async () => {
  const a = withMap({ status: 'none', files: 40 });
  key(a.S, 'return'); key(a.S, 'return');
  assert.strictEqual(a.launched.length, 1);
  const b = withMap({ status: 'old', count: 30, ...mapState(), status: 'old' });
  key(b.S, 'return'); key(b.S, 'escape');
  assert.strictEqual(b.S.screen, 'launch');
  b.builds[0].resolve(mapState());
  await settle(); await settle();
  assert.strictEqual(b.launched.length, 0, 'the user went back');
  const c = withMap({ status: 'none', files: 40 });
  key(c.S, 'return');
  c.builds[0].reject(new Error('Not logged in'));
  await settle(); await settle();
  assert.match(screenText(c.S), /Not logged in\. Press enter to start without it/);
  key(c.S, 'return');
  assert.strictEqual(c.launched.length, 1);
  const d = withMap({ status: 'none', files: 40 });
  type(d.S, '/map off'); key(d.S, 'return'); key(d.S, 'return');
  assert.deepStrictEqual([d.launched.length, d.builds.length, d.builds[0].cancelled, d.saved.some((x) => x.map === 'off')], [1, 1, true, true]);
  const e = withMap({ status: 'none', files: 40, updating: true });
  assert.match(screenText(e.S), /being updated/);
  key(e.S, 'return');
  assert.deepStrictEqual([e.launched.length, e.builds.length], [1, 0], 'another process makes it');
});

test('map: it is read while you answer the questions; another project stops it', () => {
  const { S, builds } = withMap({ status: 'none', files: 40 });
  type(S, '/prompt'); key(S, 'return'); type(S, 'nicer'); key(S, 'return');
  assert.strictEqual(builds.length, 1);
  key(S, 'escape');
  cli.handleKey(S, '', { name: 'u', ctrl: true });
  type(S, '/open ' + __dirname); key(S, 'return');
  if (S.screen === 'open') key(S, 'return');
  assert.ok(builds[0].cancelled);
});

test('map screen: tree, flows and notes fit every width and scroll to the end', () => {
  for (const width of [60, 80, 100, 140]) {
    const { S } = withMap(mapState({ status: 'changed', count: 1, changed: { edited: ['src/app.js'], added: [], removed: [] } }));
    S.width = width; S.rows = 24;
    type(S, '/map'); key(S, 'return');
    let all = '';
    for (let i = 0; i < 12; i++) { const f = cli.renderFrame(S); for (const l of f) assert.ok(cli.vlen(l) <= width - 1, width + ': ' + cli.strip(l)); assert.ok(f.length <= 23); all += f.map(cli.strip).join('\n'); key(S, 'pagedown'); }
    for (const part of ['A web shop.', 'app.js', 'db/', 'An order', 'change the prices', 'npm test', 'Prices are in cents.', '1 file changed since']) assert.ok(all.includes(part), part + ' at ' + width);
  }
});

test('effort: Opus picks it when yours is on auto, keeps the one you picked, and it is only for this session', async () => {
  const { S, saved, launched, calls } = fakeState();
  key(S, 'return'); cli.handleKey(S, '2', {});
  type(S, '/prompt'); key(S, 'return'); type(S, 'find out'); key(S, 'return');
  calls[0].resolve({ questions: [], plan: { ...PLAN, model: 'opus', effort: 'high' } });
  await settle(); await settle();
  assert.deepStrictEqual([calls[0].input.own.effort, calls[0].input.own.effortNow], ['auto', 'xhigh']);
  assert.match(screenText(S), /effort high · for this task, yours is auto/);
  key(S, 'return');
  assert.strictEqual(launched[0].effort, 'high');
  assert.ok(!saved.some((p) => p.effort));
  for (let i = 0; i < 3 && S.plan; i++) key(S, 'escape');
  assert.ok(!S.effort[S.model]);
});

test('map: a command on the waiting screen means the session does not start by itself', async () => {
  for (const command of ['/project', '/model', '/profile', '/map', '/prompt', '/map off']) {
    const { S, launched, builds } = withMap({ status: 'none', files: 40 });
    key(S, 'return');
    type(S, command); key(S, 'return');
    assert.notStrictEqual(S.screen, 'mapping', command);
    builds[0].resolve(mapState());
    await settle(); await settle();
    assert.strictEqual(launched.length, 0, command);
    assert.strictEqual(builds[0].cancelled, command === '/map off');
    cli.renderFrame(S);
  }
});

test('the logo is part of the frame, and a low window leaves it out', () => {
  const { S } = withMap(mapState());
  for (const [rows, logo] of [[40, true], [28, true], [24, false]]) {
    S.rows = rows;
    const frame = cli.renderFrame(S).map(cli.strip);
    assert.strictEqual(frame[1].includes('\u2588\u2584\u2584 \u2588\u2580\u2580') && frame[2].includes('\u2588\u2584\u2588'), logo, rows + ' rows');
    assert.ok(frame.length <= rows - 1);
  }
});

test('launch screen: every choice stays visible in a low window', () => {
  for (const rows of [20, 22, 24, 26, 28, 30, 40]) {
    const { S } = withMap(mapState());
    S.width = 80; S.rows = rows;
    const text = screenText(S);
    for (const row of ['Project', 'Map', 'Prompt', 'Launch Claude Code']) assert.ok(text.includes(row), row + ' at ' + rows);
  }
});

test('update: the header tells it, /update restarts, and a copy that cannot update says why', async () => {
  const { S, saved } = fakeState();
  let answer = { status: 'updated', version: '10.0.0' };
  let restarts = 0;
  S.actions.update = async () => answer;
  S.actions.restart = () => { restarts++; };
  await cli.checkUpdate(S);
  assert.match(screenText(S), /10\.0\.0 installed/);
  type(S, '/update'); key(S, 'return');
  assert.strictEqual(restarts, 1);
  S.update = null;
  answer = { status: 'available', version: '10.0.0', why: 'this copy has changes of your own', how: 'git pull' };
  await cli.checkUpdate(S, true);
  assert.match(screenText(S), /changes of your own/);
  type(S, '/update off'); key(S, 'return');
  assert.ok(saved.some((x) => x.autoUpdate === false));
  S.update = null; S.message = null;
  S.actions.update = async () => { throw new Error('offline'); };
  await cli.checkUpdate(S);
  assert.doesNotMatch(screenText(S), /offline/);
});

test('/permissions switches auto and bypass and the block on secret files, and the footer shows the mode', () => {
  const { S, saved } = fakeState();
  assert.match(screenText(S), /auto mode/);
  type(S, '/permissions bypass'); key(S, 'return');
  assert.deepStrictEqual(saved.at(-1), { permissions: 'bypass' });
  assert.match(screenText(S), /bypass permissions on/);
  type(S, '/permissions secrets off'); key(S, 'return');
  assert.deepStrictEqual(saved.at(-1), { protectSecrets: false });
  const n = saved.length;
  type(S, '/permissions maybe'); key(S, 'return');
  assert.strictEqual(saved.length, n);
});

test('project screen: a request leads to its project and is ready to send', () => {
  const { S, calls } = fakeState();
  type(S, 'fix the beta login');
  const items = cli.projectItems(S);
  assert.deepStrictEqual(items.map((i) => i.name), ['beta', 'This folder', 'alpha', 'New project\u2026', 'Open a folder by path\u2026']);
  assert.match(screenText(S), /this looks like beta/);
  key(S, 'return');
  assert.deepStrictEqual([S.screen, path.basename(S.project), S.input, calls.length], ['ask', 'beta', 'fix the beta login', 0]);
  key(S, 'return');
  assert.strictEqual(calls[0].input.request, 'fix the beta login');
});

test('project screen: in the home folder the projects come first', () => {
  const { S } = fakeState({ cwd: require('os').homedir() });
  assert.deepStrictEqual(cli.projectItems(S).map((i) => i.name).slice(0, 3), ['alpha', 'beta', 'Home folder']);
});

test('checks: found, shown before anything runs, turned on, and switched one by one', async () => {
  const { S, saved, launched } = fakeState();
  const list = [{ name: 'tests', run: 'npm test', what: 'the logic is broken', on: true }, { name: 'lint', run: 'npm run lint', what: 'the style is off', on: true }];
  const done = [];
  const job = (state) => ({ done: new Promise((r) => done.push(() => r(state))), cancel: () => { S.cancelled = true; } });
  S.actions.projectContext = (p) => ({ exists: true, path: p, name: 'here', memory: [], memoryTokens: 0, sessions: 0, map: { status: 'small', files: 5 }, checks: { status: 'none', checks: [] } });
  S.actions.findChecks = () => job({ status: 'found', checks: list, missing: 'The screens.' });
  S.actions.runChecks = (dir, onProgress, first) => { S.first = first; onProgress({ at: 1, of: 2, name: 'tests' }); return job({ status: 'on', missing: 'The screens.', checks: [{ ...list[0], ok: true, ms: 2100 }, { ...list[1], ok: false, ms: 900, on: false, out: '3 problems' }] }); };
  S.actions.toggleCheck = (dir, i) => { S.toggled = i; return S.ctx.checks; };
  key(S, 'return'); // opens the project: Opus starts to look by itself
  assert.strictEqual(S.checkJob.kind, 'find');
  done.shift()(); await settle();
  assert.match(S.message.text, /Opus found 2 checks/);
  type(S, '/check'); key(S, 'return');
  assert.match(screenText(S), /will run on your computer without asking[\s\S]*npm test[\s\S]*not run yet[\s\S]*Not covered: The screens/);
  key(S, 'space');
  assert.strictEqual(S.toggled, undefined, 'nothing is on before the first run');
  key(S, 'return');
  assert.deepStrictEqual([S.first, S.checkJob.kind], [true, 'run']);
  done.shift()(); await settle();
  assert.match(S.message.text, /1 check is on/);
  key(S, 'down');
  assert.match(screenText(S), /failed before Claude changed anything[\s\S]*3 problems/);
  key(S, 'space');
  assert.strictEqual(S.toggled, 1);
  S.screen = 'launch'; focusRow(S, 'checks');
  assert.match(screenText(S), /Checks +\u2039 1 on \u203a/);
  key(S, 'left');
  assert.ok(saved.some((p) => p.checks === 'off'));
  for (const rows of [20, 24, 30, 40]) { S.rows = rows; for (const screen of ['launch', 'checks']) { S.screen = screen; assert.ok(cli.renderFrame(S).length < rows, screen + ' fits in ' + rows); } }
  assert.strictEqual(launched.length, 0);
});

test('/permissions work off lets git throw work away', () => {
  const { S, saved } = fakeState();
  type(S, '/permissions work off'); key(S, 'return');
  assert.ok(saved.some((p) => p.protectWork === false));
  assert.match(S.message.text, /lose work can run/);
});

test('subagents: the row opens the screen, keys change model and effort, and a launch gets them', () => {
  const { S, saved, launched } = fakeState();
  key(S, 'return'); type(S, '2'); // this folder, Opus
  assert.strictEqual(S.screen, 'launch');
  focusRow(S, 'agents');
  key(S, 'return');
  assert.strictEqual(S.screen, 'agents');
  type(S, '1'); // the reviewer runs on Fable, still at xhigh
  assert.deepStrictEqual(S.agents, { reviewer: { model: 'fable' } });
  key(S, 'down'); key(S, 'left'); // the worker: medium -> low
  assert.deepStrictEqual(saved.at(-1), { agents: { reviewer: { model: 'fable' }, worker: { effort: 'low' } } });
  const text = () => cli.renderFrame(S).map(cli.strip).join('\n');
  assert.match(text(), /Reviewer +◆ Fable 5\.2 +xhigh .*changed, standard is Opus 5\.6 xhigh/);
  assert.match(text(), /Coder .*not in this session/);
  key(S, 'return');
  assert.strictEqual(S.screen, 'launch');
  assert.match(text(), /Agents +your own setup +reviewer Fable 5\.2 xhigh · worker Opus 5\.6 low/);
  focusRow(S, 'launch'); key(S, 'return');
  assert.deepStrictEqual(launched[0].agents, S.agents);
  type(S, '/agents'); key(S, 'return'); S.sel.agents = 0; type(S, '0'); key(S, 'down'); type(S, '0');
  assert.deepStrictEqual(S.agents, {});
});

test('/agents and --agents take one line; a wrong word changes nothing', () => {
  const { S, saved } = fakeState();
  type(S, '/agents review fable 5.2 on xhigh, subagents high'); key(S, 'return');
  const high = { effort: 'high' };
  assert.deepStrictEqual(saved, [{ agents: { reviewer: { model: 'fable' }, worker: high, coder: high, researcher: high, other: high } }]);
  type(S, '/agents review gpt'); key(S, 'return');
  assert.strictEqual(S.message.kind, 'err');
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(cli.parseArgs(['.', '--agents', 'review fable']).agents, 'review fable');
  assert.match(cli.parseArgs(['.', '--agents', 'review']).errors[0], /--agents: Say what "review" should get/);
});

test('the subagent screen fits a low window', () => {
  const { S } = fakeState();
  S.rows = 24; S.width = 80; S.screen = 'agents';
  assert.match(cli.renderFrame(S).map(cli.strip).join('\n'), /Others .*medium/);
});

test('resume with a prepared prompt stays resume, as a follow-up without a guess what it was about', async () => {
  const { S, launched, calls } = fakeState();
  key(S, 'return'); cli.handleKey(S, '2', {});
  type(S, '/session resume'); key(S, 'return');
  type(S, '/prompt'); key(S, 'return');
  assert.match(screenText(S), /a conversation you pick later/);
  type(S, 'also dark mode'); key(S, 'return');
  assert.deepStrictEqual([calls[0].input.followup, calls[0].input.resume], [true, true]);
  calls[0].resolve({ questions: [], plan: { ...BRIEF, model: 'opus', mode: 'interactive', style: 'normal', overrides: {} } });
  await settle(); await settle();
  assert.match(screenText(S), /you pick the conversation when it starts/);
  type(S, '/session new'); key(S, 'return');
  assert.strictEqual(S.session, 'resume');
  key(S, 'return');
  assert.strictEqual(launched[0].session, 'resume');
  const A = require('../src/assistant');
  const input = A.buildInput({ facts: '', request: 'x', followup: { previous: '', picked: true } });
  assert.ok(input.includes('do not guess') && !input.includes('about the last conversation'));
});

test('checks: a changed script is shown, and enter allows exactly that one', async () => {
  const { S } = fakeState();
  const done = (state) => ({ done: Promise.resolve(state), cancel() {} });
  const changed = { name: 'package.json test', was: 'node --test', now: 'node --test && node other.js', id: 'abc' };
  const list = [{ name: 'lint', run: 'npm run lint', what: 'Style.', on: true, ok: true, ms: 10 }, { name: 'tests', run: 'npm test', what: 'A function.', on: true, ok: true, ms: 10, changed }];
  const clean = { status: 'on', missing: '', checks: [list[0], { ...list[1], changed: undefined }] };
  let ran = 0; const asked = [];
  S.actions.projectContext = (p) => ({ exists: true, path: p, name: 'here', memory: [], memoryTokens: 0, sessions: 0, map: { status: 'small', files: 5 }, checks: { status: 'on', missing: '', checks: list } });
  S.actions.runChecks = () => { ran++; return done(clean); };
  S.actions.approveCheck = (dir, i, id) => { asked.push([i, id]); return clean; };
  key(S, 'return'); cli.handleKey(S, '2', {});
  assert.match(screenText(S), /2 on, 1 waiting/);
  type(S, '/check'); key(S, 'return');
  assert.match(screenText(S), /was +package\.json test: node --test/);
  assert.match(screenText(S), /now +package\.json test: node --test && node other\.js/);
  for (const rows of [20, 24, 30]) { S.rows = rows; assert.ok(cli.renderFrame(S).length < rows, 'fits in ' + rows); }
  key(S, 'return');
  assert.deepStrictEqual([asked, ran], [[[1, 'abc']], 1]);
  await settle(); await settle();
  assert.match(S.message.text, /All passed/);
});
