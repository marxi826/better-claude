'use strict';
// Everything the console UI (cli.js) relies on: config, project list, context scan,
// prompt and settings files, and the launch spec for Claude Code.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const profiles = require('./profiles');
const brief = require('./brief');
const assistant = require('./assistant');
const projectMap = require('./map');
const checks = require('./checks');
const finder = require('./projects');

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
  agents: {},            // subagents that differ from the standard: { reviewer: { model: 'fable', effort: 'xhigh' } }
  overrides: {},         // { fable: { 'fable-ownership': false } }
  custom: {},            // { fable: 'extra text' }
  globalCustom: '',
  session: 'new',        // 'new' | 'continue' | 'resume'
  projects: [],          // [{ path, lastOpened, model, pinned, lastPrompt, lastSession }]
  importClaudeProjects: true,
  newProjectRoot: path.join(HOME, 'projects'),
  gitInit: true,
  statusLine: true,
  findProjects: true,    // look for projects in the home folder and the usual places
  checks: 'auto',        // the project checks: 'auto' (looked for once, run when the user turned them on) | 'off'
  map: 'auto',           // the project map: 'auto' (made before a session that has none) | 'off'
  permissions: 'auto',   // 'auto' (Anthropic's classifier blocks dangerous actions) | 'bypass' (nothing is checked)
  protectSecrets: true,  // Claude cannot read .env files and keys
  protectWork: true,     // Claude cannot run git commands that throw away work nobody committed
  autoUpdate: true,      // look for a newer Better Claude at the start and install it
  extraArgs: '',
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

const SAVABLE = ['model', 'mode', 'style', 'codeMode', 'effort', 'agents', 'overrides', 'custom', 'globalCustom', 'session', 'importClaudeProjects',
  'newProjectRoot', 'gitInit', 'statusLine', 'map', 'checks', 'findProjects', 'permissions', 'protectSecrets', 'protectWork', 'autoUpdate', 'extraArgs'];

// Several bcc windows can run at the same time and share one file, so take over
// what another one saved before changing anything.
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
  envCache = { claude, claudeVersion, node, graphify, home: HOME, platform: process.platform };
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
    let latest = 0, latestId = null;
    for (const f of files) {
      const t = fs.statSync(path.join(dir, f)).mtimeMs;
      if (t > latest) { latest = t; latestId = f.slice(0, -'.jsonl'.length); }
    }
    return { sessions: files.length, lastActive: latest || null, latestId };
  } catch {
    return { sessions: 0, lastActive: null, latestId: null };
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

const foundProjects = () => finder.findProjects({ home: HOME, extra: [config.newProjectRoot] });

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
  if (config.findProjects) {
    for (const f of foundProjects()) {
      const known = seen.has(path.resolve(f.path).toLowerCase());
      add(f.path, { about: f.about, touched: f.touched, ...(known ? {} : { source: 'found' }) });
    }
  }
  const list = [...seen.values()];
  const recency = (x) => Math.max(x.lastOpened || 0, x.lastActive || 0);
  list.sort((a, b) => (b.pinned - a.pinned) || (recency(b) - recency(a)) || ((b.touched || 0) - (a.touched || 0)) || a.name.localeCompare(b.name));
  return list;
}

// prompt: the message the assistant prepared, for the conversation with the id sessionId. A follow-up starts from it, but
// only while that is still the last conversation in the folder (see previousPrompt).
const MAX_LAST_PROMPT = 6000;
function rememberProject(p, model, prompt, sessionId = null) {
  syncConfig();
  const key = path.resolve(p).toLowerCase();
  const existing = config.projects.find((x) => path.resolve(x.path).toLowerCase() === key);
  if (existing) { existing.lastOpened = Date.now(); existing.model = model || existing.model; }
  else config.projects.push({ path: path.resolve(p), lastOpened: Date.now(), model, pinned: false });
  if (prompt !== undefined) Object.assign(config.projects.find((x) => path.resolve(x.path).toLowerCase() === key), { lastPrompt: prompt.slice(0, MAX_LAST_PROMPT), lastSession: sessionId });
  writeConfig();
}

// The message that the last conversation in a folder started with, or '' when that conversation is another one: started
// without bcc, or after /clear. No message is better than the wrong one.
function previousPrompt(dir) {
  const known = config.projects.find((x) => path.resolve(x.path).toLowerCase() === path.resolve(dir).toLowerCase());
  return known && known.lastPrompt && known.lastSession && known.lastSession === lastSessionInfo(dir).latestId ? known.lastPrompt : '';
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

// The project map, see map.js. Never throws: a project without a map still opens.
function mapState(dir) {
  try { return projectMap.state(dataDir, dir); } catch { return { status: 'none', files: 0 }; }
}
function buildMap(dir, onProgress, fresh = false) {
  const { claude } = detectEnv();
  if (!claude) throw new Error('Claude Code was not found on PATH.');
  return projectMap.build({ claude, dataDir, dir: path.resolve(dir), onProgress, fresh });
}

// The project checks, see checks.js. Never throws: a project without checks still opens.
function checksState(dir) {
  try { return checks.state(dataDir, dir); } catch { return { status: 'none', checks: [] }; }
}
function findChecks(dir, onProgress) {
  const { claude } = detectEnv();
  if (!claude) throw new Error('Claude Code was not found on PATH.');
  const { map } = mapState(dir);
  return checks.find({ claude, dataDir, dir: path.resolve(dir), onProgress, facts: map ? projectMap.toFacts(map) : '' });
}
const toggleCheck = (dir, index) => checks.toggle(dataDir, dir, index);
const approveCheck = (dir, index, id) => checks.approve(dataDir, dir, index, id);
const runChecks = (dir, onProgress, first = false) => checks.run({ dataDir, dir: path.resolve(dir), onProgress, first });

// The end of a session: brings the map up to date in the background, so the next session finds a good one.
// Runs as a process of its own, because this terminal may be closed now. Returns whether it started.
function mapAfterSession(dir, start = spawn) {
  if (config.map === 'off') return false;
  const { status, updating } = mapState(dir);
  if (updating || !['none', 'old'].includes(status)) return false;
  try {
    const child = start(process.execPath, [path.join(SRC, 'cli.js'), 'map', path.resolve(dir)], { cwd: dataDir, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => { /* the next session makes it */ });
    child.unref();
    return true;
  } catch { return false; }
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
    map: mapState(dir),
    checks: checksState(dir),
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

// Windows starts no program with a longer command line than 32,767 characters, and cmd.exe takes only 8,191.
const MAX_COMMAND = { exe: 32000, cmd: 8000 };
const commandLength = (claude, args) => [claude, ...args].reduce((n, a) => n + a.length + (a.match(/["\\]/g) || []).length + 3, 0);

// A first message that is too long for the command line goes into a file, and Claude is told to read it. The file has
// a folder of its own, so that Claude may read this message and not the files of other sessions.
// goal: { done, minutes }, what a /goal says next to the file.
function messageInFile(message, base, goal) {
  const dir = base + '.message';
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'message.md');
  const command = (message.match(/^\/[\w:-]+\s+/) || [''])[0]; // "/goal ..." stays a command
  fs.writeFileSync(file, message.slice(command.length));
  if (isGoal(message)) return { dir, text: brief.shortGoal(fwd(file), goal) };
  return { dir, text: command + 'Read the file "' + fwd(file) + '" first, all of it. It is my message to you, too long for the command line. Then do what it says, as if I had written it here.' };
}

const isGoal = (message) => message.startsWith('/goal ');
function fwd(p) { return p.replace(/\\/g, '/'); }

// Settings for one session, passed with --settings: the context status line, Code Mode
// when the user decides it for this session (Claude Code ignores the variable in project
// settings, but accepts it here), and the research hooks. One file per session, so sessions
// do not change each other. researchFile: the launch file the research hooks read, or null.
// Also outside the project. Not .env.example: it holds no secrets.
const SECRETS = ['.env', '.env.local', '.env.*.local', '.env.production', '.env.development', '.env.staging', '.env.test', '*.pem', '*.key', '*.pfx', '*.p12', '*.keystore', 'id_rsa', 'id_ed25519', 'id_ecdsa',
  'credentials.json', 'secrets.json', 'secrets.yml', 'secrets.yaml', 'secrets.toml'].map((p) => 'Read(//**/' + p + ')');

// Git commands that throw away work nobody committed. Nothing brings it back, so this is a rule and not a matter of judgment.
// The user can still run them, with "!" in front. A rule sees only the text of a command, so it stops slips, not tricks.
const LOSES_WORK = ['git reset --hard*', 'git * --hard*', ...['clean *', 'restore *', 'stash drop*', 'stash clear*',
  'checkout -- *', 'checkout * -- *', 'checkout .*', 'checkout HEAD *', // files; a branch name cannot start with a dot
  ...['checkout -f', 'checkout --force', 'switch -f', 'switch --force', 'switch --discard-changes'].flatMap((c) => { const [verb, flag] = c.split(' '); return [c, c + ' *', verb + ' * ' + flag, verb + ' * ' + flag + ' *']; }),
].flatMap((c) => ['git ' + c, 'git -C * ' + c])]
  .flatMap((c) => ['Bash(' + c + ')', 'PowerShell(' + c + ')']);

function sessionSettings({ codeMode, nodePath, mode, researchFile = null, checksFile = null }) {
  const settings = {};
  if (config.statusLine && nodePath) {
    settings.statusLine = { type: 'command', command: '"' + fwd(nodePath) + '" "' + fwd(path.join(SRC, 'statusline.js')) + '"', padding: 0, refreshInterval: 30 }; // the time left also counts down while nothing happens
  }
  if (codeMode === 'on' || codeMode === 'off') settings.env = { [CODE_MODE_VAR]: codeMode === 'on' ? '1' : '0' };
  const deny = [...(config.protectSecrets ? SECRETS : []), ...(config.protectWork ? LOSES_WORK : [])];
  if (deny.length) settings.permissions = { deny };
  if (nodePath) {
    const time = (event) => [{ hooks: [{ type: 'command', command: '"' + fwd(nodePath) + '" "' + fwd(path.join(SRC, 'time-hooks.js')) + '" ' + event, timeout: 10 }] }];
    settings.hooks = { UserPromptSubmit: time('prompt'), PostToolBatch: time('tools') };
    const compact = (event) => [{ type: 'command', command: '"' + fwd(nodePath) + '" "' + fwd(path.join(SRC, 'compact-hooks.js')) + '" ' + event, timeout: 15 }];
    settings.hooks.PreCompact = [{ hooks: compact('pre') }];
    settings.hooks.SessionStart = [{ matcher: 'compact', hooks: compact('start') }, { matcher: 'clear', hooks: [{ type: 'command', command: '"' + fwd(nodePath) + '" "' + fwd(path.join(SRC, 'handover.js')) + '" start', timeout: 10 }] }];
  }
  if (checksFile && nodePath) {
    settings.hooks.Stop = [{ hooks: [{ type: 'command', command: '"' + fwd(nodePath) + '" "' + fwd(path.join(SRC, 'check-hooks.js')) + '" stop "' + fwd(checksFile) + '"', timeout: 600, statusMessage: 'Running the project checks' }] }];
  }
  if (researchFile && nodePath) {
    const hook = (event) => [{ type: 'command', command: '"' + fwd(nodePath) + '" "' + fwd(path.join(SRC, 'research-hooks.js')) + '" ' + event + ' "' + fwd(researchFile) + '"', timeout: 15 }];
    Object.assign(settings.hooks, {
      PreCompact: [{ hooks: hook('precompact') }],
      SessionStart: [...settings.hooks.SessionStart, { matcher: 'compact', hooks: hook('start') }],
      // Only for unattended runs: with a person watching, a stop is theirs to answer.
      ...(mode === 'autonomous' ? { Stop: [{ hooks: hook('stop') }] } : {}),
    });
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

// opts: project, model, effort, agents, mode, style, codeMode, session, and for a session set up by
// the assistant: prompt (the first message), overrides (profile blocks, only for this session),
// sources (research style: what the project holds) and auto (the assistant also picked the model).
// minutes: the deadline. The clock starts here.
const permissionArgs = () => (config.permissions === 'bypass' ? ['--dangerously-skip-permissions'] : ['--permission-mode', 'auto']);

function buildLaunch(opts) {
  const env = detectEnv();
  const model = profiles.getModel(opts.model || config.model);
  const mode = opts.mode || config.mode;
  const style = profiles.styleFor(model.key, opts.style || config.style);
  const cwd = path.resolve(opts.project);
  const research = style === 'research';
  const own = opts.agents || config.agents || {};
  const setup = profiles.agentSetup(own);
  const changed = profiles.agentsIn(model.key, style).filter((k) => setup[k].changed);
  const sources = research ? (typeof opts.sources === 'string' ? opts.sources : defaultSources(cwd)) : undefined;
  const session = opts.session || 'new';
  // A conversation that ran in Code Mode can only be resumed in Code Mode, so never force it off there.
  let codeMode = opts.codeMode || config.codeMode;
  if (codeMode === 'off' && session !== 'new') codeMode = 'auto';
  // A conversation that goes on keeps the prompt it started with, so only a new one gets the map.
  const known = session === 'new' && config.map !== 'off' ? mapState(cwd) : null;
  const map = known && known.map ? projectMap.toPrompt(known.map, known) : '';
  // The checks run when Claude stops, in a new conversation and in one that goes on. Research changes no code.
  // One whose script changed waits until the user has looked at it, so the prompt does not promise it.
  const active = config.checks !== 'off' && !research && env.node ? checks.active(checksState(cwd)) : [];
  const ready = active.filter((c) => !c.changed);
  const firstMessage = (opts.prompt || '').trim();
  const elsewhere = session === 'new' && config.findProjects && !projectMap.isProject(cwd) ? finder.toPrompt(foundProjects()) : '';
  const profile = [profiles.composePrompt({
    modelKey: model.key,
    mode,
    style,
    overrides: opts.overrides || (config.overrides || {})[model.key] || {},
    custom: (config.custom || {})[model.key] || '',
    globalCustom: config.globalCustom || '',
    sources,
    fullSuite: ready.some(checks.isTests) && !isGoal(firstMessage),
    agents: own,
  }), checks.toPrompt(ready, isGoal(firstMessage)), elsewhere, map].filter((t) => t.trim()).join('\n\n');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.join(dataDir, 'sessions', stamp + '-' + model.key);
  const promptFile = base + '.prompt.md';
  fs.writeFileSync(promptFile, profile);

  const picked = opts.effort && opts.effort !== 'auto' ? opts.effort : null;
  // CLAUDE_CODE_EFFORT_LEVEL would also win over the levels of the subagents. When the user chose those, the
  // session gets that level as a flag instead, which counts for the main conversation only.
  const shellEffort = process.env.CLAUDE_CODE_EFFORT_LEVEL;
  const effort = picked || (changed.length && profiles.EFFORTS.includes(shellEffort) ? shellEffort : null);
  const args = [];
  // First, because options that take lists (such as --add-dir) would swallow it. A leading
  // space keeps a message that starts with "-" from being read as an option.
  if (firstMessage) args.push(firstMessage.startsWith('-') ? ' ' + firstMessage : firstMessage);
  args.push('--model', model.id, ...permissionArgs());
  args.push('--add-dir', path.join(SRC, 'session')); // its skills: /next and /fresh
  if (profile.trim()) args.push('--append-system-prompt-file', promptFile);
  if (effort) args.push('--effort', effort);
  args.push('--agents', JSON.stringify(profiles.sessionAgents(model.key, style, own, { mode, overrides: opts.overrides || (config.overrides || {})[model.key] || {} })));
  let researchFile = null;
  if (research) {
    researchFile = base + '.research.json';
    fs.writeFileSync(researchFile, JSON.stringify({ project: cwd, since: Date.now(), stateDir: path.join(dataDir, 'sessions') }, null, 2));
    excludeFromGit(cwd, 'research');
  }
  let checksFile = null;
  if (active.length) {
    checksFile = base + '.checks.json';
    fs.writeFileSync(checksFile, JSON.stringify({ project: cwd, checks: checks.fileOf(dataDir, cwd), state: base + '.checks-state.json', print: checks.fingerprint(cwd) }));
  }
  const settings = sessionSettings({ codeMode, nodePath: env.node, mode, researchFile, checksFile });
  if (settings) {
    fs.writeFileSync(base + '.settings.json', JSON.stringify(settings, null, 2));
    args.push('--settings', base + '.settings.json');
  }
  if (session === 'continue') args.push('--continue');
  if (session === 'resume') args.push('--resume');
  // An id of our own, so that a follow-up knows which conversation its first message belongs to.
  const extra = splitArgs(config.extraArgs);
  const sessionId = session === 'new' && !extra.some((a) => /^(-c|-r|--continue|--resume|--session-id|--fork-session)(=|$)/.test(a)) ? crypto.randomUUID() : null;
  if (sessionId) args.push('--session-id', sessionId);
  args.push(...extra);
  if (firstMessage && (isGoal(firstMessage) && firstMessage.length - '/goal '.length > brief.MAX_GOAL || commandLength(env.claude || '', args) > (/\.(cmd|bat)$/i.test(env.claude || '') ? MAX_COMMAND.cmd : MAX_COMMAND.exe))) {
    const { dir, text } = messageInFile(firstMessage, base, { done: opts.done, minutes: opts.minutes });
    args[0] = text;
    args.splice(args.indexOf('--add-dir'), 0, '--add-dir', dir);
  }

  const minutes = opts.minutes > 0 ? opts.minutes : 0;
  // The deadline lives in a file, so it can change while the session runs (timeleft.js).
  const timeFile = base + '.time.json';
  fs.writeFileSync(timeFile, JSON.stringify(minutes ? { end: Date.now() + minutes * 60000, total: minutes * 60000 } : {}));
  const shownCodeMode = codeMode === 'auto' ? (userCodeMode() === 'on' ? 'on' : 'off') : codeMode;
  const others = profiles.otherModel(setup, model.key);
  const free = (name, key) => !process.env[name] || !!(own.other && own.other[key]); // what the user set outside bcc stays, unless they chose it here too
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
    permissions: config.permissions === 'bypass' ? 'bypass' : 'auto',
    firstMessage,
    sessionId,
    ...(research ? { sources, researchHooks: !!env.node } : {}),
    promptTokens: profiles.estimateTokens(profile),
    promptFile,
    mapTokens: profiles.estimateTokens(map),
    checks: ready.length,
    agents: changed.map((k) => profiles.AGENTS[k].label.toLowerCase() + ' ' + profiles.agentText(setup[k])),
    styleLabel: profiles.styleText(style, own).label,
    minutes,
    env: {
      ...(free('CLAUDE_CODE_SUBAGENT_EFFORT', 'effort') ? { CLAUDE_CODE_SUBAGENT_EFFORT: setup.other.effort } : {}),
      // Under Fable, a subagent without a model of its own would run on Fable too.
      ...(others && free('CLAUDE_CODE_SUBAGENT_MODEL', 'model') ? { CLAUDE_CODE_SUBAGENT_MODEL: profiles.getModel(others).id } : {}),
      // A fork copies the whole conversation and runs at the lead's effort. Without forks Claude can also wait for a subagent.
      ...(process.env.CLAUDE_CODE_FORK_SUBAGENT ? {} : { CLAUDE_CODE_FORK_SUBAGENT: '0' }),
      BETTER_CLAUDE: '1', BETTER_CLAUDE_MODEL: model.name, BETTER_CLAUDE_MODE: mode,
      BETTER_CLAUDE_TIME: timeFile,
      BETTER_CLAUDE_HANDOVER: base + '.handover.md',
      ...(checksFile ? { BETTER_CLAUDE_CHECKS: base + '.checks-state.json' } : {}),
    },
    addPath: path.join(SRC, 'bin'),
    // Claude Code ranks CLAUDE_CODE_EFFORT_LEVEL above --effort, so an effort picked here
    // would be ignored while it is set. The launcher removes it for this session only.
    unsetEnv: effort ? ['CLAUDE_CODE_EFFORT_LEVEL'] : [],
    warnings: profiles.compatWarnings({ claudeVersion: env.claudeVersion, modelKey: model.key, codeMode: shownCodeMode, style, agents: own }),
  };
  return { spec };
}

// Starts the setup assistant for a request in a project. Returns { done, cancel }.
// own: the user's own setup, when they chose the model. Without it the assistant picks everything.
// followup: the request is the next message for the last conversation in the folder, or with resume for one that the
// user picks when Claude Code starts.
function assist({ project, request, answers, round, current, change, own, followup, resume, minutes }) {
  const env = detectEnv();
  if (!env.claude) throw new Error('Claude Code was not found on PATH.');
  if (!request || !request.trim()) throw new Error('Write what you want to do first.');
  const dir = path.resolve(project);
  const { map } = config.map === 'off' ? {} : mapState(dir);
  const ready = config.checks === 'off' ? [] : checks.active(checksState(dir)).filter((c) => !c.changed);
  const facts = assistant.projectFacts(dir, projectStats(dir)) + (map ? '\n\n' + projectMap.toFacts(map) : '')
    + (ready.length ? '\n\nThese checks run by themselves whenever Claude stops after a change: ' + ready.map((c) => c.run + ' (' + c.name + ')').join('; ') : '');
  return assistant.ask({ claude: env.claude, workDir: dataDir, facts, request, answers, round, current, change, own, minutes,
    followup: followup ? { previous: resume ? '' : previousPrompt(dir), picked: !!resume } : null });
}

// Keeps the sessions folder small: prompt, settings and research files older than 14 days go.
function pruneSessions() {
  const dir = path.join(dataDir, 'sessions');
  const cutoff = Date.now() - 14 * 24 * 3600 * 1000;
  try {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { recursive: true, force: true });
    }
  } catch { /* ignore */ }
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
  VERSION, init, getState, saveConfig, listProjects, createProject, projectContext, rememberProject, detectEnv,
  buildLaunch, assist, userCodeMode, defaultSources, excludeFromGit, projectStats, graphInfo, buildGraph, mapState, buildMap, mapAfterSession, checksState, findChecks, toggleCheck, approveCheck, previousPrompt, runChecks, encodeProjectDir, splitArgs, userEffortDefaults,
  _config: () => config,
};
