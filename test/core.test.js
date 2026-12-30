'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../src/core');
const audit = require('../src/audit');
const { execFileSync } = require('child_process');
const { sessionEnv } = require('../src/launcher');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-test-'));
const proj = path.join(dir, 'my project');
fs.mkdirSync(proj);
core.init(path.join(dir, 'data'));

test('buildLaunch starts in auto mode, or bypass when chosen, and appends the model profile', () => {
  core.saveConfig({ permissions: 'bypass' });
  assert.strictEqual(core.buildLaunch({ project: proj, model: 'opus' }).spec.args[2], '--dangerously-skip-permissions');
  core.saveConfig({ permissions: 'auto' });
  const { spec } = core.buildLaunch({ project: proj, model: 'sonnet', effort: 'auto', mode: 'interactive', session: 'new' });
  assert.deepStrictEqual(spec.args.slice(0, 4), ['--model', 'claude-sonnet-5-6', '--permission-mode', 'auto']);
  const i = spec.args.indexOf('--append-system-prompt-file');
  assert.ok(i > 0);
  assert.ok(fs.readFileSync(spec.args[i + 1], 'utf8').includes('run a real check'));
  assert.ok(!spec.args.includes('--effort'), 'auto effort must not pass --effort');
});

test('explicit effort, continue and extra args are passed through', () => {
  core.saveConfig({ extraArgs: '--add-dir "C:/some dir" --chrome' });
  const { spec } = core.buildLaunch({ project: proj, model: 'fable', effort: 'xhigh', session: 'continue' });
  assert.ok(spec.args.join(' ').includes('--effort xhigh'));
  assert.ok(spec.args.includes('--continue'));
  assert.deepStrictEqual(spec.args.slice(-3), ['--add-dir', 'C:/some dir', '--chrome']);
  core.saveConfig({ extraArgs: '' });
});

test('status line settings file points at statusline.js when enabled', () => {
  core.saveConfig({ statusLine: true });
  const { spec } = core.buildLaunch({ project: proj, model: 'opus' });
  const i = spec.args.indexOf('--settings');
  if (i < 0) return; // no Node on PATH: status line is skipped by design
  const s = JSON.parse(fs.readFileSync(spec.args[i + 1], 'utf8'));
  assert.strictEqual(s.statusLine.type, 'command');
  assert.ok(s.statusLine.command.includes('statusline.js'));
  core.saveConfig({ statusLine: false });
  const off = core.buildLaunch({ project: proj, model: 'opus' }).spec;
  assert.ok(!JSON.parse(fs.readFileSync(off.args[off.args.indexOf('--settings') + 1], 'utf8')).statusLine);
});

test('createProject makes the folder, rejects bad names and existing non-empty folders', () => {
  const r = core.createProject({ parent: path.join(dir, 'new-root'), name: 'demo', git: false });
  assert.ok(fs.statSync(r.path).isDirectory());
  assert.throws(() => core.createProject({ parent: dir, name: 'bad:name' }), /not a valid folder name/);
  fs.writeFileSync(path.join(r.path, 'x.txt'), 'x');
  assert.throws(() => core.createProject({ parent: path.join(dir, 'new-root'), name: 'demo' }), /already exists/);
});

test('projectContext finds CLAUDE.md files and estimates tokens', () => {
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), 'x'.repeat(400));
  fs.writeFileSync(path.join(proj, 'CLAUDE.local.md'), 'y'.repeat(40));
  const ctx = core.projectContext(proj);
  const scopes = ctx.memory.map((m) => m.scope);
  assert.ok(scopes.includes('Project') && scopes.includes('Local'));
  assert.ok(ctx.memoryTokens >= 110);
});

test('encodeProjectDir matches Claude Code folder naming', () => {
  assert.strictEqual(core.encodeProjectDir('C:\\Users\\you'), 'C--Users-you');
});

test('splitArgs keeps quoted values together', () => {
  assert.deepStrictEqual(core.splitArgs('--a "b c" \'d e\' f'), ['--a', 'b c', 'd e', 'f']);
});

test('projectStats counts source files, skips dependencies and marks large projects', () => {
  const p = path.join(dir, 'large');
  fs.mkdirSync(path.join(p, 'src'), { recursive: true });
  fs.mkdirSync(path.join(p, 'node_modules', 'x'), { recursive: true });
  for (let i = 0; i < 510; i++) fs.writeFileSync(path.join(p, 'src', 'f' + i + '.ts'), '');
  fs.writeFileSync(path.join(p, 'a.py'), '');
  fs.writeFileSync(path.join(p, 'readme.md'), '');
  fs.writeFileSync(path.join(p, 'node_modules', 'x', 'i.js'), '');
  const s = core.projectStats(p);
  assert.strictEqual(s.files, 511);
  assert.ok(s.large);
});

test('settings saved by the other app are kept', () => {
  core.saveConfig({ model: 'opus' });
  const file = path.join(dir, 'data', 'config.json');
  const other = JSON.parse(fs.readFileSync(file, 'utf8'));
  other.effort = { fable: 'high' };
  fs.writeFileSync(file, JSON.stringify(other));
  core.saveConfig({ model: 'fable' });
  const now = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual([now.model, now.effort], ['fable', { fable: 'high' }]);
});

test('versionAtLeast compares numbers, not text', () => {
  assert.ok(audit.versionAtLeast('2.1.1000 (Claude Code)', '2.1.283'));
  assert.ok(!audit.versionAtLeast('2.1.99', '2.1.283'));
  assert.ok(!audit.versionAtLeast(null, '2.1.283'));
});

test('the audit says what is missing instead of starting', () => {
  assert.match(audit.problem({ claude: null }), /not found/);
  assert.match(audit.problem({ claude: 'claude.exe', claudeVersion: '2.1.200' }), /2\.1\.283 or later/);
  assert.strictEqual(audit.problem({ claude: 'claude.exe', claudeVersion: '2.1.346 (Claude Code)' }), null);
});

test('settings of removed features are dropped when the config is loaded', () => {
  const file = path.join(dir, 'data', 'config.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), setupDone: 5, model: 'sonnet' }));
  core.saveConfig({ mode: 'autonomous' });
  const now = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(!('setupDone' in now));
  assert.deepStrictEqual([now.model, now.mode], ['sonnet', 'autonomous']);
});

const argAfter = (spec, flag) => spec.args[spec.args.indexOf(flag) + 1];

test('a session from the assistant starts with its prompt first and its own blocks', () => {
  const { spec } = core.buildLaunch({ project: proj, model: 'opus', prompt: 'Line one.\n- "two"', overrides: { 'general-evidence': true, 'opus-progress': false } });
  assert.strictEqual(spec.args[0], 'Line one.\n- "two"');
  const profile = fs.readFileSync(spec.promptFile, 'utf8');
  assert.ok(profile.includes('audit each claim against a tool result') && !profile.includes('in a sentence or two what you plan'));
  assert.strictEqual(core.buildLaunch({ project: proj, model: 'opus', prompt: '--help me' }).spec.args[0], ' --help me');
  assert.strictEqual(core.buildLaunch({ project: proj, model: 'opus' }).spec.args[0], '--model');
});

test('a first message that is too long for the command line goes into a file that Claude reads', () => {
  const long = 'Fix this:\n' + 'a "quoted" line of a long log\n'.repeat(1500);
  const { spec } = core.buildLaunch({ project: proj, model: 'opus', prompt: long });
  const file = spec.args[0].match(/^Read the file "([^"]+)" first/)[1];
  assert.strictEqual(fs.readFileSync(file, 'utf8'), long.trim());
  assert.strictEqual(path.resolve(argAfter(spec, '--add-dir')), path.resolve(path.dirname(file)), 'Claude may read it');
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['message.md'], 'and nothing else');
  assert.strictEqual(spec.args.filter((a) => a === '--add-dir').length, 2, 'the session skills stay');
  assert.strictEqual(execFileSync(process.execPath, ['-e', 'console.log("started")', ...spec.args], { encoding: 'utf8' }).trim(), 'started');
  assert.match(core.buildLaunch({ project: proj, model: 'opus', prompt: '/code-review ' + long }).spec.args[0], /^\/code-review Read the file /);
  const short = 'x'.repeat(5000);
  assert.strictEqual(core.buildLaunch({ project: proj, model: 'opus', prompt: short }).spec.args[0], short);
});

test('old session files and message folders are removed', () => {
  const data = path.join(dir, 'data'), sessions = path.join(data, 'sessions');
  const old = new Date(Date.now() - 20 * 24 * 3600 * 1000);
  fs.mkdirSync(path.join(sessions, 'a.message'));
  fs.writeFileSync(path.join(sessions, 'a.message', 'message.md'), 'x');
  fs.writeFileSync(path.join(sessions, 'b.prompt.md'), 'x');
  for (const f of ['a.message', 'b.prompt.md']) fs.utimesSync(path.join(sessions, f), old, old);
  core.init(data);
  assert.deepStrictEqual(['a.message', 'b.prompt.md'].map((f) => fs.existsSync(path.join(sessions, f))), [false, false]);
});

test('project checks: prompt, hook and status line only when the user turned them on, and never for research', () => {
  const checks = require('../src/checks');
  const p = path.join(dir, 'checked');
  fs.mkdirSync(p);
  fs.writeFileSync(path.join(p, 'a.js'), '1');
  const file = checks.fileOf(path.join(dir, 'data'), p);
  const saved = { approved: 0, missing: '', checks: [{ name: 'tests', run: 'npm test', what: 'x', on: true }] };
  const look = (opts = {}) => {
    const { spec } = core.buildLaunch({ project: p, model: 'opus', mode: 'interactive', style: 'normal', ...opts });
    const hooks = JSON.parse(fs.readFileSync(argAfter(spec, '--settings'), 'utf8')).hooks;
    return { spec, stop: hooks.Stop, prompt: fs.readFileSync(argAfter(spec, '--append-system-prompt-file'), 'utf8') };
  };
  checks.store(file, saved);
  assert.deepStrictEqual([look().stop, look().spec.checks], [undefined, 0], 'found, but not turned on');
  checks.store(file, { ...saved, approved: 1 });
  const on = look();
  assert.match(on.stop[0].hooks[0].command, /check-hooks\.js" stop ".*\.checks\.json"$/);
  assert.ok(on.prompt.includes('- tests: npm test') && on.prompt.includes('The full suite runs by itself when you stop.') && !on.prompt.includes('Run the full suite once'));
  assert.match(on.spec.env.BETTER_CLAUDE_CHECKS, /checks-state\.json$/);
  assert.ok(look({ session: 'continue' }).stop, 'also in a conversation that goes on');
  assert.ok(!look({ style: 'research' }).prompt.includes('npm test'));
  core.saveConfig({ checks: 'off' });
  assert.strictEqual(look().stop, undefined);
  core.saveConfig({ checks: 'auto' });
});

test('a session in the home folder gets the list of projects, one in a project does not', () => {
  const text = (project) => fs.readFileSync(argAfter(core.buildLaunch({ project, model: 'opus' }).spec, '--append-system-prompt-file'), 'utf8');
  assert.ok(!text(proj).includes('# Projects on this computer'));
  const own = require('../src/projects').findProjects({ extra: [core._config().newProjectRoot] });
  assert.strictEqual(text(os.homedir()).includes('# Projects on this computer'), own.length > 0);
});

test('team style: Fable leads and an Opus coder is defined; other models ignore it', () => {
  const { spec } = core.buildLaunch({ project: proj, model: 'fable', style: 'team' });
  const agents = JSON.parse(argAfter(spec, '--agents'));
  assert.strictEqual(agents.coder.model, 'claude-opus-5-6');
  assert.ok(agents.coder.description && agents.coder.prompt.includes('You are the coder'));
  assert.ok(fs.readFileSync(spec.promptFile, 'utf8').includes('You are the planner and the reviewer'));
  const names = (model, style) => Object.keys(JSON.parse(argAfter(core.buildLaunch({ project: proj, model, style }).spec, '--agents')));
  assert.deepStrictEqual(names('opus', 'team'), ['worker', 'reviewer'], 'without Fable it is the normal style');
  assert.deepStrictEqual([names('fable', 'normal'), names('sonnet', 'normal'), names('opus', 'exact')], [['worker', 'reviewer'], ['reviewer'], ['reviewer']]);
});

test('subagents: medium effort unless they have their own, and Opus under Fable', () => {
  const env = (model) => core.buildLaunch({ project: proj, model }).spec.env;
  assert.deepStrictEqual([env('opus').CLAUDE_CODE_SUBAGENT_EFFORT, env('opus').CLAUDE_CODE_SUBAGENT_MODEL], ['medium', undefined]);
  assert.deepStrictEqual([env('fable').CLAUDE_CODE_SUBAGENT_EFFORT, env('fable').CLAUDE_CODE_SUBAGENT_MODEL], ['medium', 'claude-opus-5-6']);
});

test('after a session: a big project gets its map in a process of its own, a small one and map off do not', () => {
  const calls = [];
  const start = (cmd, args, opts) => { calls.push({ args, opts }); return { on() {}, unref() {} }; };
  const big = path.join(dir, 'big-one'), small = path.join(dir, 'small-one');
  fs.mkdirSync(big); fs.mkdirSync(small);
  for (let i = 0; i < 25; i++) fs.writeFileSync(path.join(big, i + '.js'), 'x');
  fs.writeFileSync(path.join(small, 'a.js'), 'x');
  assert.deepStrictEqual([core.mapAfterSession(big, start), core.mapAfterSession(small, start)], [true, false]);
  assert.deepStrictEqual([calls.length, calls[0].args.slice(1), calls[0].opts.detached], [1, ['map', big], true]);
  core.saveConfig({ map: 'off' });
  assert.strictEqual(core.mapAfterSession(big, start), false);
  core.saveConfig({ map: 'auto' });
});

test('exact style: scope rules on for every model, code ownership off', () => {
  for (const model of ['fable', 'opus', 'sonnet', 'haiku']) {
    const text = fs.readFileSync(core.buildLaunch({ project: proj, model, style: 'exact' }).spec.promptFile, 'utf8');
    assert.ok(text.includes('This is about extras only') && text.includes('Avoid over-engineering'), model);
    assert.ok(!text.includes('owner and long-term maintainer'), model);
  }
});

test('code mode is set per session, and never forced off for a resumed conversation', () => {
  const env = (opts) => {
    const { spec } = core.buildLaunch({ project: proj, model: 'opus', ...opts });
    return spec.args.includes('--settings') ? JSON.parse(fs.readFileSync(argAfter(spec, '--settings'), 'utf8')).env : undefined;
  };
  assert.deepStrictEqual(env({ codeMode: 'on' }), { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' });
  assert.deepStrictEqual(env({ codeMode: 'off' }), { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '0' });
  assert.strictEqual(env({ codeMode: 'auto' }), undefined);
  assert.strictEqual(env({ codeMode: 'off', session: 'continue' }), undefined);
});

test('Better Claude installs nothing but itself, and only in update.js', () => {
  const updater = fs.readFileSync(path.join(__dirname, '..', 'src', 'update.js'), 'utf8');
  assert.deepStrictEqual(updater.match(/npm install[^'\n]*/g).filter((l) => l.includes('-g --')), ['npm install -g --allow-git=all github:']);
  assert.ok(updater.includes("const REPO = 'marxi826/better-claude';") && !/winget|uv tool|plugin install|marketplace add/i.test(updater));
  for (const f of ['assistant.js', 'cli.js', 'core.js', 'launcher.js', 'audit.js', 'statusline.js', 'research-hooks.js', 'brief.js', 'timeleft.js', 'time-hooks.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    assert.ok(!/winget|npm install|uv tool|plugin install|marketplace add|install\.ps1/i.test(src), f);
  }
});

test('auto effort ignores a top-level effortLevel in user settings, as Claude Code does', () => {
  const saved = process.env.CLAUDE_CODE_EFFORT_LEVEL;
  delete process.env.CLAUDE_CODE_EFFORT_LEVEL;
  try {
    const d = core.userEffortDefaults({ effortLevel: 'high', modelSettings: { 'claude-opus-5-6': { effortLevel: 'low' } } });
    assert.strictEqual(d.fable, 'medium');
    assert.strictEqual(d.opus, 'low');
    assert.strictEqual(d.sonnet, 'medium');
  } finally {
    if (saved !== undefined) process.env.CLAUDE_CODE_EFFORT_LEVEL = saved;
  }
});

test('an effort picked in Better Claude clears CLAUDE_CODE_EFFORT_LEVEL for that session', () => {
  assert.deepStrictEqual(core.buildLaunch({ project: proj, model: 'opus', effort: 'high' }).spec.unsetEnv, ['CLAUDE_CODE_EFFORT_LEVEL']);
  assert.deepStrictEqual(core.buildLaunch({ project: proj, model: 'opus', effort: 'auto' }).spec.unsetEnv, []);
});

test('research style: researcher and verifier agents, hooks for this session, research/ kept out of git', () => {
  const p = path.join(dir, 'study');
  fs.mkdirSync(path.join(p, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(p, 'notes.md'), 'x');
  const { spec } = core.buildLaunch({ project: p, model: 'opus', style: 'research', mode: 'autonomous' });
  assert.deepStrictEqual(Object.keys(JSON.parse(argAfter(spec, '--agents'))), ['researcher', 'verifier', 'reviewer']);
  assert.deepStrictEqual(Object.values(JSON.parse(argAfter(spec, '--agents'))).map((a) => a.model), ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-5-6']);
  assert.match(fs.readFileSync(path.join(p, '.git', 'info', 'exclude'), 'utf8'), /^research\/$/m);
  const text = fs.readFileSync(spec.promptFile, 'utf8');
  assert.ok(text.includes('list and open the files and folders in this project and its git history that could'), 'Better Claude names the folder when no assistant did');
  assert.strictEqual(spec.sources, 'the files and folders in this project and its git history');
  if (!spec.args.includes('--settings')) return; // no Node on PATH: no hooks, by design
  const hooks = JSON.parse(fs.readFileSync(argAfter(spec, '--settings'), 'utf8')).hooks;
  assert.deepStrictEqual(Object.keys(hooks), ['UserPromptSubmit', 'PostToolBatch', 'PreCompact', 'SessionStart', 'Stop']);
  assert.deepStrictEqual(hooks.SessionStart.map((h) => h.matcher), ['compact', 'clear', 'compact']);
  const cmd = hooks.Stop[0].hooks[0].command;
  assert.ok(cmd.includes('research-hooks.js" stop "'));
  const launchFile = cmd.match(/stop "([^"]+)"/)[1];
  const launch = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
  assert.strictEqual(path.resolve(launch.project), path.resolve(p));
  assert.ok(launch.since <= Date.now() && launch.stateDir);
  // With a person watching, a stop is theirs to answer: no Stop hook.
  const watched = core.buildLaunch({ project: p, model: 'opus', style: 'research', mode: 'interactive' }).spec;
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(argAfter(watched, '--settings'), 'utf8')).hooks), ['UserPromptSubmit', 'PostToolBatch', 'PreCompact', 'SessionStart']);
});

test('research style: the sources the assistant wrote are used, and an empty list drops the explore block', () => {
  const a = core.buildLaunch({ project: proj, model: 'opus', style: 'research', sources: 'the papers in docs/' }).spec;
  assert.ok(fs.readFileSync(a.promptFile, 'utf8').includes('list and open the papers in docs/ that'));
  const b = core.buildLaunch({ project: proj, model: 'opus', style: 'research', sources: '' }).spec;
  assert.ok(!fs.readFileSync(b.promptFile, 'utf8').includes('explore broadly'));
  assert.strictEqual(core.defaultSources(path.join(dir, 'nothing-here')), '');
  const other = core.buildLaunch({ project: proj, model: 'opus', style: 'normal' }).spec;
  assert.strictEqual(other.sources, undefined);
});

test('every session has timeleft on its PATH and a deadline that can change', () => {
  const { spec } = core.buildLaunch({ project: proj, model: 'opus', prompt: 'x', minutes: 45 });
  const left = JSON.parse(fs.readFileSync(spec.env.BETTER_CLAUDE_TIME, 'utf8')).end - Date.now();
  assert.ok(left > 44 * 60000 && left <= 45 * 60000);
  const env = sessionEnv(spec);
  const out = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'timeleft'], { env, encoding: 'utf8' });
  assert.match(out, /^4[45] minutes left\.\s*$/);
  const none = core.buildLaunch({ project: proj, model: 'opus', prompt: 'x' }).spec;
  const late = (...a) => execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'timeleft', ...a], { env: sessionEnv(none), encoding: 'utf8' });
  assert.match(late(), /no deadline/);
  assert.match(late('30m'), /30 minutes left/);
  assert.match(late(), /29 minutes left/);
});

test('the prepared prompt is remembered per project, for a follow-up', () => {
  core.rememberProject(proj, 'opus', 'Build it.');
  core.rememberProject(proj, 'opus');
  assert.strictEqual(core._config().projects.find((x) => x.path === path.resolve(proj)).lastPrompt, 'Build it.');
  core.rememberProject(proj, 'opus', '');
  assert.strictEqual(core._config().projects.find((x) => x.path === path.resolve(proj)).lastPrompt, '', 'a new conversation without a brief clears it');
});

test('subagents of a launch: saved or for one session, the env for the others, and what the user set outside bcc', () => {
  const names = ['CLAUDE_CODE_EFFORT_LEVEL', 'CLAUDE_CODE_SUBAGENT_EFFORT', 'CLAUDE_CODE_SUBAGENT_MODEL'];
  const before = names.map((n) => process.env[n]);
  names.forEach((n) => delete process.env[n]);
  try {
    const go = (o) => { const { spec } = core.buildLaunch({ project: proj, model: 'opus', style: 'normal', effort: 'auto', ...o }); return { spec, agents: JSON.parse(argAfter(spec, '--agents')) }; };
    core.saveConfig({ agents: { reviewer: { model: 'fable' } } });
    const a = go({});
    assert.deepStrictEqual([a.agents.reviewer.model, a.agents.reviewer.effort, a.agents.worker.effort], ['claude-fable-5-2', 'xhigh', 'medium']);
    assert.deepStrictEqual(a.spec.agents, ['reviewer Fable 5.2 xhigh']);
    assert.strictEqual(go({ agents: {} }).agents.reviewer.model, 'claude-opus-5-6', 'one session without the saved ones');
    const b = go({ agents: { other: { model: 'sonnet', effort: 'low' } } }).spec.env;
    assert.deepStrictEqual([b.CLAUDE_CODE_SUBAGENT_MODEL, b.CLAUDE_CODE_SUBAGENT_EFFORT], ['claude-sonnet-5-6', 'low']);
    process.env.CLAUDE_CODE_SUBAGENT_EFFORT = 'max';
    assert.strictEqual(go({}).spec.env.CLAUDE_CODE_SUBAGENT_EFFORT, undefined);
    assert.strictEqual(go({ agents: { other: { effort: 'low' } } }).spec.env.CLAUDE_CODE_SUBAGENT_EFFORT, 'low');
    process.env.CLAUDE_CODE_EFFORT_LEVEL = 'high'; // would win over every subagent's level
    const c = go({}).spec;
    assert.deepStrictEqual([argAfter(c, '--effort'), c.unsetEnv], ['high', ['CLAUDE_CODE_EFFORT_LEVEL']]);
    assert.deepStrictEqual(go({ agents: {} }).spec.unsetEnv, []);
  } finally {
    names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; });
    core.saveConfig({ agents: {} });
  }
});

test('a long /goal stays a goal: the message goes into a file, what it is judged by stays', () => {
  const B = require('../src/brief');
  const prompt = B.message({ prompt: 'x'.repeat(3400), done: 'all tests pass.', review: 'check', minutes: 30 }, { mode: 'autonomous', style: 'normal' });
  const { spec } = core.buildLaunch({ project: proj, model: 'opus', mode: 'autonomous', prompt, done: 'all tests pass.', minutes: 30 });
  assert.ok(prompt.length - 6 > B.MAX_GOAL && spec.args[0].length - 6 <= B.MAX_GOAL);
  assert.ok(spec.args[0].startsWith('/goal Read the file "') && spec.args[0].includes('Done means: all tests pass.') && spec.args[0].includes('30 minutes from now (the command timeleft prints'));
  const text = fs.readFileSync(spec.args[0].match(/"([^"]+)"/)[1], 'utf8');
  assert.ok(text.startsWith('xxx') && text.includes('"reviewer" subagent'));
  assert.ok(spec.args.some((a, i) => a === '--add-dir' && spec.args[i + 1].endsWith('.message')));
  assert.strictEqual(core.buildLaunch({ project: proj, model: 'opus', prompt: '/goal short' }).spec.args[0], '/goal short');
});

test('a follow-up gets the first message only of the conversation it belongs to', () => {
  const p = path.join(dir, 'followed'), store = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', core.encodeProjectDir(p));
  fs.mkdirSync(p);
  const id = (opts) => { const { spec } = core.buildLaunch({ project: p, model: 'opus', ...opts }); assert.strictEqual(spec.args.includes('--session-id'), !!spec.sessionId); return spec.sessionId; };
  const first = id({});
  assert.match(first, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.deepStrictEqual([id({ session: 'continue' }), id({ session: 'resume' })], [null, null]);
  core.saveConfig({ extraArgs: '--session-id abc' });
  assert.strictEqual(core.buildLaunch({ project: p, model: 'opus' }).spec.sessionId, null, 'yours wins');
  core.saveConfig({ extraArgs: '' });
  core.rememberProject(p, 'opus', 'Build it.', first);
  assert.strictEqual(core.previousPrompt(p), '', 'no conversation yet');
  try {
    fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(store, first + '.jsonl'), '{}');
    assert.strictEqual(core.previousPrompt(p), 'Build it.');
    fs.writeFileSync(path.join(store, 'other.jsonl'), '{}');
    fs.utimesSync(path.join(store, 'other.jsonl'), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    assert.strictEqual(core.previousPrompt(p), '', 'another conversation came after it');
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('git commands that lose work: the usual forms are blocked, harmless ones are not', () => {
  const { spec } = core.buildLaunch({ project: proj, model: 'opus' });
  const rules = JSON.parse(fs.readFileSync(argAfter(spec, '--settings'), 'utf8')).permissions.deny.filter((r) => r.startsWith('Bash(')).map((r) => r.slice(5, -1));
  // As Claude Code matches: "*" is any text, and one " *" at the end also fits the bare command.
  const hit = (cmd) => rules.some((r) => new RegExp('^' + r.split('*').map((s) => s.replace(/[.+?^\x24{}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(cmd) || (r.indexOf('*') === r.length - 1 && r.endsWith(' *') && cmd === r.slice(0, -2)));
  for (const cmd of ['git reset --hard', 'git -C web reset --hard HEAD~1', 'git clean -fd', 'git -C web clean -fd', 'git checkout -- a.js', 'git checkout HEAD -- a.js', 'git checkout main -- a.js', 'git checkout HEAD a.js', 'git checkout .', 'git checkout ./src', 'git checkout -f', 'git checkout -f main',
    'git checkout main -f', 'git checkout --force main', 'git switch -f main', 'git switch main --discard-changes', 'git switch --discard-changes main', 'git restore a.js', 'git -C web restore .', 'git stash drop', 'git stash clear']) assert.ok(hit(cmd), cmd);
  for (const cmd of ['git checkout main', 'git checkout -b fix', 'git checkout feature-f', 'git checkout HEAD~2', 'git switch main', 'git switch -c fix', 'git stash', 'git stash pop', 'git status', 'git diff HEAD -- a.js', 'git reset a.js', 'git commit -m "x"']) assert.ok(!hit(cmd), cmd);
});
