#!/usr/bin/env node
'use strict';
// Better Claude, console edition.
// A Claude Code-style terminal UI: pick a project and a model, then Claude Code
// starts right here in this terminal with the model's prompt profile.
// Shares projects, profiles and settings with the window app.
//
//   bcc                     pick everything in the UI
//   bcc .                   this folder, then pick the model
//   bcc . -m fable -y       launch straight away
//   bcc . -t "fix login"    Sonnet writes the prompt and tunes the profile; you approve it
//   bcc . -a                automatic: say what you want, Sonnet picks the model too
//   bcc audit               Anthropic's prompt audit for this folder
//   bcc --help              all options
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const P = require('./profiles');
const audit = require('./audit');

// ---------------------------------------------------------------- styling
const E = '\x1b[';
const fg = (r, g, b) => (s) => E + '38;2;' + r + ';' + g + ';' + b + 'm' + s + E + '39m';
const hexFg = (hex) => { const n = parseInt(hex.slice(1), 16); return fg((n >> 16) & 255, (n >> 8) & 255, n & 255); };
const bold = (s) => E + '1m' + s + E + '22m';
const italic = (s) => E + '3m' + s + E + '23m';
const inverse = (s) => E + '7m' + s + E + '27m';
// Colors of Claude Code's dark theme.
const C = {
  claude: fg(215, 119, 87),
  suggestion: fg(177, 185, 249),
  text: fg(230, 230, 230),
  gray: fg(153, 153, 153),
  faint: fg(108, 108, 108),
  border: fg(136, 136, 136),
  ok: fg(78, 186, 101),
  err: fg(255, 107, 128),
  warn: fg(255, 193, 7),
};

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
const strip = (s) => String(s).replace(ANSI_RE, '');
const vlen = (s) => [...strip(s)].length;

// Cuts a styled string to at most max visible characters.
function trunc(s, max) {
  s = String(s);
  if (vlen(s) <= max) return s;
  if (max <= 0) return '';
  const esc = /\x1b\[[0-9;?]*[A-Za-z]/y;
  let out = '', n = 0, i = 0;
  while (i < s.length && n < max - 1) {
    esc.lastIndex = i;
    const m = esc.exec(s);
    if (m) { out += m[0]; i += m[0].length; continue; }
    const ch = String.fromCodePoint(s.codePointAt(i));
    out += ch; i += ch.length; n++;
  }
  return out + '…' + E + '0m';
}
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - vlen(s)));
const fit = (s, n) => pad(trunc(s, n), n);

function box(lines, width, color = C.border) {
  const inner = width - 4;
  return [
    color('╭' + '─'.repeat(width - 2) + '╮'),
    ...lines.map((l) => color('│') + ' ' + fit(l, inner) + ' ' + color('│')),
    color('╰' + '─'.repeat(width - 2) + '╯'),
  ];
}

function wrap(text, width) {
  const out = [];
  for (const para of String(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/)) {
      if (!line) line = word;
      else if (vlen(line) + 1 + vlen(word) <= width) line += ' ' + word;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

const HOME = os.homedir();
const shortPath = (p) => (p && p.toLowerCase().startsWith(HOME.toLowerCase()) ? '~' + p.slice(HOME.length) : p || '');
const norm = (p) => path.resolve(p || '.').toLowerCase();
const tok = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n || 0));
function rel(ms) {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  if (s < 86400 * 30) return Math.floor(s / 86400) + ' d ago';
  return new Date(ms).toLocaleDateString();
}
const model = (key) => P.MODELS.find((m) => m.key === key) || P.MODELS[1];
const dot = (m) => hexFg(m.accent)('◆');

function resolveModel(name) {
  if (!name) return null;
  const n = String(name).toLowerCase().replace(/[\s._-]/g, '');
  const m = P.MODELS.find((x) => x.key === n || x.id.replace(/-/g, '') === n || x.name.toLowerCase().replace(/[\s.]/g, '') === n || x.family.toLowerCase() === n);
  return m ? m.key : null;
}

// ---------------------------------------------------------------- state
const EFFORT_VALUES = ['auto', ...P.EFFORTS];
const MODE_VALUES = Object.keys(P.MODES);
const SESSION_VALUES = ['new', 'continue', 'resume'];
const SESSION_LABEL = { new: 'new conversation', continue: 'continue last', resume: 'pick from list' };
const STYLE_VALUES = Object.keys(P.STYLES);
const CODE_VALUES = ['auto', 'on', 'off'];
// "prompt": the first message, optional. "auto": let Sonnet pick everything instead.
const LAUNCH_ROWS = ['project', 'model', 'effort', 'mode', 'style', 'codemode', 'session', 'profile', 'prompt', 'launch', 'auto'];
const REVIEW_ROWS = ['start', 'adjust', 'words'];
const DECIDE = 'Decide for me';

const COMMANDS = [
  { name: 'auto', desc: 'Automatic: say what you want, Sonnet picks the model and setup' },
  { name: 'prompt', desc: 'Sonnet writes the prompt and tunes the profile, your model stays' },
  { name: 'model', args: 'fable | opus | sonnet | haiku', desc: 'Choose the model' },
  { name: 'effort', args: 'auto | low | medium | high | xhigh | max', desc: 'Set the effort level' },
  { name: 'mode', args: 'interactive | autonomous', desc: 'Switch the prompt mode' },
  { name: 'style', args: 'normal | exact | team | research', desc: 'Normal, exact task, Fable plans and Opus codes, or research' },
  { name: 'code', args: 'auto | on | off', desc: 'Code Mode (experimental) for this session' },
  { name: 'session', args: 'new | continue | resume', desc: 'Start fresh or resume a conversation' },
  { name: 'profile', desc: 'View and edit the prompt profile' },
  { name: 'project', desc: 'Choose another project' },
  { name: 'new', args: 'name', desc: 'Create a new project' },
  { name: 'open', args: 'path', desc: 'Open a folder by path' },
  { name: 'statusline', desc: 'Turn the context status line on or off' },
  { name: 'graph', desc: 'Map a large project for Claude (graphify, local)' },
  { name: 'audit', desc: 'Run Anthropic\'s prompt audit on your instructions' },
  { name: 'launch', desc: 'Start Claude Code now' },
  { name: 'app', desc: 'Open the Better Claude window app' },
  { name: 'help', desc: 'Show keys and commands' },
  { name: 'exit', desc: 'Quit' },
];

function createState({ config, env = {}, userEffort = {}, projects = [], cwd = process.cwd(), actions = {}, version = '', hasApp = false, userCodeMode = 'unset' }) {
  return {
    version,
    hasApp, // the window app is part of this install
    cfg: config,
    env,
    userEffort,
    projects,
    cwd,
    actions,
    screen: 'project',
    back: [],
    input: '',
    sel: { project: 0, model: 0, launch: 0, profile: 0, quiz: 0, review: 0, slash: 0 },
    task: null,  // text of a background job, shown above the input
    project: null,
    ctx: null,
    model: config.model || 'opus',
    mode: config.mode || 'interactive',
    style: config.style || 'normal',
    codeMode: config.codeMode || 'auto',
    userCodeMode, // what Claude Code does when Better Claude says nothing: 'on' | 'off' | 'unset'
    request: '',  // what the user asked for, in their own words
    job: null,    // running Sonnet call: { input, from, started, cancel }
    quiz: null,   // { questions, answers, plan }
    auto: false,  // Automatic was chosen: Sonnet also picks the model, effort and code mode
    fixed: [],    // 'mode' and 'style' when given on the command line: Sonnet leaves them alone
    plan: null,   // what the assistant returned, for this session only; see applyPlan()
    pasting: false,
    session: 'new',
    effort: { ...(config.effort || {}) },
    newGit: config.gitInit !== false,
    shortcuts: false,
    message: null,
    width: 100,
    rows: 32,
  };
}

const effortOf = (S) => S.effort[S.model] || 'auto';
const ownOverrides = (S, key = S.model) => (S.cfg.overrides || {})[key] || {};
const overridesOf = (S) => (S.plan ? S.plan.overrides : ownOverrides(S));
const styleOf = (S) => P.styleFor(S.model, S.style);
const enabledBlocks = (S) => P.modulesFor(S.model).filter((x) => P.isEnabled(x, S.model, S.mode, overridesOf(S), styleOf(S)));
const codeModeText = (S) => (S.codeMode === 'auto' ? 'auto (' + (S.userCodeMode === 'on' ? 'on' : 'off') + ')' : S.codeMode);
const promptOf = (S) => (S.plan ? (S.plan.ownWords ? S.request : S.plan.prompt) : '');
const launchRows = (S) => LAUNCH_ROWS.filter((r) => r !== 'auto' || !S.plan);
const focusLaunch = (S, row = 'launch') => { S.sel.launch = launchRows(S).indexOf(row); };
function composed(S) {
  return P.composePrompt({
    modelKey: S.model, mode: S.mode, style: S.style, overrides: overridesOf(S),
    custom: (S.cfg.custom || {})[S.model] || '', globalCustom: S.cfg.globalCustom || '',
    sources: S.plan ? S.plan.sources : undefined,
  });
}
function save(S, patch) {
  Object.assign(S.cfg, patch);
  if (S.actions.save) S.actions.save(patch);
}
// Settings chosen by hand are remembered, except the ones Sonnet set for this session (plan.before).
function keep(S, patch) {
  const own = Object.entries(patch).filter(([k]) => !(S.plan && k in S.plan.before));
  if (own.length) save(S, Object.fromEntries(own));
}
function say(S, text, kind = 'info') { S.message = { text, kind }; }

function go(S, screen) {
  if (S.screen !== screen) S.back.push(S.screen);
  S.screen = screen;
  S.input = '';
  S.shortcuts = false;
}
function goBack(S) {
  const prev = S.back.pop();
  if (!prev) return;
  S.screen = prev;
  S.input = '';
  if (prev === 'ask' || prev === 'project' || prev === 'model') dropPlan(S);
  if (prev === 'ask') S.input = S.request; // keep what was written
  if (prev === 'review') S.sel.review = 0; // enter starts
}

function setModel(S, key) {
  if (S.plan && key !== S.model) S.plan.overrides = S.plan.auto ? {} : ownOverrides(S, key); // Sonnet's were for the other model
  S.model = key;
  S.sel.model = P.MODELS.findIndex((m) => m.key === key);
  if (S.style === 'team' && key !== 'fable') S.style = 'normal'; // only Fable leads a team
  keep(S, { model: key, style: S.style });
}

function setStyle(S, style) {
  if (style === 'team' && S.model !== 'fable') { S.beforeTeam = S.model; setModel(S, 'fable'); }
  const leavingTeam = S.style === 'team' && style !== 'team';
  S.style = style;
  keep(S, { style });
  if (leavingTeam && S.beforeTeam) { setModel(S, S.beforeTeam); S.beforeTeam = null; }
}

function selectProject(S, p) {
  const ctx = S.actions.projectContext(p);
  if (!ctx || !ctx.exists) { say(S, 'Folder not found: ' + p, 'err'); return false; }
  S.project = ctx.path;
  S.ctx = ctx;
  const known = S.projects.find((x) => norm(x.path) === norm(ctx.path));
  if (known && known.model) setModel(S, known.model);
  else S.sel.model = Math.max(0, P.MODELS.findIndex((m) => m.key === S.model));
  S.session = 'new';
  S.request = '';
  // A project with a remembered model goes straight to the launch screen.
  go(S, known && known.model ? 'launch' : 'model');
  focusLaunch(S);
  return true;
}

// Opens the "what do you want" screen. Sonnet writes the prompt and tunes the profile (mode,
// style, blocks). auto: it also picks the model, effort and code mode.
function openAsk(S, auto) {
  if (!S.project) return say(S, 'Choose a project first.', 'err');
  dropPlan(S);
  S.back = S.back.filter((x) => x !== 'ask' && x !== 'review');
  S.auto = auto;
  if (S.screen === 'ask' || S.screen === 'review') S.screen = 'ask'; else go(S, 'ask');
  S.input = S.request;
  return undefined;
}

// ---------------------------------------------------------------- assistant
// The user's own setup, which Sonnet starts from when they chose the model.
function ownSetup(S) {
  const { mode, style } = S.plan ? S.plan.before : S;
  return { model: S.model, mode, style: P.styleFor(S.model, style), overrides: ownOverrides(S), fixed: S.fixed };
}

// Sends the request to Sonnet. The answer is either questions or a finished setup.
function startAssist(S, input) {
  if (!S.env.claude) return say(S, 'Claude Code was not found on PATH.', 'err');
  const job = { input, from: S.screen, started: Date.now(), cancel: () => {} };
  S.job = job;
  S.screen = 'busy';
  S.input = '';
  const failed = (e) => {
    if (S.job !== job) return;
    S.job = null;
    S.screen = job.from === 'quiz' ? 'ask' : job.from;
    S.input = input.change || S.request;
    say(S, e.message + '. Press enter to try again.', 'err');
    redraw(S);
  };
  try {
    const call = S.actions.assist({ project: S.project, request: S.request, ...(S.auto ? {} : { own: ownSetup(S) }), ...input });
    job.cancel = call.cancel;
    return call.done.then(({ questions, plan }) => {
      if (S.job !== job) return; // cancelled
      S.job = null;
      if (questions.length) {
        S.quiz = { questions, answers: [], plan };
        S.sel.quiz = 0;
        S.screen = 'quiz';
      } else applyPlan(S, plan);
      redraw(S);
    }).catch(failed);
  } catch (e) { return failed(e); }
}

function cancelJob(S) {
  const { from, input, cancel } = S.job;
  S.job = null;
  cancel();
  S.screen = from === 'quiz' ? 'ask' : from;
  S.input = input.change || S.request;
}

function answer(S, text) {
  const q = S.quiz;
  q.answers.push({ question: q.questions[q.answers.length].question, answer: text });
  S.sel.quiz = 0;
  S.input = '';
  if (q.answers.length < q.questions.length) return;
  // Nothing new to tell Sonnet: its best guess is already there.
  if (q.answers.every((a) => a.answer === DECIDE)) applyPlan(S, q.plan);
  else startAssist(S, { answers: q.answers });
}

// Shows the result for review. What Sonnet set replaces the user's own settings until the plan
// is dropped; "before" holds those settings.
function applyPlan(S, plan) {
  const before = S.plan ? S.plan.before
    : { mode: S.mode, style: S.style, ...(S.auto ? { model: S.model, effort: S.effort, codeMode: S.codeMode } : {}) };
  S.plan = { auto: S.auto, prompt: plan.prompt, reason: plan.reason, overrides: plan.overrides, sources: plan.sources, ownWords: false, before };
  S.mode = plan.mode;
  S.style = plan.style;
  if (S.auto) {
    S.model = plan.model;
    S.sel.model = P.MODELS.findIndex((m) => m.key === plan.model);
    S.effort = { ...before.effort, [plan.model]: plan.effort };
    S.codeMode = plan.codeMode;
  }
  S.session = 'new';
  S.quiz = null;
  if (S.back[S.back.length - 1] !== 'ask') S.back.push('ask');
  S.screen = 'review';
  S.sel.review = 0;
  S.input = '';
}

function dropPlan(S) {
  if (!S.plan) return;
  const { auto, before } = S.plan;
  S.plan = null;
  if (!auto && S.style !== before.style) setStyle(S, before.style); // also back from Fable after choosing the team by hand
  Object.assign(S, before);
  S.sel.model = P.MODELS.findIndex((m) => m.key === S.model);
}

// The current setup in the assistant's own terms, so it can change just one thing.
function currentPlan(S) {
  const on = [], off = [];
  for (const [id, v] of Object.entries(S.plan.overrides)) (v ? on : off).push(id);
  return { prompt: promptOf(S), model: S.model, effort: effortOf(S), mode: S.mode, style: styleOf(S), code_mode: S.codeMode, blocks_on: on, blocks_off: off, ...(typeof S.plan.sources === 'string' ? { sources: S.plan.sources } : {}) };
}

// ---------------------------------------------------------------- lists
function projectItems(S) {
  const q = S.input.startsWith('/') ? '' : S.input.trim().toLowerCase();
  const match = (p) => !q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q);
  const items = [];
  const cwdName = path.basename(S.cwd) || S.cwd;
  if (!q || cwdName.toLowerCase().includes(q) || S.cwd.toLowerCase().includes(q) || 'this folder'.includes(q)) {
    const known = S.projects.find((x) => norm(x.path) === norm(S.cwd));
    items.push({ kind: 'cwd', path: S.cwd, name: 'This folder', sub: cwdName, model: known && known.model, when: known && Math.max(known.lastOpened || 0, known.lastActive || 0) });
  }
  for (const p of S.projects) {
    if (norm(p.path) === norm(S.cwd) || !p.exists || !match(p)) continue;
    items.push({ kind: 'project', path: p.path, name: p.name, model: p.model, pinned: p.pinned, when: Math.max(p.lastOpened || 0, p.lastActive || 0) });
  }
  items.push({ kind: 'new', name: 'New project…' });
  items.push({ kind: 'open', name: 'Open a folder by path…' });
  return items;
}

function profileItems(S) {
  const mods = P.modulesFor(S.model);
  return [...mods.filter((m) => m.models.length === 1), ...mods.filter((m) => m.models.length > 1)];
}

function slashMatches(S) {
  if (!S.input.startsWith('/')) return [];
  const commands = COMMANDS.filter((c) => c.name !== 'graph' || S.env.graphify); // only useful with graphify
  const body = S.input.slice(1);
  const name = body.split(/\s+/)[0].toLowerCase();
  if (/\s/.test(body)) return commands.filter((c) => c.name === name);
  return commands.filter((c) => c.name.startsWith(name));
}

// ---------------------------------------------------------------- actions
function cycle(list, value, dir) {
  const i = Math.max(0, list.indexOf(value));
  return list[(i + dir + list.length) % list.length];
}

function changeValue(S, row, dir) {
  if (row === 'effort') {
    S.effort = { ...S.effort, [S.model]: cycle(EFFORT_VALUES, effortOf(S), dir) };
    keep(S, { effort: S.effort });
  } else if (row === 'mode') {
    S.mode = cycle(MODE_VALUES, S.mode, dir);
    keep(S, { mode: S.mode });
  } else if (row === 'style') {
    setStyle(S, cycle(STYLE_VALUES, styleOf(S), dir));
  } else if (row === 'codemode') {
    S.codeMode = cycle(CODE_VALUES, S.codeMode, dir);
    keep(S, { codeMode: S.codeMode });
  } else if (row === 'session') {
    const allowed = S.ctx && S.ctx.sessions ? SESSION_VALUES : ['new'];
    S.session = cycle(allowed, S.session, dir);
    if (allowed.length === 1) say(S, 'This folder has no Claude Code conversations to resume yet.');
  }
}

function toggleModule(S, mod) {
  const ov = overridesOf(S);
  const now = !P.isEnabled(mod, S.model, S.mode, ov, styleOf(S));
  const next = { ...ov };
  if (now === P.defaultOn(mod, S.model, S.mode, styleOf(S))) delete next[mod.id]; else next[mod.id] = now;
  if (S.plan) { S.plan.overrides = next; return; } // for this session only
  save(S, { overrides: { ...(S.cfg.overrides || {}), [S.model]: next } });
}

function launch(S) {
  if (!S.project) { say(S, 'Choose a project first.', 'err'); go(S, 'project'); return; }
  if (!S.env.claude) { say(S, 'Claude Code was not found on PATH.', 'err'); return; }
  S.actions.launch({
    project: S.project, model: S.model, effort: effortOf(S), mode: S.mode, style: styleOf(S), codeMode: S.codeMode, session: S.session,
    ...(S.plan ? { prompt: promptOf(S), overrides: S.plan.overrides } : {}),
    ...(S.plan && typeof S.plan.sources === 'string' ? { sources: S.plan.sources } : {}),
    ...(S.plan && S.plan.auto ? { auto: true } : {}),
  });
}

const redraw = (S) => { if (S.actions.redraw) S.actions.redraw(); };

function startGraph(S) {
  if (!S.project) return say(S, 'Choose a project first.', 'err');
  if (S.task) return say(S, 'Still working: ' + S.task, 'err');
  if (!S.env.graphify) return say(S, 'graphify is not installed on this computer.', 'err');
  const dir = S.project;
  const name = path.basename(dir);
  S.task = 'Mapping ' + name + '\u2026 (about a minute per 1,000 files)';
  return S.actions.buildGraph(dir, (line) => {
    const m = line.match(/(\d+)\/(\d+)/);
    if (m) { S.task = 'Mapping ' + name + '\u2026 ' + m[1] + ' of ' + m[2] + ' files'; redraw(S); }
  }).then((g) => {
    S.task = null;
    if (S.ctx && S.project === dir) S.ctx.graph = { builtAt: g.builtAt };
    say(S, 'Code graph ready' + (g.summary ? ': ' + g.summary.replace(/^Rebuilt:\s*/, '') : '') + '. New sessions here can query it.', 'ok');
  }, (e) => { S.task = null; say(S, e.message, 'err'); }).then(() => redraw(S));
}

function resolveInputPath(S, text) {
  let t = text.trim().replace(/^"|"$/g, '');
  if (!t) return '';
  if (t === '~' || t.startsWith('~/') || t.startsWith('~\\')) t = path.join(HOME, t.slice(1));
  return path.resolve(S.cwd, t);
}

function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

function completions(S) {
  const full = resolveInputPath(S, S.input);
  if (!full) return [];
  const endsWithSep = /[\\/]$/.test(S.input);
  const dir = endsWithSep ? full : path.dirname(full);
  const base = endsWithSep ? '' : path.basename(full).toLowerCase();
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name.toLowerCase().startsWith(base))
      .map((d) => path.join(dir, d.name)).slice(0, 50);
  } catch { return []; }
}

function createFromInput(S) {
  const text = S.input.trim();
  if (!text) { say(S, 'Type a name for the project.', 'err'); return; }
  const full = path.isAbsolute(text) ? text : path.join(S.cfg.newProjectRoot || path.join(HOME, 'projects'), text);
  try {
    const r = S.actions.createProject({ parent: path.dirname(full), name: path.basename(full), git: S.newGit });
    save(S, { gitInit: S.newGit });
    S.back = [];
    S.screen = 'project';
    selectProject(S, r.path);
    say(S, 'Created ' + shortPath(r.path) + (r.git ? ' (git initialized)' : ''), 'ok');
  } catch (e) {
    say(S, e.message, 'err');
  }
}

function runSlash(S, picked) {
  const body = S.input.slice(1).trim();
  const [rawName, ...restParts] = body.split(/\s+/);
  const rest = restParts.join(' ').trim();
  const cmd = COMMANDS.find((c) => c.name === (rawName || '').toLowerCase()) || picked;
  S.input = '';
  S.sel.slash = 0;
  if (!cmd) { say(S, 'Unknown command: /' + rawName, 'err'); return; }
  switch (cmd.name) {
    case 'model': {
      if (rest) { const k = resolveModel(rest); if (!k) return say(S, 'Unknown model: ' + rest, 'err'); setModel(S, k); return say(S, 'Model: ' + model(k).name, 'ok'); }
      if (!S.project) return say(S, 'Choose a project first.', 'err');
      return go(S, 'model');
    }
    case 'effort': {
      if (!rest) { changeValue(S, 'effort', 1); return say(S, 'Effort: ' + effortOf(S)); }
      if (!EFFORT_VALUES.includes(rest)) return say(S, 'Effort must be one of: ' + EFFORT_VALUES.join(', '), 'err');
      S.effort = { ...S.effort, [S.model]: rest };
      keep(S, { effort: S.effort });
      return say(S, 'Effort for ' + model(S.model).name + ': ' + rest, 'ok');
    }
    case 'mode': {
      if (rest && !MODE_VALUES.includes(rest)) return say(S, 'Mode must be interactive or autonomous.', 'err');
      if (rest) { S.mode = rest; keep(S, { mode: rest }); } else changeValue(S, 'mode', 1);
      return say(S, 'Mode: ' + S.mode, 'ok');
    }
    case 'style': {
      if (rest && !STYLE_VALUES.includes(rest)) return say(S, 'Style must be one of: ' + STYLE_VALUES.join(', '), 'err');
      setStyle(S, rest || cycle(STYLE_VALUES, styleOf(S), 1));
      return say(S, 'Style: ' + P.STYLES[styleOf(S)].label + '. ' + P.STYLES[styleOf(S)].hint, 'ok');
    }
    case 'code': {
      if (rest && !CODE_VALUES.includes(rest)) return say(S, 'Code mode must be auto, on or off.', 'err');
      S.codeMode = rest || cycle(CODE_VALUES, S.codeMode, 1);
      keep(S, { codeMode: S.codeMode });
      return say(S, 'Code mode: ' + codeModeText(S), 'ok');
    }
    case 'auto': return openAsk(S, true);
    case 'prompt': return openAsk(S, false);
    case 'session': {
      if (rest && !SESSION_VALUES.includes(rest)) return say(S, 'Session must be new, continue or resume.', 'err');
      if (rest) S.session = rest; else changeValue(S, 'session', 1);
      return say(S, 'Conversation: ' + SESSION_LABEL[S.session], 'ok');
    }
    case 'profile': return go(S, 'profile');
    case 'project': dropPlan(S); S.back = []; S.screen = 'project'; S.input = ''; return undefined;
    case 'new': go(S, 'new'); if (rest) S.input = rest; return undefined;
    case 'open': go(S, 'open'); if (rest) S.input = rest; return undefined;
    case 'statusline': save(S, { statusLine: !S.cfg.statusLine }); return say(S, 'Context status line ' + (S.cfg.statusLine ? 'on' : 'off'), 'ok');
    case 'graph': startGraph(S); return undefined;
    case 'audit': {
      const problem = audit.problem(S.env);
      return problem ? say(S, problem, 'err') : S.actions.audit(S.project);
    }
    case 'launch': return launch(S);
    case 'app':
      if (!S.hasApp) return say(S, 'This install has only the console version.', 'err');
      S.actions.openApp(S.project);
      return say(S, 'Opening the window app…');
    case 'help': S.shortcuts = true; return undefined;
    case 'exit': return S.actions.exit(0);
    default: return undefined;
  }
}

// ---------------------------------------------------------------- keys
const printable = (str, key) => !!str && !key.ctrl && !key.meta && [...str].length === 1 && str >= ' ' && str !== '\x7f';
const TEXT_SCREENS = new Set(['new', 'open', 'ask', 'quiz', 'review']); // "?" is text here
const TASK_SCREENS = new Set(['ask', 'quiz', 'review']); // several lines of free text

// On the free-text screens "/api/users fails" is text, "/model" is a command.
const isCommand = (S) => S.input.startsWith('/') && (!TASK_SCREENS.has(S.screen) || slashMatches(S).length > 0);

function backspace(S, word) {
  S.input = word ? S.input.replace(/\s*\S+\s*$/, '') : [...S.input].slice(0, -1).join('');
}

// Text that arrives as a paste goes in as it is; line breaks in it do not submit.
function pasteKey(S, str, key) {
  if (key.name === 'return' || key.name === 'enter') S.input += TASK_SCREENS.has(S.screen) ? '\n' : ' ';
  else if (key.name === 'tab') S.input += ' ';
  else if (str && !key.ctrl && !key.meta && str >= ' ' && str !== '\x7f') S.input += str;
}

function handleKey(S, str, key = {}) {
  const name = key.name;
  if (name === 'paste-start' || name === 'paste-end') { S.pasting = name === 'paste-start'; return; }
  if (S.pasting) { pasteKey(S, str, key); return; }
  if (S.screen === 'busy') { // Sonnet is working
    if (key.ctrl && (name === 'c' || name === 'd')) { S.job.cancel(); S.actions.exit(0); } else if (name === 'escape') cancelJob(S);
    return;
  }
  if (!(name === 'return' && S.message && S.message.kind === 'err' && S.screen === 'open')) S.message = null;
  if (key.ctrl && name === 'c') { if (S.input) { S.input = ''; return; } S.actions.exit(0); return; }
  if (key.ctrl && name === 'd') { S.actions.exit(0); return; }
  if (name === 'escape') {
    if (S.screen === 'quiz') { S.quiz = null; S.screen = 'ask'; S.input = S.request; } else if (S.input && S.screen !== 'ask') S.input = '';
    else if (S.shortcuts) S.shortcuts = false;
    else goBack(S);
    return;
  }
  if (name === 'tab' && key.shift) { changeValue(S, 'mode', 1); say(S, 'Mode: ' + S.mode + ' · ' + P.MODES[S.mode].hint); return; }

  if (key.ctrl && name === 'u') { S.input = ''; return; }
  if (key.ctrl && name === 'w') { backspace(S, true); return; }

  if (isCommand(S)) {
    const matches = slashMatches(S);
    if (name === 'up' && matches.length) { S.sel.slash = (S.sel.slash - 1 + matches.length) % matches.length; return; }
    if (name === 'down' && matches.length) { S.sel.slash = (S.sel.slash + 1) % matches.length; return; }
    if (name === 'tab') { const m = matches[S.sel.slash]; if (m) S.input = '/' + m.name + (m.args ? ' ' : ''); return; }
    if (name === 'return') { runSlash(S, matches[S.sel.slash]); return; }
    if (name === 'backspace') { S.input = S.input.slice(0, -1); S.sel.slash = 0; return; }
    if (printable(str, key)) { S.input += str; S.sel.slash = 0; }
    return;
  }

  if (name === 'backspace') {
    if (S.input) { backspace(S, key.ctrl || key.meta); if (S.screen === 'project') S.sel.project = 0; }
    return;
  }
  if (str === '/' && !S.input) { S.input = '/'; S.sel.slash = 0; return; }
  if (str === '?' && !S.input && !TEXT_SCREENS.has(S.screen)) { S.shortcuts = !S.shortcuts; return; }
  KEYS[S.screen](S, str, key);
}

function moveSel(S, list, name, page = 8) {
  const n = list.length;
  if (!n) return false;
  const cur = S.sel[S.screen];
  let next = cur;
  if (name === 'up') next = cur - 1;
  else if (name === 'down') next = cur + 1;
  else if (name === 'pageup') next = cur - page;
  else if (name === 'pagedown') next = cur + page;
  else if (name === 'home') next = 0;
  else if (name === 'end') next = n - 1;
  else return false;
  S.sel[S.screen] = Math.max(0, Math.min(n - 1, next));
  return true;
}

function activateProjectItem(S, item) {
  if (!item) return;
  if (item.kind === 'new') return go(S, 'new');
  if (item.kind === 'open') return go(S, 'open');
  S.input = '';
  selectProject(S, item.path);
}

const KEYS = {
  project(S, str, key) {
    const items = projectItems(S);
    if (moveSel(S, items, key.name)) return;
    if (key.name === 'return') return activateProjectItem(S, items[S.sel.project]);
    if (!S.input && /^[1-9]$/.test(str || '')) return activateProjectItem(S, items[Number(str) - 1]);
    if (printable(str, key)) { S.input += str; S.sel.project = 0; }
  },
  model(S, str, key) {
    if (moveSel(S, [...P.MODELS, 'auto'], key.name)) return;
    const pick = (i) => { if (i === P.MODELS.length) return openAsk(S, true); if (!P.MODELS[i]) return; setModel(S, P.MODELS[i].key); go(S, 'launch'); focusLaunch(S); };
    if (key.name === 'return') return pick(S.sel.model);
    if (/^[1-5]$/.test(str || '')) return pick(Number(str) - 1);
  },
  launch(S, str, key) {
    if (moveSel(S, launchRows(S), key.name)) return;
    const row = launchRows(S)[S.sel.launch];
    if (/^[1-4]$/.test(str || '')) { setModel(S, P.MODELS[Number(str) - 1].key); return; }
    if (str === '5' && !S.plan) return openAsk(S, true);
    if (key.name === 'left' || key.name === 'right') return changeValue(S, row, key.name === 'left' ? -1 : 1);
    if (key.name === 'space' || str === ' ') return changeValue(S, row, 1);
    if (key.name === 'return') {
      if (row === 'project') { dropPlan(S); S.back = []; S.screen = 'project'; return; }
      if (row === 'prompt') {
        if (!S.plan) return openAsk(S, false);
        S.back = S.back.filter((x) => x !== 'review');
        S.screen = 'review';
        S.sel.review = 0;
        return;
      }
      if (row === 'auto') return openAsk(S, true);
      if (row === 'model') return go(S, 'model');
      if (row === 'profile') return go(S, 'profile');
      if (row === 'launch') return launch(S);
      return changeValue(S, row, 1);
    }
  },
  ask(S, str, key) {
    if (key.name === 'enter') { S.input += '\n'; return; } // ctrl+j
    if (key.name === 'return') {
      if (!S.input.trim()) return goBack(S); // nothing to say: back to your own setup
      S.request = S.input.trim();
      return startAssist(S, {});
    }
    if (printable(str, key)) S.input += str;
  },
  quiz(S, str, key) {
    const q = S.quiz.questions[S.quiz.answers.length];
    const options = [...q.options, DECIDE];
    if (!S.input && moveSel(S, options, key.name)) return;
    if (key.name === 'return') return answer(S, S.input.trim() || options[S.sel.quiz]);
    if (!S.input && /^[1-9]$/.test(str || '') && options[Number(str) - 1]) return answer(S, options[Number(str) - 1]);
    if (printable(str, key)) S.input += str;
  },
  review(S, str, key) {
    if (!S.input && moveSel(S, REVIEW_ROWS, key.name)) return;
    if (key.name === 'enter') { S.input += '\n'; return; }
    if (key.name === 'return') {
      if (S.input.trim()) return startAssist(S, { current: currentPlan(S), change: S.input.trim() });
      const row = REVIEW_ROWS[S.sel.review];
      if (row === 'start') return launch(S);
      if (row === 'words') { S.plan.ownWords = !S.plan.ownWords; return; }
      go(S, 'launch');
      return focusLaunch(S);
    }
    if (printable(str, key)) S.input += str;
  },
  profile(S, str, key) {
    const items = profileItems(S);
    if (moveSel(S, items, key.name)) return;
    if (key.name === 'return' || key.name === 'space' || str === ' ') toggleModule(S, items[S.sel.profile]);
  },
  new(S, str, key) {
    if (key.name === 'tab') { S.newGit = !S.newGit; return; }
    if (key.name === 'return') return createFromInput(S);
    if (printable(str, key)) S.input += str;
  },
  open(S, str, key) {
    if (key.name === 'tab') {
      const c = completions(S);
      if (c.length) S.input = c[0] + path.sep;
      return;
    }
    if (key.name === 'return') {
      const full = resolveInputPath(S, S.input);
      if (!full) return say(S, 'Type a folder path.', 'err');
      if (!isDir(full)) return say(S, 'Not a folder: ' + full, 'err');
      S.back = [];
      S.screen = 'project'; // esc from the next screen returns to the project list
      selectProject(S, full);
      return;
    }
    if (printable(str, key)) S.input += str;
  },
};

// ---------------------------------------------------------------- rendering
function renderHeader(S) {
  const lines = [
    C.claude('✻') + ' ' + bold('Welcome to Better Claude') + '!' + (S.version ? C.gray('  v' + S.version) : ''),
    '',
    C.gray(italic('  /help for help' + (S.hasApp ? ', /app for the window app' : ''))),
    '',
    C.gray('  cwd: ' + S.cwd),
  ];
  const width = Math.min(S.width - 1, Math.max(48, ...lines.map((l) => vlen(l) + 4)));
  return [...box(lines, width, C.claude), ''];
}

function windowed(count, sel, height) {
  if (count <= height) return { start: 0, end: count, above: 0, below: 0 };
  const h = Math.max(1, height - 2); // room for the "more" lines
  let start = Math.max(0, Math.min(sel - Math.floor(h / 2), count - h));
  const end = Math.min(count, start + h);
  return { start, end, above: start, below: count - end };
}

function pointer(on) { return on ? C.suggestion('❯') + ' ' : '  '; }

function bodyProject(S, height) {
  const W = S.width - 1;
  const items = projectItems(S);
  if (S.sel.project >= items.length) S.sel.project = Math.max(0, items.length - 1);
  const out = [' ' + bold('Choose a project') + C.gray('   type to search · ↑↓ to move · enter to select'), ''];
  const win = windowed(items.length, S.sel.project, height - out.length);
  const nameW = Math.min(30, Math.max(16, Math.floor(W * 0.24)));
  const metaW = 22;
  const pathW = Math.max(10, W - 2 - 4 - nameW - metaW - 4);
  if (win.above) out.push(C.faint('    ↑ ' + win.above + ' more'));
  for (let i = win.start; i < win.end; i++) {
    const it = items[i];
    const on = i === S.sel.project;
    const num = i < 9 ? C.gray(pad((i + 1) + '.', 4)) : '    ';
    let name, sub = '', meta = '';
    if (it.kind === 'new') name = C.claude('+ ') + it.name;
    else if (it.kind === 'open') name = C.claude('→ ') + it.name;
    else {
      name = (it.pinned ? C.claude('● ') : '') + it.name;
      sub = C.gray(it.kind === 'cwd' ? it.sub + '  ' + shortPath(it.path) : shortPath(it.path));
      const m = it.model ? model(it.model) : null;
      meta = (m ? dot(m) + ' ' + C.gray(m.name) + (it.when ? C.gray(' · ') : '') : '') + C.gray(rel(it.when));
    }
    const nameS = on ? C.suggestion(strip(name)) : name;
    out.push(pointer(on) + num + fit(nameS, nameW) + '  ' + fit(sub, pathW) + '  ' + meta);
  }
  if (win.below) out.push(C.faint('    ↓ ' + win.below + ' more'));
  return out;
}

function bodyModel(S) {
  const W = S.width - 1;
  const p = S.ctx ? S.ctx.name : '';
  const out = [' ' + bold('Select model') + C.gray('   for ' + p + ' · enter or 1-5 to choose'),
    C.gray(' Each model gets its own prompt profile, built from Anthropic\'s prompting guide for it.'), ''];
  P.MODELS.forEach((m, i) => {
    const on = i === S.sel.model;
    const cur = m.key === S.model ? C.ok(' ✓') : '  ';
    const name = on ? C.suggestion(m.name) : m.name;
    out.push(pointer(on) + C.gray((i + 1) + '. ') + dot(m) + ' ' + fit(name + cur, 14) + '  ' + fit(C.gray(m.tagline), W - 26));
  });
  const onAuto = S.sel.model === P.MODELS.length;
  out.push(pointer(onAuto) + C.gray((P.MODELS.length + 1) + '. ') + C.claude('\u25cb') + ' ' + fit(onAuto ? C.suggestion('Automatic') : 'Automatic', 14) + '  ' + fit(C.gray('Say what you want. Sonnet picks the model, effort and profile.'), W - 26));
  out.push('');
  if (onAuto) return [...out, C.gray('  \u23bf  You see everything it picked, and the prompt it wrote, before anything starts.')];
  const hl = P.MODELS[S.sel.model];
  for (const tip of hl.tips.slice(0, 2)) wrap(tip, W - 8).forEach((l, j) => out.push(C.gray((j ? '     ' : '  ⎿  ') + l)));
  return out;
}

function codeModeHint(S) {
  if (S.codeMode === 'on' && S.userCodeMode === 'off') return 'a 0 in your Claude Code settings keeps it off';
  if (S.session !== 'new') return 'a code mode conversation resumes only with code mode on';
  if (S.codeMode === 'auto') return 'experimental \u00b7 auto keeps your Claude Code setting';
  return S.codeMode === 'on' ? 'experimental \u00b7 runs many tool calls from one script' : 'ordinary tools';
}

// Wraps free text to a width. Keeps line breaks and cuts words that are too long.
function wrapText(text, width) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const part of para.match(/\s+|\S+/g) || ['']) {
      let word = part;
      if (vlen(line) + vlen(word) > width) {
        if (line.trim()) { out.push(line.trimEnd()); line = ''; }
        if (!word.trim()) continue;
        while (vlen(word) > width) { out.push([...word].slice(0, width).join('')); word = [...word].slice(width).join(''); }
      }
      line += word;
    }
    out.push(line);
  }
  return out;
}

function bodyAsk(S) {
  const row = (key, text) => '  ' + pad(C.text(key), 22) + C.gray(text);
  return [
    ' ' + bold('What do you want to do?') + C.gray('   in ' + (S.ctx ? S.ctx.name : '')),
    ...(S.auto
      ? [C.gray(' Automatic: write it in your own words. Sonnet 5.5 picks the model and'), C.gray(' setup, and writes the prompt. You see all of it before it starts.')]
      : [C.gray(' Write it in your own words. Sonnet 5.5 writes the prompt and tunes the'), C.gray(' profile for it. Your model stays: ') + model(S.model).name + C.gray(' \u00b7 effort ' + effortOf(S) + '.')]),
    '',
    row('enter', 'send it to Sonnet'),
    row('enter, nothing typed', 'back to your own setup'),
    row('ctrl+j', 'new line'),
  ];
}

const SPIN = ['\u2502', '/', '\u2500', '\\'];
function bodyBusy(S, height) {
  const secs = Math.floor((Date.now() - S.job.started) / 1000);
  const spin = SPIN[Math.floor((Date.now() - S.job.started) / 250) % SPIN.length];
  const text = S.job.input.change || S.request;
  const out = [' ' + C.claude(spin) + ' ' + bold(S.job.input.change ? 'Sonnet is changing the setup' : S.auto ? 'Sonnet is choosing the setup' : 'Sonnet is tuning the prompt and profile') + C.gray('   ' + secs + ' s \u00b7 usually 10 to 20 \u00b7 esc cancels'), ''];
  for (const l of wrapText(text, S.width - 7).slice(0, Math.max(1, height - 3))) out.push(C.faint('  \u2502 ') + C.gray(l));
  return out;
}

function bodyQuiz(S) {
  const { questions, answers } = S.quiz;
  const q = questions[answers.length];
  const W = S.width - 1;
  const count = questions.length > 1 ? ' (' + (answers.length + 1) + ' of ' + questions.length + ')' : '';
  const out = [' ' + bold('One thing to know first' + count) + C.gray('   enter or 1-' + (q.options.length + 1) + ' to choose \u00b7 or type your own answer'), ''];
  wrap(q.question, W - 4).forEach((l) => out.push('  ' + l));
  out.push('');
  [...q.options, DECIDE].forEach((o, i) => {
    const on = i === S.sel.quiz && !S.input;
    out.push(pointer(on) + C.gray((i + 1) + '. ') + (on ? C.suggestion(o) : o === DECIDE ? C.gray(o) : o));
  });
  return out;
}

function bodyReview(S, height) {
  const W = S.width - 1;
  const m = model(S.model);
  const blocks = enabledBlocks(S);
  const line = (label, text) => '  ' + C.gray(pad(label, 10)) + text;
  const under = (text) => wrap(text, W - 14).map((l) => ' '.repeat(12) + C.gray(l));
  const out = [' ' + bold('Ready to start') + C.gray('   enter start \u00b7 type what to change \u00b7 esc back'), ''];
  // With your own model, a style or mode that Sonnet changed says what yours is.
  const yours = (now, own) => (S.plan.auto || now === own ? '' : C.gray(' \u00b7 for this task, yours is ') + own);
  const label = (style) => P.STYLES[P.styleFor(S.model, style)].label;
  out.push(line('Model', dot(m) + ' ' + m.name + C.gray(' \u00b7 effort ') + effortOf(S)));
  out.push(line('Style', label(S.style) + (yours(label(S.style), label(S.plan.before.style)) || C.gray(' \u00b7 ' + P.STYLES[styleOf(S)].hint))));
  out.push(line('Mode', S.mode + yours(S.mode, S.plan.before.mode) + C.gray(' \u00b7 code mode ') + codeModeText(S)));
  const standard = (b) => P.defaultOn(b, S.model, S.mode, styleOf(S));
  const off = P.modulesFor(S.model).filter((b) => standard(b) && !blocks.includes(b));
  out.push(line('Profile', blocks.length + ' blocks' + C.gray(' \u00b7 ~' + tok(P.estimateTokens(composed(S))) + ' tokens')));
  if (styleOf(S) === 'research') {
    const src = typeof S.plan.sources === 'string' ? S.plan.sources : P.DEFAULT_SOURCES;
    const web = blocks.some((b) => /-search$/.test(b.id));
    const said = (src || 'nothing in the project') + (web ? ' \u00b7 and current sources on the web' : '');
    const lines = wrap(said, W - 14);
    lines.slice(0, 2).forEach((l, i) => out.push(i ? ' '.repeat(12) + (i === 1 && lines.length > 2 ? l.slice(0, W - 16) + ' \u2026' : l) : line('Explores', l)));
  }
  const tail = [''];
  const labels = ['Start Claude Code', 'Change the setup yourself', S.plan.ownWords ? 'Use Sonnet\'s prompt' : 'Use my own words as the prompt'];
  labels.forEach((l, i) => {
    const on = i === S.sel.review && !S.input;
    tail.push(i === 0 ? (on ? C.claude('\u276f ') + bold(C.claude(l)) : '  ' + l) : pointer(on) + (on ? C.suggestion(l) : C.gray(l)));
  });
  // Share what is left: the prompt matters most, then the block names, then the reason.
  const names = under(blocks.map((b) => b.title + (standard(b) ? '' : ' (added)')).concat(off.map((b) => b.title + ' (off)')).join(' \u00b7 '));
  const why = S.plan.reason ? wrap(S.plan.reason, W - 14).map((l, i) => (i ? ' '.repeat(12) : '  ' + C.gray(pad('Why', 10))) + C.gray(l)) : [];
  const prompt = wrapText(promptOf(S), W - 6);
  let room = height - out.length - tail.length - 2; // 2: blank line and the "Prompt" label
  const promptRoom = Math.min(prompt.length, Math.max(3, room - Math.min(names.length, 2) - Math.min(why.length, 1)));
  room -= promptRoom;
  const namesShown = names.slice(0, Math.max(0, Math.min(names.length, room - Math.min(why.length, 1))));
  room -= namesShown.length;
  out.push(...namesShown, ...why.slice(0, Math.max(0, room)));
  out.push('', ' ' + bold(S.plan.ownWords ? 'Prompt, your own words' : 'Prompt'));
  const cutOff = prompt.length > promptRoom;
  prompt.slice(0, cutOff ? promptRoom - 1 : promptRoom).forEach((l) => out.push(C.claude('  \u2502 ') + l));
  if (cutOff) out.push(C.faint('  \u2502 \u2026 ' + (prompt.length - promptRoom + 1) + ' more lines'));
  return [...out, ...tail];
}

function bodyLaunch(S) {
  const W = S.width - 1;
  const m = model(S.model);
  const ctx = S.ctx || {};
  const eff = effortOf(S);
  const prompt = composed(S);
  const blocks = enabledBlocks(S).length;
  const focus = launchRows(S)[S.sel.launch];
  const val = (row, text) => (focus === row ? C.suggestion('‹ ' + text + ' ›') : text);
  const effLabel = eff === 'auto' ? 'auto (' + (S.userEffort[S.model] || 'medium') + ')' : eff;
  const rows = {
    prompt: S.plan ? [(focus === 'prompt' ? C.suggestion : (s) => s)(promptOf(S).replace(/\s+/g, ' ')), C.gray('enter to review')]
      : [(focus === 'prompt' ? C.suggestion : C.gray)('none'), C.gray('optional \u00b7 enter to write it, Sonnet tunes the profile for it')],
    project: [bold(ctx.name || ''), C.gray(shortPath(S.project) + (ctx.branch ? '  (' + ctx.branch + ')' : '') + (ctx.sessions ? '  · ' + ctx.sessions + ' conversation' + (ctx.sessions === 1 ? '' : 's') : ''))],
    model: [dot(m) + ' ' + (focus === 'model' ? C.suggestion(m.name) : m.name), C.gray(m.id + '  · 1-4 to switch')],
    effort: [val('effort', effLabel), C.gray('guide suggests ' + P.suggestedEffort(S.model, S.mode, styleOf(S)) + (eff === 'auto' ? ' · auto keeps your Claude Code setting' : ''))],
    mode: [val('mode', S.mode), C.gray(P.MODES[S.mode].hint)],
    style: [val('style', P.STYLES[styleOf(S)].label), C.gray(P.STYLES[styleOf(S)].hint)],
    codemode: [val('codemode', codeModeText(S)), C.gray(codeModeHint(S))],
    session: [val('session', SESSION_LABEL[S.session]), C.gray(S.session === 'new' ? 'starts with the profile below' : 'keeps the prompt it started with')],
    profile: [(focus === 'profile' ? C.suggestion : (s) => s)(blocks + ' blocks · ~' + tok(P.estimateTokens(prompt)) + ' tokens'), C.gray('enter to view and edit')],
  };
  const out = [' ' + bold('Ready to launch') + C.gray('   ↑↓ move · ←→ change · enter select'), ''];
  for (const row of launchRows(S).filter((r) => r !== 'launch' && r !== 'auto')) {
    const on = focus === row;
    const label = row === 'codemode' ? 'Code mode' : row[0].toUpperCase() + row.slice(1);
    out.push(pointer(on) + (on ? C.suggestion(pad(label, 10)) : C.gray(pad(label, 10))) + fit(rows[row][0], 28) + '  ' + trunc(rows[row][1], Math.max(10, W - 44)));
  }
  const memTok = ctx.memoryTokens || 0;
  const files = (ctx.memory || []).length;
  out.push('  ' + C.gray(pad('Context', 10)) + C.gray((files ? files + ' CLAUDE.md file' + (files === 1 ? '' : 's') + ' ~' + tok(memTok) : 'no CLAUDE.md files') +
    ' · profile ~' + tok(P.estimateTokens(prompt)) + ' · status line ' + (S.cfg.statusLine ? 'on' : 'off')));
  const st = ctx.stats || { files: 0 };
  if (ctx.graph || (st.large && S.env.graphify)) {
    out.push('  ' + C.gray(pad('Codebase', 10)) + C.gray(st.files.toLocaleString('en-US') + (st.truncated ? '+' : '') + ' source files \u00b7 ') +
      (ctx.graph ? C.gray('code graph from ' + rel(ctx.graph.builtAt) + (S.env.graphify ? ', /graph refreshes it' : ''))
        : C.claude('/graph') + C.gray(' maps it so Claude searches less')));
  }
  const warns = P.compatWarnings({ claudeVersion: S.env.claudeVersion, modelKey: S.model, codeMode: S.codeMode === 'auto' ? (S.userCodeMode === 'on' ? 'on' : 'off') : S.codeMode });
  for (const w of warns) out.push('  ' + C.warn('! ' + w));
  out.push('');
  const on = focus === 'launch';
  out.push(on ? C.claude('❯ ') + bold(C.claude('Launch Claude Code')) + C.gray('  enter') : '  ' + C.gray('Launch Claude Code'));
  if (!S.plan) out.push(pointer(focus === 'auto') + (focus === 'auto' ? C.suggestion : C.gray)('Automatic') + C.faint('  say what you want, Sonnet picks the model and setup'));
  return out;
}

function bodyProfile(S, height) {
  const W = S.width - 1;
  const m = model(S.model);
  const items = profileItems(S);
  const ov = overridesOf(S);
  const out = [' ' + bold(m.name + ' profile') + C.gray('   ' + S.mode + (styleOf(S) === 'normal' ? '' : ' · ' + styleOf(S)) + ' · ~' + tok(P.estimateTokens(composed(S))) + ' tokens · space toggles' + (S.plan ? ' for this session' : '') + ' · esc back'), ''];
  const hl = items[S.sel.profile] || items[0];
  const detail = [C.faint(' ' + '─'.repeat(Math.max(10, W - 2)))];
  wrap(hl.why, W - 6).slice(0, 3).forEach((l) => detail.push(C.gray('  ' + l)));
  const textLines = wrap(hl.text, W - 8);
  textLines.slice(0, 5).forEach((l) => detail.push(C.faint('  │ ') + l));
  if (textLines.length > 5) detail.push(C.faint('  │ …'));
  const listH = Math.max(4, height - out.length - detail.length);
  const win = windowed(items.length, S.sel.profile, listH);
  if (win.above) out.push(C.faint('    ↑ ' + win.above + ' more'));
  for (let i = win.start; i < win.end; i++) {
    const mod = items[i];
    const onSel = i === S.sel.profile;
    const enabled = P.isEnabled(mod, S.model, S.mode, ov, styleOf(S));
    const changed = Object.prototype.hasOwnProperty.call(ov, mod.id) && ov[mod.id] !== P.defaultOn(mod, S.model, S.mode, styleOf(S));
    const box2 = enabled ? C.ok('[✓]') : C.gray('[ ]');
    const title = onSel ? C.suggestion(mod.title) : enabled ? mod.title : C.gray(mod.title);
    const tag = C.faint(mod.models.length === 1 ? m.name : 'general') + C.faint(' · ' + mod.origin) + (changed ? C.claude(' · changed') : '');
    out.push(pointer(onSel) + box2 + ' ' + fit(title, Math.min(44, W - 40)) + '  ' + tag);
  }
  if (win.below) out.push(C.faint('    ↓ ' + win.below + ' more'));
  return [...out, ...detail];
}

function bodyNew(S) {
  const root = S.cfg.newProjectRoot || path.join(HOME, 'projects');
  const text = S.input.trim();
  const full = text ? (path.isAbsolute(text) ? text : path.join(root, text)) : '';
  return [
    ' ' + bold('New project') + C.gray('   enter to create · tab toggles git · esc back'),
    C.gray(' Type a name. The folder is created in ' + shortPath(root) + '. A full path works too.'),
    '',
    '  ' + C.gray(pad('Folder', 10)) + (full ? full : C.faint('…')),
    '  ' + C.gray(pad('git init', 10)) + (S.newGit ? C.ok('yes') : C.gray('no')),
  ];
}

function bodyOpen(S) {
  const W = S.width - 1;
  const full = resolveInputPath(S, S.input);
  const out = [
    ' ' + bold('Open a folder') + C.gray('   enter to open · tab completes · esc back'),
    C.gray(' Type or paste a path. Relative paths start from ' + shortPath(S.cwd) + '.'),
    '',
  ];
  if (!full) out.push('  ' + C.faint('…'));
  else if (isDir(full)) out.push('  ' + C.ok('✓ ') + full);
  else out.push('  ' + C.gray('… ') + C.gray(full));
  const comp = completions(S).slice(0, 6);
  for (const c of comp) out.push('    ' + C.gray(trunc(shortPath(c), W - 6)));
  return out;
}

const PLACEHOLDER = {
  project: 'Search projects, or type / for commands',
  model: 'Press 1-5 or enter, or type / for commands',
  launch: 'Press enter to launch, or type / for commands',
  profile: 'Space toggles a block, or type / for commands',
  ask: 'For example: fix the login button, it does nothing when i click it',
  busy: 'One moment\u2026',
  quiz: 'Or type your own answer',
  review: 'Type what to change, for example: shorter, exact style, also add dark mode',
  new: 'Project name',
  open: 'Path to a folder',
};

function renderFrame(S) {
  const W = Math.max(40, S.width - 1);
  // Lines under the input box: command menu, or footer (+ shortcuts).
  const under = [];
  const matches = slashMatches(S);
  if (isCommand(S)) {
    if (S.sel.slash >= matches.length) S.sel.slash = 0;
    if (!matches.length) under.push('  ' + C.gray('No matching command'));
    const first = Math.max(0, Math.min(S.sel.slash - 7, matches.length - 8)); // keep the selection visible
    matches.slice(first, first + 8).forEach((c, i) => {
      const on = first + i === S.sel.slash;
      const nameS = pad('/' + c.name, 13);
      const line = '  ' + (on ? C.suggestion(nameS) : C.text(nameS)) + '  ' + (on ? C.suggestion(c.desc) : C.gray(c.desc)) + (c.args ? C.faint('  ' + c.args) : '');
      under.push(trunc(line, W));
    });
  } else {
    const m = model(S.model);
    const left = C.err('⏵⏵ bypass permissions on') + C.gray(' · ' + S.mode + ' (shift+tab)');
    const right = (S.project && !['ask', 'quiz', 'busy'].includes(S.screen) ? dot(m) + ' ' + C.gray(m.name + ' · ') : '') + C.gray(TEXT_SCREENS.has(S.screen) ? '/ for commands' : '? for shortcuts');
    under.push('  ' + left + ' '.repeat(Math.max(2, W - 4 - vlen(left) - vlen(right))) + right);
    if (S.shortcuts) {
      const cols = [
        ['/ for commands', '1-9 quick pick', 'shift+tab mode'],
        ['↑↓ move', 'enter select', 'ctrl+c exit'],
        ['←→ change value', 'esc back', 'ctrl+u clear, ctrl+w word'],
      ];
      for (let r = 0; r < 3; r++) under.push('  ' + cols.map((c) => C.gray(pad(c[r], 24))).join(''));
    }
  }
  const msg = S.message ? ['  ' + C.gray('⎿  ') + (S.message.kind === 'err' ? C.err(S.message.text) : S.message.kind === 'ok' ? C.ok(S.message.text) : C.text(S.message.text))] : [];
  if (S.task) msg.unshift('  ' + C.claude('\u25cf ') + C.gray(S.task));
  const showCursor = inverse(' ');
  let inputLines = [C.text('> ') + (S.input ? S.input + showCursor : showCursor + C.faint(PLACEHOLDER[S.screen] || ''))];
  if (S.input && TASK_SCREENS.has(S.screen)) { // free text: wrap it and show the last lines
    const lines = wrapText(S.input, W - 8);
    const most = Math.max(2, Math.min(8, Math.floor((S.rows || 30) / 4)));
    inputLines = lines.slice(-most).map((l, i) => (i === 0 ? C.text(lines.length > most ? '\u2191 ' : '> ') : '  ') + l);
    inputLines[inputLines.length - 1] += showCursor;
  }
  const inputBox = box(inputLines, W);
  const fixed = 1 + msg.length + inputBox.length + under.length;
  const height = Math.max(6, (S.rows || 30) - 1 - fixed);
  const bodies = { project: bodyProject, model: bodyModel, launch: bodyLaunch, ask: bodyAsk, busy: bodyBusy, quiz: bodyQuiz, review: bodyReview, profile: bodyProfile, new: bodyNew, open: bodyOpen };
  let body = bodies[S.screen](S, height);
  if (body.length > height) body = body.slice(0, height);
  return [...body, '', ...msg, ...inputBox, ...under].map((l) => trunc(l, W));
}

// ---------------------------------------------------------------- arguments
const HELP = [
  'Better Claude console: start Claude Code with a prompt profile tuned to the model.',
  '',
  'Usage: bcc [folder] [options]',
  '       bcc audit [folder]                           Anthropic\'s prompt audit of your instructions',
  '',
  '  folder               project folder (default: pick in the UI; "." = this folder)',
  '  -m, --model <name>   fable | opus | sonnet | haiku (or a full model ID)',
  '  -e, --effort <lvl>   auto | low | medium | high | xhigh | max',
  '      --mode <mode>    interactive | autonomous',
  '      --style <style>  normal | exact | team (Fable plans, Opus codes) | research',
  '      --code <mode>    Code Mode, experimental: auto | on | off',
  '  -t, --task "<text>"  what you want to do; Sonnet writes the prompt and tunes the profile',
  '  -a, --auto           automatic: Sonnet also picks the model, effort and code mode',
  '  -c, --continue       continue the last conversation in the folder',
  '  -r, --resume         pick a conversation to resume',
  '  -y, --yes            launch right away, no UI (a --task is then sent as you wrote it)',
  '      --dry-run        print the Claude Code command and exit',
  '  -v, --version        show the version',
  '  -h, --help           show this help',
  '',
  'Projects, profiles and settings are shared with the Better Claude window app.',
].join('\n');

function parseArgs(argv) {
  const a = { path: null, model: null, effort: null, mode: null, session: null, yes: false, dryRun: false, style: null, codeMode: null, task: null, auto: false, version: false, help: false, command: null, errors: [] };
  // "audit" is a command; use ./audit for a folder with that name.
  if (argv[0] === 'audit') { a.command = argv[0]; argv = argv.slice(1); }
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const next = () => { const v = argv[++i]; if (v === undefined) a.errors.push(x + ' needs a value'); return v; };
    switch (x) {
      case '-h': case '--help': a.help = true; break;
      case '-v': case '--version': a.version = true; break;
      case '-m': case '--model': { const v = next(); a.model = resolveModel(v); if (v && !a.model) a.errors.push('Unknown model: ' + v); break; }
      case '-e': case '--effort': { const v = next(); if (v && !EFFORT_VALUES.includes(v)) a.errors.push('Effort must be one of: ' + EFFORT_VALUES.join(', ')); else a.effort = v; break; }
      case '--mode': { const v = next(); if (v && !MODE_VALUES.includes(v)) a.errors.push('Mode must be interactive or autonomous'); else a.mode = v; break; }
      case '--style': { const v = next(); if (v && !STYLE_VALUES.includes(v)) a.errors.push('Style must be one of: ' + STYLE_VALUES.join(', ')); else a.style = v; break; }
      case '--code': { const v = next(); if (v && !CODE_VALUES.includes(v)) a.errors.push('Code mode must be auto, on or off'); else a.codeMode = v; break; }
      case '-t': case '--task': a.task = next(); break;
      case '-a': case '--auto': a.auto = true; break;
      case '-c': case '--continue': a.session = 'continue'; break;
      case '-r': case '--resume': a.session = 'resume'; break;
      case '-y': case '--yes': a.yes = true; break;
      case '--dry-run': a.dryRun = true; break;
      default:
        if (x.startsWith('-')) a.errors.push('Unknown option: ' + x);
        else if (a.path) a.errors.push('Only one folder can be given');
        else a.path = x;
    }
  }
  if (a.auto && (a.yes || a.dryRun)) a.errors.push('--auto shows its choices first, so it does not work with --yes or --dry-run');
  if (a.auto && a.model) a.errors.push('--auto picks the model; leave out --model, or leave out --auto');
  return a;
}

// ---------------------------------------------------------------- runtime
function dataDir() {
  return path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Better Claude');
}

function commandLine(spec) {
  const q = (a) => (/[\s"]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a);
  return ['claude', ...spec.args].map(q).join(' ');
}

const APP_DIR = path.resolve(__dirname, '..');
const APP_EXE = path.join(APP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');

function openApp(project) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // even an empty value would start Electron as plain Node
  const child = spawn(APP_EXE, [APP_DIR, ...(project ? [project] : [])], { detached: true, stdio: 'ignore', env });
  child.unref();
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return; }
  if (args.version) { console.log(require('../package.json').version); return; }
  if (args.errors.length) { console.error(args.errors.join('\n') + '\n\nRun "bcc --help" for options.'); process.exitCode = 2; return; }

  const core = require('./core');
  const { run, spawnClaude } = require('./launcher');
  core.init(dataDir());
  const st = core.getState();
  const config = st.config;

  // Runs Anthropic's prompt audit in this terminal. Resolves when that session ends.
  const runAudit = (project) => {
    process.on('SIGINT', () => {}); // Ctrl+C belongs to Claude Code
    console.log('\n ' + C.claude('\u25c6 ') + bold('Anthropic\'s prompt audit') + C.gray('  Claude reports first and asks before it changes anything. Type /exit when you are done.') + '\n');
    return new Promise((done) => {
      const child = spawnClaude(st.env.claude, audit.ARGS, { cwd: project || HOME });
      child.on('error', (e) => { console.error(e.message); done(); });
      child.on('exit', done);
    });
  };

  if (args.command === 'audit') {
    const project = path.resolve(args.path || '.');
    const problem = !isDir(project) ? 'Not a folder: ' + project : audit.problem(st.env);
    if (problem) { console.error(problem); process.exitCode = 1; return; }
    runAudit(project);
    return;
  }

  const build = (opts) => {
    const { spec } = core.buildLaunch(opts);
    spec.shellAfterExit = false; // you are already in your own shell
    return spec;
  };

  // Non-interactive paths: --dry-run and --yes.
  if (args.dryRun || args.yes) {
    const project = path.resolve(args.path || '.');
    if (!isDir(project)) { console.error('Not a folder: ' + project); process.exitCode = 1; return; }
    const known = st.projects.find((x) => norm(x.path) === norm(project));
    const modelKey = args.model || (known && known.model) || config.model || 'opus';
    const opts = {
      project, model: modelKey, effort: args.effort || (config.effort || {})[modelKey] || 'auto', mode: args.mode || config.mode,
      style: args.style || config.style, codeMode: args.codeMode || config.codeMode, session: args.session || 'new', prompt: args.task || '',
    };
    if (!st.env.claude && !args.dryRun) { console.error('Claude Code was not found on PATH.'); process.exitCode = 1; return; }
    const spec = build(opts);
    if (args.dryRun) {
      console.log(commandLine(spec));
      console.log('# profile: ' + spec.promptFile + ' (~' + spec.promptTokens + ' tokens)');
      return;
    }
    core.rememberProject(project, modelKey);
    run(spec);
    return;
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('The Better Claude console needs an interactive terminal. Use --yes or --dry-run in scripts.');
    process.exitCode = 1;
    return;
  }

  const out = process.stdout;
  const stdin = process.stdin;
  let prevLines = 0;
  let closed = false;

  const paint = (lines) => {
    let s = '';
    if (prevLines > 0) s += '\r' + (prevLines > 1 ? E + (prevLines - 1) + 'A' : '') + E + 'J';
    s += lines.join('\n');
    prevLines = lines.length;
    out.write(s);
  };

  const teardown = () => {
    if (closed) return;
    closed = true;
    paint([]);
    out.write('\r' + E + '?2004l' + E + '?25h');
    stdin.setRawMode(false);
    stdin.removeAllListeners('keypress');
    stdin.removeAllListeners('data');
    stdin.pause();
  };

  const S = createState({
    config, env: st.env, userEffort: st.userEffort, projects: st.projects, cwd: process.cwd(),
    version: st.version, hasApp: fs.existsSync(APP_EXE), userCodeMode: st.userCodeMode,
    actions: {
      save: (patch) => core.saveConfig(patch),
      projectContext: (p) => core.projectContext(p),
      createProject: (opts) => core.createProject(opts),
      openApp,
      exit: (code) => { teardown(); process.exit(code); },
      launch: (opts) => {
        let spec;
        try { spec = build(opts); } catch (e) { say(S, e.message, 'err'); return; }
        // Automatic picks a model for one task; that is not the project's usual model.
        core.rememberProject(opts.project, opts.auto ? undefined : opts.model);
        teardown();
        run(spec);
      },
      assist: (input) => core.assist(input),
      redraw: () => redraw(),
      buildGraph: (dir, onLine) => core.buildGraph(dir, onLine),
      // Hands the terminal to Claude Code, then comes back to this UI.
      audit: async (project) => {
        teardown();
        await runAudit(project);
        const again = spawn(process.execPath, [__filename, ...(project ? [project] : [])], { stdio: 'inherit' });
        again.on('exit', (code) => process.exit(code || 0));
      },
    },
  });
  S.width = out.columns || 100;
  S.rows = out.rows || 30;
  if (args.mode) S.mode = args.mode;
  if (args.codeMode) S.codeMode = args.codeMode;
  const opened = (args.path || args.task || args.auto) && selectProject(S, path.resolve(args.path || '.'));
  if (args.model) setModel(S, args.model);
  if (args.style) setStyle(S, args.style);
  S.fixed = ['mode', 'style'].filter((k) => args[k]);
  if (args.effort) S.effort = { ...S.effort, [S.model]: args.effort };
  if (args.session) S.session = args.session;
  if (opened) {
    if (args.model || args.style || args.task) { S.screen = 'launch'; focusLaunch(S); } // the model question is settled
    if (args.task || args.auto) openAsk(S, args.auto);
    if (args.task) { S.request = args.task.trim(); startAssist(S, {}); }
  }

  // One repaint per batch of keys, so pasting a long text stays fast.
  let queued = false;
  const redraw = () => {
    if (queued || closed) return;
    queued = true;
    setImmediate(() => { queued = false; if (!closed) paint(renderFrame(S)); });
  };
  const clock = setInterval(() => { if (S.screen === 'busy') redraw(); }, 250);
  clock.unref();
  out.write(E + '?25l' + E + '?2004h' + renderHeader(S).join('\n') + '\n');
  redraw();

  readline.emitKeypressEvents(stdin, { escapeCodeTimeout: 50 });
  stdin.setRawMode(true);
  stdin.resume();
  stdin.on('keypress', (str, key) => {
    try { handleKey(S, str, key || {}); } catch (e) { say(S, e.message, 'err'); }
    redraw();
  });
  out.on('resize', () => {
    S.width = out.columns || S.width;
    S.rows = out.rows || S.rows;
    if (closed) return;
    out.write(E + '2J' + E + 'H' + renderHeader(S).join('\n') + '\n');
    prevLines = 0;
    redraw();
  });
  process.on('exit', () => { if (!closed) out.write('\r' + E + '?2004l' + E + '?25h'); });
}

module.exports = {
  createState, handleKey, renderFrame, renderHeader, parseArgs, resolveModel, projectItems, slashMatches,
  strip, vlen, trunc, wrapText, launchRows, promptOf, LAUNCH_ROWS, COMMANDS,
};

if (require.main === module) main();
