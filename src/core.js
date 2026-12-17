'use strict';
// Everything Better Claude does outside the window: config, project list,
// context scan, prompt files and starting Claude Code in a terminal.
// Plain Node so it can be tested without Electron.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const profiles = require('./profiles');
const audit = require('./audit');
const assistant = require('./assistant');

const HOME = os.homedir();
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const CLAUDE_JSON = path.join(process.env.CLAUDE_CONFIG_DIR || HOME, '.claude.json');
const SRC = __dirname;
const VERSION = require('../package.json').version;
const CODE_MODE_VAR = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';

let dataDir = null;
let config = null;
let envCache = null;

const DEFAULT_CONFIG = {
  version: 1,
  model: 'opus',
  mode: 'interactive',
  style: 'normal',       // 'normal' | 'exact' | 'team' | 'research' (see profiles.STYLES)
  codeMode: 'auto',      // 'auto' (your own Claude Code setting) | 'on' | 'off'
  effort: {},            // { fable: 'auto' | 'low' | ... }
  overrides: {},         // { fable: { 'fable-ownership': false } }
  custom: {},            // { fable: 'extra text' }
  globalCustom: '',
  session: 'new',        // 'new' | 'continue' | 'resume'
  projects: [],          // [{ path, lastOpened, model, pinned }]
  importClaudeProjects: true,
  newProjectRoot: path.join(HOME, 'projects'),
  gitInit: true,
  terminal: 'auto',      // 'auto' | 'wt' | 'console'
  statusLine: true,
  extraArgs: '',
  explorerMenu: false,
};

function init(dir) {
  dataDir = dir;
  fs.mkdirSync(path.join(dataDir, 'sessions'), { recursive: true });
  config = loadConfig();
  pruneSessions();
}

function configPath() { return path.join(dataDir, 'config.json'); }

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    const known = Object.entries(raw).filter(([key]) => key in DEFAULT_CONFIG); // drops settings of removed features
    return { ...DEFAULT_CONFIG, ...Object.fromEntries(known) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function writeConfig() {
  const tmp = configPath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  fs.renameSync(tmp, configPath());
}

const SAVABLE = ['model', 'mode', 'style', 'codeMode', 'effort', 'overrides', 'custom', 'globalCustom', 'session', 'importClaudeProjects',
  'newProjectRoot', 'gitInit', 'terminal', 'statusLine', 'extraArgs', 'explorerMenu'];

// The window app and the console can run at the same time and share one file, so
// take over what the other one saved before changing anything.
function syncConfig() {
  if (fs.existsSync(configPath())) Object.assign(config, loadConfig());
  return config;
}

function saveConfig(patch = {}) {
  syncConfig();
  for (const key of Object.keys(patch)) {
    if (SAVABLE.includes(key)) config[key] = patch[key];
  }
  writeConfig();
  return config;
}

// ---------------------------------------------------------------- environment

function which(cmd) {
  try {
    const out = execFileSync('where.exe', [cmd], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || null;
  } catch {
    return null;
  }
}

// Claude Code from npm is a claude.cmd on PATH. Going through cmd.exe would garble prompts
// with line breaks, quotes or %, so use the program behind it when it is there.
function nativeClaude(found) {
  if (!found || !/\.cmd$/i.test(found)) return found;
  const exe = path.join(path.dirname(found), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  return fs.existsSync(exe) ? exe : found;
}

function detectEnv(force = false) {
  if (envCache && !force) return envCache;
  // BETTER_CLAUDE_CLAUDE points at a specific Claude Code executable (also used by tests).
  const override = process.env.BETTER_CLAUDE_CLAUDE;
  const claude = nativeClaude((override && fs.existsSync(override) ? override : null) || which('claude.exe') || which('claude.cmd') || which('claude'));
  const node = which('node.exe');
  const wt = which('wt.exe');
  const graphify = which('graphify.exe');
  let claudeVersion = null;
  if (claude) {
    try {
      const opts = { encoding: 'utf8', windowsHide: true, timeout: 15000 };
      claudeVersion = (/\.(cmd|bat)$/i.test(claude)
        ? execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '""' + claude + '" --version"'], { ...opts, windowsVerbatimArguments: true })
        : execFileSync(claude, ['--version'], opts)).trim();
    } catch { /* leave null */ }
  }
  envCache = { claude, claudeVersion, node, wt, graphify, home: HOME, platform: process.platform };
  return envCache;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// Effort that Claude Code will use when Better Claude passes no --effort flag. In the user
// settings file Claude Code ignores a top-level effortLevel for these models, so only the
// level saved per model counts there.
function userEffortDefaults(settings = readJson(path.join(CLAUDE_DIR, 'settings.json')) || {}) {
  const out = {};
  for (const m of profiles.MODELS) {
    const perModel = settings.modelSettings && settings.modelSettings[m.id] && settings.modelSettings[m.id].effortLevel;
    out[m.key] = process.env.CLAUDE_CODE_EFFORT_LEVEL || perModel || 'medium';
  }
  return out;
}

// Whether Claude Code starts in Code Mode without a word from Better Claude:
// 'on', 'off' (a 0 somewhere, which nothing can override) or 'unset'.
function userCodeMode() {
  const settings = readJson(path.join(CLAUDE_DIR, 'settings.json')) || {};
  const values = [process.env[CODE_MODE_VAR], settings.env && settings.env[CODE_MODE_VAR]].filter((v) => v !== undefined && v !== '').map(String);
  if (values.includes('0')) return 'off';
  return values.includes('1') ? 'on' : 'unset';
}

// ---------------------------------------------------------------- projects

function encodeProjectDir(p) {
  return p.replace(/[^a-zA-Z0-9]/g, '-');
}

function lastSessionInfo(projectPath) {
  const dir = path.join(CLAUDE_DIR, 'projects', encodeProjectDir(projectPath));
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
    let latest = 0;
    for (const f of files) {
      const t = fs.statSync(path.join(dir, f)).mtimeMs;
      if (t > latest) latest = t;
    }
    return { sessions: files.length, lastActive: latest || null };
  } catch {
    return { sessions: 0, lastActive: null };
  }
}

function isTempPath(p) {
  return /\\AppData\\Local\\Temp\\/i.test(p) || /[\\/]tmp[\\/]/i.test(p);
}

function claudeCodeProjects() {
  const data = readJson(CLAUDE_JSON);
  if (!data || !data.projects) return [];
  return Object.keys(data.projects)
    .filter((p) => !isTempPath(p) && path.resolve(p) !== path.resolve(HOME))
    .filter((p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });
}

function listProjects() {
  const seen = new Map();
  const add = (p, extra) => {
    const key = path.resolve(p).toLowerCase();
    if (seen.has(key)) { Object.assign(seen.get(key), extra); return; }
    let exists = false;
    try { exists = fs.statSync(p).isDirectory(); } catch { /* missing */ }
    const info = lastSessionInfo(p);
    seen.set(key, { path: path.resolve(p), name: path.basename(p) || p, exists, sessions: info.sessions, lastActive: info.lastActive, source: 'claude', ...extra });
  };
  for (const pr of config.projects) add(pr.path, { source: 'app', lastOpened: pr.lastOpened, model: pr.model, pinned: !!pr.pinned });
  if (config.importClaudeProjects) for (const p of claudeCodeProjects()) add(p, {});
  const list = [...seen.values()];
  const recency = (x) => Math.max(x.lastOpened || 0, x.lastActive || 0);
  list.sort((a, b) => (b.pinned - a.pinned) || (recency(b) - recency(a)) || a.name.localeCompare(b.name));
  return list;
}

function rememberProject(p, model) {
  syncConfig();
  const key = path.resolve(p).toLowerCase();
  const existing = config.projects.find((x) => path.resolve(x.path).toLowerCase() === key);
  if (existing) { existing.lastOpened = Date.now(); existing.model = model || existing.model; }
  else config.projects.push({ path: path.resolve(p), lastOpened: Date.now(), model, pinned: false });
  writeConfig();
}

function forgetProject(p) {
  syncConfig();
  const key = path.resolve(p).toLowerCase();
  config.projects = config.projects.filter((x) => path.resolve(x.path).toLowerCase() !== key);
  writeConfig();
  return listProjects();
}

function pinProject(p, pinned) {
  rememberProject(p);
  const key = path.resolve(p).toLowerCase();
  const pr = config.projects.find((x) => path.resolve(x.path).toLowerCase() === key);
  pr.pinned = !!pinned;
  writeConfig();
  return listProjects();
}

const INVALID_NAME = /[<>:"/\\|?*\x00-\x1f]|^\s|\s$|^\.+$|^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

function createProject({ parent, name, git }) {
  if (!parent || !path.isAbsolute(parent)) throw new Error('Choose a full folder path for the location, for example C:\\Users\\you\\projects.');
  if (!name || INVALID_NAME.test(name)) throw new Error('"' + (name || '') + '" is not a valid folder name.');
  const dir = path.join(parent, name);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error('A folder with files already exists at ' + dir);
  fs.mkdirSync(dir, { recursive: true });
  let gitOk = false;
  if (git) {
    try { execFileSync('git', ['init', '-q'], { cwd: dir, windowsHide: true, stdio: 'ignore' }); gitOk = true; } catch { /* git missing */ }
  }
  rememberProject(dir);
  return { path: dir, git: gitOk };
}

// ---------------------------------------------------------------- context scan

function fileInfo(file, scope, note) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    return { path: file, scope, note, bytes: st.size, tokens: Math.ceil(st.size / 4) };
  } catch {
    return null;
  }
}

function countEntries(dir, filter) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter(filter).length; } catch { return 0; }
}

function gitBranch(dir) {
  let cur = dir;
  for (let i = 0; i < 40; i++) {
    const head = path.join(cur, '.git', 'HEAD');
    try {
      const txt = fs.readFileSync(head, 'utf8').trim();
      const m = txt.match(/^ref: refs\/heads\/(.+)$/);
      return m ? m[1] : txt.slice(0, 7);
    } catch { /* keep walking */ }
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}

// Counts source files, to tell large projects apart. Uses git when it can, else a bounded walk.
const CODE_EXT = new Set(('ts tsx js jsx mts cts mjs cjs py pyi go rs cs php java kt swift rb lua luau dart scala vue svelte ' +
  'c h cc cpp cxx hpp').split(' '));
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'vendor', 'venv', '.venv', 'env', '__pycache__', 'site-packages', 'target', 'bin', 'obj', '.next', '.nuxt', 'coverage', 'graphify-out']);
const LARGE_PROJECT = 500; // source files

function projectStats(dir, { maxEntries = 20000, maxMs = 1200 } = {}) {
  let files = 0;
  let truncated = false;
  const types = {}; // file extension -> count, for the setup assistant (names only)
  const count = (name) => {
    const base = name.slice(name.lastIndexOf('/') + 1);
    const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1).toLowerCase() : '';
    if (ext && ext.length <= 8 && !/^env/.test(ext)) types[ext] = (types[ext] || 0) + 1;
    if (CODE_EXT.has(ext)) files++;
  };
  try {
    // core.fsmonitor=false: never run a monitor program a repository configured.
    const out = execFileSync('git', ['-C', dir, '-c', 'core.fsmonitor=false', 'ls-files', '-co', '--exclude-standard', '-z'],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 128 * 1024 * 1024, timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });
    for (const f of out.split('\0')) if (f && !f.split('/').some((part) => SKIP_DIRS.has(part))) count(f);
  } catch {
    const start = Date.now();
    const queue = [dir];
    let seen = 0;
    while (queue.length) {
      if (seen > maxEntries || Date.now() - start > maxMs) { truncated = true; break; }
      let entries = [];
      const cur = queue.shift();
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        seen++;
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) queue.push(path.join(cur, e.name)); }
        else if (e.isFile()) count(e.name);
      }
    }
  }
  return { files, truncated, large: files >= LARGE_PROJECT, types };
}

// The graphify code graph of a project, or null.
function graphInfo(dir) {
  try { return { builtAt: fs.statSync(path.join(dir, 'graphify-out', 'graph.json')).mtimeMs }; } catch { return null; }
}

// Keeps a folder that Better Claude's features write (graphify-out/, research/) out of git
// through .git/info/exclude, so no tracked file changes. Does nothing outside a git repository.
function excludeFromGit(dir, folder) {
  try {
    const exclude = path.join(dir, '.git', 'info', 'exclude');
    const cur = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
    const listed = new RegExp('^/?' + folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/?$', 'm');
    if (fs.statSync(path.join(dir, '.git')).isDirectory() && !listed.test(cur)) {
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.writeFileSync(exclude, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + folder + '/\n');
    }
  } catch { /* not a git repository */ }
}

// Builds or refreshes the code graph: local parsing only, no model calls.
function buildGraph(dir, onLine = () => {}) {
  const exe = (envCache && envCache.graphify) || which('graphify.exe');
  if (!exe) return Promise.reject(new Error('graphify is not installed on this computer.'));
  excludeFromGit(dir, 'graphify-out');
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['update', '.'], { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let tail = [];
    const feed = (d) => {
      for (const l of String(d).split(/\r?\n/)) if (l.trim()) { tail = [...tail.slice(-5), l.trim()]; onLine(l.trim()); }
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('error', reject);
    child.on('exit', (code) => {
      const info = graphInfo(dir);
      if (code === 0 && info) resolve({ ...info, summary: (tail.find((l) => /nodes/.test(l)) || '').replace(/^\[[^\]]*\]\s*/, '') });
      else reject(new Error('graphify failed: ' + (tail[tail.length - 1] || 'exit code ' + code)));
    });
  });
}

// What Claude Code will load into context at startup for this folder.
function projectContext(projectPath) {
  let dir = path.resolve(projectPath);
  if (!fs.existsSync(dir)) return { exists: false, path: dir, name: path.basename(dir), memory: [], memoryTokens: 0 };
  if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir); // a dropped file opens its folder
  const memory = [];
  const push = (x) => { if (x) memory.push(x); };
  push(fileInfo(path.join(CLAUDE_DIR, 'CLAUDE.md'), 'User', 'all your projects'));
  // Ancestors from the drive root down to the parent folder.
  const ancestors = [];
  let cur = path.dirname(dir);
  while (cur && path.dirname(cur) !== cur) { ancestors.unshift(cur); cur = path.dirname(cur); }
  if (cur) ancestors.unshift(cur);
  for (const a of ancestors) {
    push(fileInfo(path.join(a, 'CLAUDE.md'), 'Parent folder', path.basename(a) || a));
    push(fileInfo(path.join(a, '.claude', 'CLAUDE.md'), 'Parent folder', path.basename(a) || a));
  }
  push(fileInfo(path.join(dir, 'CLAUDE.md'), 'Project', 'shared with the team'));
  push(fileInfo(path.join(dir, '.claude', 'CLAUDE.md'), 'Project', 'shared with the team'));
  push(fileInfo(path.join(dir, 'CLAUDE.local.md'), 'Local', 'only on this computer'));
  const rulesDir = path.join(dir, '.claude', 'rules');
  try {
    for (const f of fs.readdirSync(rulesDir)) if (f.endsWith('.md')) push(fileInfo(path.join(rulesDir, f), 'Rule', f));
  } catch { /* no rules */ }
  const mcp = readJson(path.join(dir, '.mcp.json'));
  const info = lastSessionInfo(dir);
  return {
    exists: true,
    path: dir,
    name: path.basename(dir),
    memory,
    memoryTokens: memory.reduce((s, m) => s + m.tokens, 0),
    mcpServers: mcp && mcp.mcpServers ? Object.keys(mcp.mcpServers) : [],
    skills: countEntries(path.join(dir, '.claude', 'skills'), (e) => e.isDirectory()),
    agents: countEntries(path.join(dir, '.claude', 'agents'), (e) => e.isFile() && e.name.endsWith('.md')),
    commands: countEntries(path.join(dir, '.claude', 'commands'), (e) => e.isFile() && e.name.endsWith('.md')),
    projectSettings: fs.existsSync(path.join(dir, '.claude', 'settings.json')),
    branch: gitBranch(dir),
    stats: projectStats(dir),
    graph: graphInfo(dir),
    sessions: info.sessions,
    lastActive: info.lastActive,
  };
}

// ---------------------------------------------------------------- launch

function splitArgs(str) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(str || ''))) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

function fwd(p) { return p.replace(/\\/g, '/'); }

// Settings for one session, passed with --settings: the context status line, Code Mode
// when the user decides it for this session (Claude Code ignores the variable in project
// settings, but accepts it here), and the research hooks. One file per session, so sessions
// do not change each other. researchFile: the launch file the research hooks read, or null.
function sessionSettings({ codeMode, nodePath, mode, researchFile = null }) {
  const settings = {};
  if (config.statusLine && nodePath) {
    settings.statusLine = { type: 'command', command: '"' + fwd(nodePath) + '" "' + fwd(path.join(SRC, 'statusline.js')) + '"', padding: 0 };
  }
  if (codeMode === 'on' || codeMode === 'off') settings.env = { [CODE_MODE_VAR]: codeMode === 'on' ? '1' : '0' };
  if (researchFile && nodePath) {
    const hook = (event) => [{ type: 'command', command: '"' + fwd(nodePath) + '" "' + fwd(path.join(SRC, 'research-hooks.js')) + '" ' + event + ' "' + fwd(researchFile) + '"', timeout: 15 }];
    settings.hooks = {
      PreCompact: [{ hooks: hook('precompact') }],
      SessionStart: [{ matcher: 'compact', hooks: hook('start') }],
      // Only for unattended runs: with a person watching, a stop is theirs to answer.
      ...(mode === 'autonomous' ? { Stop: [{ hooks: hook('stop') }] } : {}),
    };
  }
  return Object.keys(settings).length ? settings : null;
}

// What the research style's "explore broadly" block names when the setup assistant did not
// write it: what is in the folder, in plain words. Empty for an empty folder, which leaves
// the block out.
function defaultSources(dir) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => !/^(\.git|node_modules|\.env.*)$/i.test(n)); } catch { /* unreadable */ }
  if (!names.length) return '';
  const parts = ['the files and folders in this project'];
  if (fs.existsSync(path.join(dir, '.git'))) parts.push('its git history');
  if (graphInfo(dir)) parts.push('the code graph in graphify-out/');
  return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0];
}

// opts: project, model, effort, mode, style, codeMode, session, and for a session set up by
// the assistant: prompt (the first message), overrides (profile blocks, only for this session),
// sources (research style: what the project holds) and auto (the assistant also picked the model).
function buildLaunch(opts) {
  const env = detectEnv();
  const model = profiles.getModel(opts.model || config.model);
  const mode = opts.mode || config.mode;
  const style = profiles.styleFor(model.key, opts.style || config.style);
  const cwd = path.resolve(opts.project);
  const research = style === 'research';
  const sources = research ? (typeof opts.sources === 'string' ? opts.sources : defaultSources(cwd)) : undefined;
  const session = opts.session || 'new';
  // A conversation that ran in Code Mode can only be resumed in Code Mode, so never force it off there.
  let codeMode = opts.codeMode || config.codeMode;
  if (codeMode === 'off' && session !== 'new') codeMode = 'auto';
  const profile = profiles.composePrompt({
    modelKey: model.key,
    mode,
    style,
    overrides: opts.overrides || (config.overrides || {})[model.key] || {},
    custom: (config.custom || {})[model.key] || '',
    globalCustom: config.globalCustom || '',
    sources,
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.join(dataDir, 'sessions', stamp + '-' + model.key);
  const promptFile = base + '.prompt.md';
  fs.writeFileSync(promptFile, profile);

  const effort = opts.effort && opts.effort !== 'auto' ? opts.effort : null;
  const firstMessage = (opts.prompt || '').trim();
  const args = [];
  // First, because options that take lists (such as --add-dir) would swallow it. A leading
  // space keeps a message that starts with "-" from being read as an option.
  if (firstMessage) args.push(firstMessage.startsWith('-') ? ' ' + firstMessage : firstMessage);
  args.push('--model', model.id, '--dangerously-skip-permissions');
  if (profile.trim()) args.push('--append-system-prompt-file', promptFile);
  if (effort) args.push('--effort', effort);
  const agents = profiles.sessionAgents(model.key, style);
  if (agents) args.push('--agents', JSON.stringify(agents));
  let researchFile = null;
  if (research) {
    researchFile = base + '.research.json';
    fs.writeFileSync(researchFile, JSON.stringify({ project: cwd, since: Date.now(), stateDir: path.join(dataDir, 'sessions') }, null, 2));
    excludeFromGit(cwd, 'research');
  }
  const settings = sessionSettings({ codeMode, nodePath: env.node, mode, researchFile });
  if (settings) {
    fs.writeFileSync(base + '.settings.json', JSON.stringify(settings, null, 2));
    args.push('--settings', base + '.settings.json');
  }
  if (session === 'continue') args.push('--continue');
  if (session === 'resume') args.push('--resume');
  args.push(...splitArgs(config.extraArgs));

  const shownCodeMode = codeMode === 'auto' ? (userCodeMode() === 'on' ? 'on' : 'off') : codeMode;
  const spec = {
    cwd,
    claude: env.claude,
    args,
    model: { key: model.key, id: model.id, name: model.name, accent: model.accent },
    effort: effort || 'auto (' + (userEffortDefaults()[model.key]) + ')',
    mode,
    style,
    codeMode: shownCodeMode,
    session,
    firstMessage,
    ...(research ? { sources, researchHooks: !!(settings && settings.hooks) } : {}),
    promptTokens: profiles.estimateTokens(profile),
    promptFile,
    shellAfterExit: true,
    env: { BETTER_CLAUDE: '1', BETTER_CLAUDE_MODEL: model.name, BETTER_CLAUDE_MODE: mode },
    // Claude Code ranks CLAUDE_CODE_EFFORT_LEVEL above --effort, so an effort picked here
    // would be ignored while it is set. The launcher removes it for this session only.
    unsetEnv: effort ? ['CLAUDE_CODE_EFFORT_LEVEL'] : [],
    warnings: profiles.compatWarnings({ claudeVersion: env.claudeVersion, modelKey: model.key, codeMode: shownCodeMode }),
  };
  const specFile = base + '.json';
  fs.writeFileSync(specFile, JSON.stringify(spec, null, 2));
  return { spec, specFile };
}

// Starts the setup assistant for a request in a project. Returns { done, cancel }.
// own: the user's own setup, when they chose the model. Without it the assistant picks everything.
function assist({ project, request, answers, current, change, own }) {
  const env = detectEnv();
  if (!env.claude) throw new Error('Claude Code was not found on PATH.');
  if (!request || !request.trim()) throw new Error('Write what you want to do first.');
  const dir = path.resolve(project);
  return assistant.ask({ claude: env.claude, workDir: dataDir, facts: assistant.projectFacts(dir, projectStats(dir)), request, answers, current, change, own });
}

function wtEscape(s) { return String(s).replace(/;/g, '\\;'); }

function launch(opts) {
  if (!opts || !opts.project) throw new Error('Pick a project first.');
  if (!fs.existsSync(opts.project)) throw new Error('This folder no longer exists: ' + opts.project);
  const env = detectEnv(!envCache || !envCache.claude);
  if (!env.claude) throw new Error('Claude Code was not found on PATH. Install it, then restart Better Claude.');
  const { spec, specFile } = buildLaunch(opts);
  const title = openTerminal(spec, specFile, env);
  // Automatic picks a model for one task; that is not the project's usual model.
  rememberProject(spec.cwd, opts.auto ? undefined : spec.model.key);
  return { ok: true, title, command: commandPreview(spec), projects: listProjects() };
}

// Opens a new terminal window that runs launcher.js with the session file.
function openTerminal(spec, specFile, env = detectEnv()) {
  const title = spec.model.name + ' · ' + path.basename(spec.cwd);
  openWindow({ title, accent: spec.model.accent, cwd: spec.cwd, script: path.join(SRC, 'launcher.js'), args: [specFile] }, env);
  return title;
}

// Opens Anthropic's prompt audit for a project (or the home folder) in a new window.
function openAudit(project) {
  const env = detectEnv();
  const problem = audit.problem(env);
  if (problem) throw new Error(problem);
  const cwd = project && fs.existsSync(project) ? path.resolve(project) : HOME;
  const title = 'Prompt audit \u00b7 ' + path.basename(cwd);
  openWindow({ title, accent: '#d97757', cwd, script: path.join(SRC, 'cli.js'), args: ['audit'] }, env);
  return title;
}

function openWindow({ title, accent, cwd, script, args }, env) {
  // Scripts run under the system Node when there is one, otherwise under
  // Electron in Node mode (ELECTRON_RUN_AS_NODE), started from a small .cmd file.
  let runner;
  if (env.node) {
    runner = [env.node, script, ...args];
  } else {
    const cmdFile = path.join(dataDir, 'sessions', 'run-' + Date.now() + '.cmd');
    fs.writeFileSync(cmdFile, '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n' + [process.execPath, script, ...args].map((a) => '"' + a + '"').join(' ') + '\r\n');
    runner = ['cmd.exe', '/c', cmdFile];
  }
  const useWt = config.terminal === 'wt' || (config.terminal === 'auto' && env.wt);
  if (useWt && env.wt) {
    const wtArgs = ['-w', 'new', 'new-tab', '--title', title, '--tabColor', accent, '-d', cwd, ...runner].map(wtEscape);
    const child = spawn(env.wt, wtArgs, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
  } else {
    // "start" opens a new console window. Quote each part for cmd.
    const q = (s) => '"' + String(s).replace(/"/g, '') + '"';
    const line = 'start ' + q(title) + ' /D ' + q(cwd) + ' ' + runner.map(q).join(' ');
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
    child.unref();
  }
}

// "researcher: Sonnet 5.5, verifier: Opus 5.5" for an --agents value.
function agentNames(json) {
  try {
    return Object.entries(JSON.parse(json)).map(([name, a]) => {
      const m = profiles.MODELS.find((x) => x.id === a.model);
      return name + (m ? ': ' + m.name : '');
    }).join(', ');
  } catch { return 'agents'; }
}

function commandPreview(spec) {
  const q = (a) => (/[\s"]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a);
  const short = (a, i, all) => {
    if (a === spec.promptFile) return '<profile>.md';
    if (all[i - 1] === '--agents') return '<' + agentNames(a) + '>';
    if (all[i - 1] === '--settings') return '<session>.json';
    return a.length > 60 ? a.slice(0, 57) + '...' : a;
  };
  return ['claude', ...spec.args.map(short)].map(q).join(' ');
}

// Keeps the sessions folder small: prompt and spec files older than 14 days go.
function pruneSessions() {
  const dir = path.join(dataDir, 'sessions');
  const cutoff = Date.now() - 14 * 24 * 3600 * 1000;
  try {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
    }
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- explorer menu

const MENU_KEYS = ['HKCU\\Software\\Classes\\Directory\\shell\\BetterClaude', 'HKCU\\Software\\Classes\\Directory\\Background\\shell\\BetterClaude'];

function setExplorerMenu(on, electronExe, appDir) {
  const icon = path.join(appDir, 'assets', 'icon.ico');
  for (const key of MENU_KEYS) {
    if (on) {
      const target = key.includes('Background') ? '%V' : '%1';
      execFileSync('reg.exe', ['add', key, '/ve', '/d', 'Open in Better Claude', '/f'], { windowsHide: true });
      if (fs.existsSync(icon)) execFileSync('reg.exe', ['add', key, '/v', 'Icon', '/d', icon, '/f'], { windowsHide: true });
      execFileSync('reg.exe', ['add', key + '\\command', '/ve', '/d', '"' + electronExe + '" "' + appDir + '" "' + target + '"', '/f'], { windowsHide: true });
    } else {
      try { execFileSync('reg.exe', ['delete', key, '/f'], { windowsHide: true, stdio: 'ignore' }); } catch { /* not there */ }
    }
  }
  return saveConfig({ explorerMenu: !!on });
}

// ---------------------------------------------------------------- state

function pathFromArgv(argv) {
  // argv: [electron, appDir, maybePath] in dev; [exe, maybePath] when packaged.
  for (const a of argv.slice(1)) {
    if (!a || a.startsWith('-')) continue;
    try {
      const p = path.resolve(a);
      if (fs.statSync(p).isDirectory() && !fs.existsSync(path.join(p, 'src', 'main.js'))) return p;
    } catch { /* not a folder */ }
  }
  return null;
}

function getState() {
  syncConfig();
  return {
    version: VERSION,
    config,
    env: detectEnv(),
    userEffort: userEffortDefaults(),
    userCodeMode: userCodeMode(),
    projects: listProjects(),
    dataDir,
  };
}

module.exports = {
  VERSION, init, getState, saveConfig, listProjects, forgetProject, pinProject, createProject, projectContext, rememberProject, detectEnv,
  launch, buildLaunch, assist, userCodeMode, defaultSources, excludeFromGit, agentNames, openTerminal, openAudit, commandPreview, projectStats, graphInfo, buildGraph, setExplorerMenu, pathFromArgv, encodeProjectDir, splitArgs, userEffortDefaults,
  _config: () => config,
};
