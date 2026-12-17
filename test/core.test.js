'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../src/core');
const audit = require('../src/audit');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-test-'));
const proj = path.join(dir, 'my project');
fs.mkdirSync(proj);
core.init(path.join(dir, 'data'));

test('buildLaunch always bypasses permissions and appends the model profile', () => {
  const { spec } = core.buildLaunch({ project: proj, model: 'sonnet', effort: 'auto', mode: 'interactive', session: 'new' });
  assert.deepStrictEqual(spec.args.slice(0, 3), ['--model', 'claude-sonnet-5-5', '--dangerously-skip-permissions']);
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
  assert.ok(!core.buildLaunch({ project: proj, model: 'opus' }).spec.args.includes('--settings'));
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
  assert.ok(profile.includes('audit each claim against a tool result') && !profile.includes('say in one sentence what you'));
  assert.strictEqual(core.buildLaunch({ project: proj, model: 'opus', prompt: '--help me' }).spec.args[0], ' --help me');
  assert.strictEqual(core.buildLaunch({ project: proj, model: 'opus' }).spec.args[0], '--model');
});

test('team style: Fable leads and an Opus coder is defined; other models ignore it', () => {
  const { spec } = core.buildLaunch({ project: proj, model: 'fable', style: 'team' });
  const agents = JSON.parse(argAfter(spec, '--agents'));
  assert.strictEqual(agents.coder.model, 'claude-opus-5-5');
  assert.ok(agents.coder.description && agents.coder.prompt.includes('You are the coder'));
  assert.ok(fs.readFileSync(spec.promptFile, 'utf8').includes('You are the planner and the reviewer'));
  assert.ok(!core.buildLaunch({ project: proj, model: 'opus', style: 'team' }).spec.args.includes('--agents'));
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

test('Better Claude contains no code that installs software', () => {
  for (const f of ['assistant.js', 'cli.js', 'core.js', 'launcher.js', 'audit.js', 'statusline.js', 'research-hooks.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    assert.ok(!/winget|npm install|uv tool|plugin install|marketplace add|install\.ps1/i.test(src), f);
  }
});

test('auto effort ignores a top-level effortLevel in user settings, as Claude Code does', () => {
  const saved = process.env.CLAUDE_CODE_EFFORT_LEVEL;
  delete process.env.CLAUDE_CODE_EFFORT_LEVEL;
  try {
    const d = core.userEffortDefaults({ effortLevel: 'high', modelSettings: { 'claude-opus-5-5': { effortLevel: 'low' } } });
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
  assert.deepStrictEqual(Object.keys(JSON.parse(argAfter(spec, '--agents'))), ['researcher', 'verifier']);
  assert.deepStrictEqual(Object.values(JSON.parse(argAfter(spec, '--agents'))).map((a) => a.model), ['claude-sonnet-5-5', 'claude-opus-5-5']);
  assert.match(fs.readFileSync(path.join(p, '.git', 'info', 'exclude'), 'utf8'), /^research\/$/m);
  const text = fs.readFileSync(spec.promptFile, 'utf8');
  assert.ok(text.includes('list and open the files and folders in this project and its git history that could'), 'Better Claude names the folder when no assistant did');
  assert.strictEqual(spec.sources, 'the files and folders in this project and its git history');
  if (!spec.args.includes('--settings')) return; // no Node on PATH: no hooks, by design
  const hooks = JSON.parse(fs.readFileSync(argAfter(spec, '--settings'), 'utf8')).hooks;
  assert.deepStrictEqual(Object.keys(hooks), ['PreCompact', 'SessionStart', 'Stop']);
  assert.strictEqual(hooks.SessionStart[0].matcher, 'compact');
  const cmd = hooks.Stop[0].hooks[0].command;
  assert.ok(cmd.includes('research-hooks.js" stop "'));
  const launchFile = cmd.match(/stop "([^"]+)"/)[1];
  const launch = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
  assert.strictEqual(path.resolve(launch.project), path.resolve(p));
  assert.ok(launch.since <= Date.now() && launch.stateDir);
  // With a person watching, a stop is theirs to answer: no Stop hook.
  const watched = core.buildLaunch({ project: p, model: 'opus', style: 'research', mode: 'interactive' }).spec;
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(argAfter(watched, '--settings'), 'utf8')).hooks), ['PreCompact', 'SessionStart']);
});

test('research style: the sources the assistant wrote are used, and an empty list drops the explore block', () => {
  const a = core.buildLaunch({ project: proj, model: 'opus', style: 'research', sources: 'the papers in docs/' }).spec;
  assert.ok(fs.readFileSync(a.promptFile, 'utf8').includes('list and open the papers in docs/ that'));
  const b = core.buildLaunch({ project: proj, model: 'opus', style: 'research', sources: '' }).spec;
  assert.ok(!fs.readFileSync(b.promptFile, 'utf8').includes('explore broadly'));
  assert.strictEqual(core.defaultSources(path.join(dir, 'nothing-here')), '');
  const other = core.buildLaunch({ project: proj, model: 'opus', style: 'normal' }).spec;
  assert.ok(!other.args.includes('--agents') && other.sources === undefined);
});
