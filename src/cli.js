#!/usr/bin/env node
'use strict';
// Better Claude (bcc): a Claude Code-style terminal UI. Pick a project and a model,
// then Claude Code starts right here in this terminal with the model's prompt profile.
//
//   bcc                     pick everything in the UI
//   bcc .                   this folder, then pick the model
//   bcc . -m fable -y       launch straight away
//   bcc . -t "fix login"    Opus asks what it needs, writes the prompt and tunes the profile; you approve it
//   bcc . -a                automatic: say what you want, Opus picks the model too
//   bcc . -c -t "..."       writes a follow-up for the last conversation
//   bcc . --agents "review fable xhigh, subagents low"   the subagents, for this session
//   bcc check .             runs the checks of this project
//   bcc audit               Anthropic's prompt audit for this folder
//   bcc --help              all options
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const P = require('./profiles');
const audit = require('./audit');
const updater = require('./update');
const B = require('./brief');
const { kb } = require('./map');
const { rank } = require('./projects');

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

// The selected row: a quiet background over the full width.
const ROW_BG = E + '48;2;44;42;54m';
const lit = (s, width) => ROW_BG + pad(s, width).split(E + '0m').join(E + '0m' + ROW_BG) + E + '49m';

// Colors a text from Claude's orange to the violet of the selection.
function gradient(s, from = [215, 119, 87], to = [177, 185, 249]) {
  const chars = [...s];
  return chars.map((ch, i) => (ch === ' ' ? ch : fg(...from.map((v, k) => Math.round(v + (to[k] - v) * (i / Math.max(1, chars.length - 1)))))(ch))).join('');
}

// Effort as a short line: how much of the scale is used.
function meter(level, color) {
  const n = P.EFFORTS.indexOf(level) + 1;
  return color('\u2501'.repeat(n)) + fg(70, 70, 78)('\u2501'.repeat(P.EFFORTS.length - n));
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
// "prompt": the first message, optional. "auto": let the assistant pick everything instead.
const LAUNCH_ROWS = ['project', 'map', 'checks', 'session', 'model', 'effort', 'agents', 'mode', 'style', 'codemode', 'profile', 'prompt', 'launch', 'auto'];
const GROUP_STARTS = new Set(['model', 'prompt']); // a blank line above, when there is room
const REVIEW_ROWS = ['start', 'time', 'review', 'adjust', 'words'];
const DECIDE = 'Decide for me';

const COMMANDS = [
  { name: 'auto', desc: 'Automatic: say what you want, Opus picks the model and setup' },
  { name: 'prompt', desc: 'Opus asks, writes the prompt and tunes the profile, your model stays' },
  { name: 'followup', desc: 'Opus writes the next message for the last conversation here' },
  { name: 'time', args: 'none | 30m | 2h', desc: 'Set the deadline of the prepared prompt' },
  { name: 'map', args: 'new | auto | off', desc: 'What is where in this project; every new session gets it' },
  { name: 'check', args: 'new | auto | off', desc: 'Tests and builds that run by themselves when Claude changed files' },
  { name: 'model', args: 'fable | opus | sonnet | haiku', desc: 'Choose the model' },
  { name: 'effort', args: 'auto | low | medium | high | xhigh | max', desc: 'Set the effort level' },
  { name: 'agents', args: 'review fable xhigh, subagents low | standard', desc: 'Model and effort of the reviewer and the other subagents' },
  { name: 'mode', args: 'interactive | autonomous', desc: 'Switch the prompt mode' },
  { name: 'style', args: 'normal | exact | team | research', desc: 'Normal, exact task, Fable plans and Opus codes, or research' },
  { name: 'code', args: 'auto | on | off', desc: 'Code Mode (experimental) for this session' },
  { name: 'session', args: 'new | continue | resume', desc: 'Start fresh or resume a conversation' },
  { name: 'profile', desc: 'View and edit the prompt profile' },
  { name: 'project', desc: 'Choose another project' },
  { name: 'new', args: 'name', desc: 'Create a new project' },
  { name: 'open', args: 'path', desc: 'Open a folder by path' },
  { name: 'permissions', args: 'auto | bypass | secrets on/off | work on/off', desc: 'What Claude may do without asking' },
  { name: 'statusline', desc: 'Turn the context status line on or off' },
  { name: 'graph', desc: 'Code graph of a large project (graphify, local)' },
  { name: 'audit', desc: 'Run Anthropic\'s prompt audit on your instructions' },
  { name: 'update', args: 'auto | off', desc: 'Update Better Claude; it also looks by itself at every start' },
  { name: 'launch', desc: 'Start Claude Code now' },
  { name: 'help', desc: 'Show keys and commands' },
  { name: 'exit', desc: 'Quit' },
];

function createState({ config, env = {}, userEffort = {}, projects = [], cwd = process.cwd(), actions = {}, version = '', userCodeMode = 'unset' }) {
  return {
    version,
    cfg: config,
    env,
    userEffort,
    projects,
    cwd,
    actions,
    screen: 'project',
    back: [],
    input: '',
    sel: { project: 0, model: 0, launch: 0, checks: 0, agents: 0, profile: 0, quiz: 0, review: 0, slash: 0 },
    mapJob: null, // Claude is reading the project: { dir, started, read, files, cancel }
    checkJob: null, // the checks are looked for or run: { kind: 'find' | 'run', dir, started, read, note, cancel }
    waiting: false, // the session starts when the map is ready
    skipMap: false, // the map failed: start without it
    update: null, // a newer Better Claude: see checkUpdate()
    task: null,  // text of a background job, shown above the input
    project: null,
    ctx: null,
    model: config.model || 'opus',
    mode: config.mode || 'interactive',
    style: config.style || 'normal',
    codeMode: config.codeMode || 'auto',
    userCodeMode, // what Claude Code does when Better Claude says nothing: 'on' | 'off' | 'unset'
    request: '',  // what the user asked for, in their own words
    job: null,    // running assistant call: { input, from, started, cancel }
    quiz: null,   // { questions, answers, plan, round, earlier }
    auto: false,  // Automatic was chosen: the assistant also picks the model, effort and code mode
    fixed: [],    // 'mode' and 'style' when given on the command line: the assistant leaves them alone
    minutes: null, // the deadline when given on the command line: it wins over the assistant's
    scroll: 0,    // first shown line of the prompt on the review screen
    plan: null,   // what the assistant returned, for this session only; see applyPlan()
    pasting: false,
    session: 'new',
    effort: { ...(config.effort || {}) },
    agents: { ...(config.agents || {}) }, // subagents that differ from the standard, see P.AGENTS
    newGit: config.gitInit !== false,
    shortcuts: false,
    message: null,
    width: 100,
    rows: 32,
  };
}

const effortOf = (S) => S.effort[S.model] || 'auto';
// The level the session really runs at: auto is what Claude Code itself is set to.
const effortNow = (S) => (effortOf(S) === 'auto' ? S.userEffort[S.model] || 'medium' : effortOf(S));
const effortText = (S) => (effortOf(S) === 'auto' ? 'auto (' + effortNow(S) + ')' : effortOf(S));
const ownOverrides = (S, key = S.model) => (S.cfg.overrides || {})[key] || {};
const overridesOf = (S) => (S.plan ? S.plan.overrides : ownOverrides(S));
const styleOf = (S) => P.styleFor(S.model, S.style);
const styleShown = (S, style = S.style) => P.styleText(P.styleFor(S.model, style), S.agents);
const enabledBlocks = (S) => P.modulesFor(S.model).filter((x) => P.isEnabled(x, S.model, S.mode, overridesOf(S), styleOf(S)));
const codeModeText = (S) => (S.codeMode === 'auto' ? 'auto (' + (S.userCodeMode === 'on' ? 'on' : 'off') + ')' : S.codeMode);
const ownPrompt = (S) => (S.plan.ownWords ? S.request : S.plan.prompt);
// The whole first message: the prompt, what "done" means, the review and the deadline.
const promptOf = (S) => (S.plan ? B.message({ ...S.plan, prompt: ownPrompt(S) }, { mode: S.mode, style: styleOf(S) }) : '');
const launchRows = (S) => LAUNCH_ROWS.filter((r) => r !== 'auto' || !S.plan);
const focusLaunch = (S, row = 'launch') => { S.sel.launch = launchRows(S).indexOf(row); };
function composed(S) {
  return P.composePrompt({
    modelKey: S.model, mode: S.mode, style: S.style, overrides: overridesOf(S),
    custom: (S.cfg.custom || {})[S.model] || '', globalCustom: S.cfg.globalCustom || '',
    sources: S.plan ? S.plan.sources : undefined, agents: S.agents,
  });
}
function save(S, patch) {
  Object.assign(S.cfg, patch);
  if (S.actions.save) S.actions.save(patch);
}
// Settings chosen by hand are remembered, except the ones the assistant set for this session (plan.before).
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
function goBack(S, keepInput = false) {
  const prev = S.back.pop();
  if (!prev) return;
  if (keepInput) { S.screen = prev; return; }
  if (S.screen === 'ask') endFollowup(S);
  S.screen = prev;
  S.input = '';
  if (prev === 'ask' || prev === 'project' || prev === 'model') dropPlan(S);
  if (prev === 'ask') S.input = S.request; // keep what was written
  if (prev === 'review') S.sel.review = 0; // enter starts
}

function setModel(S, key) {
  if (S.plan && key !== S.model) S.plan.overrides = S.plan.auto ? {} : ownOverrides(S, key); // the assistant's were for the other model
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
  dropPlan(S); // a prepared prompt belongs to the project it was written for
  S.quiz = null;
  if (S.mapJob && S.mapJob.dir !== ctx.path) { S.mapJob.cancel(); S.mapJob = null; }
  if (S.checkJob && S.checkJob.dir !== ctx.path) stopChecks(S);
  S.skipMap = false;
  S.waiting = false;
  S.project = ctx.path;
  S.ctx = ctx;
  const known = S.projects.find((x) => norm(x.path) === norm(ctx.path));
  if (known && known.model) setModel(S, known.model);
  else S.sel.model = Math.max(0, P.MODELS.findIndex((m) => m.key === S.model));
  S.session = 'new';
  S.beforeFollowup = null;
  S.request = '';
  // A project with a remembered model goes straight to the launch screen.
  go(S, known && known.model ? 'launch' : 'model');
  focusLaunch(S);
  if (needsMap(S)) startMap(S); // a big project opened for the first time: Opus reads it while you choose
  else if (needsChecks(S)) findChecks(S);
  return true;
}

// Opens the "what do you want" screen. The assistant writes the prompt and tunes the profile (mode,
// style, blocks). auto: it also picks the model, effort and code mode. With "continue last" it
// writes the next message of that conversation instead (see isFollowup).
function openAsk(S, auto) {
  if (!S.project) return say(S, 'Choose a project first.', 'err');
  dropPlan(S);
  if (auto) S.session = 'new';
  S.quiz = null; // its questions were about the old request
  S.back = S.back.filter((x) => !TASK_SCREENS.has(x));
  S.auto = auto;
  if (TASK_SCREENS.has(S.screen)) S.screen = 'ask'; else go(S, 'ask');
  S.input = S.request;
  return undefined;
}

// ---------------------------------------------------------------- assistant
// A prepared message for "continue last" and for "pick from list" goes to a conversation that exists already.
// A finished plan stays what it is, whatever the session is set to later. Automatic starts a new conversation.
const isFollowup = (S) => (S.plan ? S.plan.followup : S.session !== 'new' && !S.auto);
const followedUp = (S) => (S.session === 'resume' ? 'the conversation that you pick when Claude Code starts' : 'the last conversation');

// Leaving /followup without a message puts the session back as it was.
function endFollowup(S) {
  if (S.beforeFollowup) S.session = S.beforeFollowup;
  S.beforeFollowup = null;
}

// Returns false, with the reason on screen, when the prepared message does not go with that session.
function setSession(S, value) {
  if (S.screen === 'quiz') { say(S, 'Answer the questions first, or press esc.', 'err'); return false; }
  if (S.plan && S.plan.followup && value !== S.session) { say(S, 'This message is a follow-up for ' + followedUp(S) + '. Go back with esc to write another one.', 'err'); return false; }
  if (value !== 'new' && !S.plan) S.auto = false; // the request becomes a follow-up
  S.session = value;
  S.beforeFollowup = null;
  return true;
}

// The user's own setup, which the assistant starts from when they chose the model.
function ownSetup(S) {
  const { mode, style } = S.plan ? S.plan.before : S;
  const effort = (S.plan && S.plan.before.effort ? S.plan.before.effort[S.model] : S.effort[S.model]) || 'auto';
  return { model: S.model, mode, style: P.styleFor(S.model, style), overrides: ownOverrides(S), fixed: S.fixed, effort, effortNow: S.userEffort[S.model] || 'medium' };
}

// Sends the request to the assistant. The answer is either questions or a finished setup.
function startAssist(S, input) {
  if (!S.env.claude) return say(S, 'Claude Code was not found on PATH.', 'err');
  if (needsMap(S)) startMap(S); // it reads while you answer
  const job = { input, from: S.screen, started: Date.now(), cancel: () => {} };
  S.job = job;
  S.screen = 'busy';
  S.input = '';
  const failed = (e) => {
    if (S.job !== job) return;
    S.job = null;
    returnFrom(S, job);
    say(S, e.message + '. Press enter to try again.', 'err');
    redraw(S);
  };
  try {
    const call = S.actions.assist({ project: S.project, request: S.request, ...(S.auto ? {} : { own: ownSetup(S) }), ...(isFollowup(S) ? { followup: true, ...(S.session === 'resume' ? { resume: true } : {}) } : {}), ...(S.minutes !== null && !input.change ? { minutes: S.minutes } : {}), ...input });
    job.cancel = call.cancel;
    return call.done.then(({ questions, plan }) => {
      if (S.job !== job) return; // cancelled
      S.job = null;
      if (questions.length) {
        S.quiz = { questions, answers: [], plan, round: (input.round || 0) + 1, earlier: input.answers || [] };
        S.sel.quiz = 0;
        S.screen = 'quiz';
      } else applyPlan(S, plan, !!input.change);
      redraw(S);
    }).catch(failed);
  } catch (e) { return failed(e); }
}

function cancelJob(S) {
  const job = S.job;
  S.job = null;
  job.cancel();
  returnFrom(S, job);
}

// Back to where the call started, with the text still there. After questions that is the last one, so no answer is lost.
function returnFrom(S, { from, input }) {
  S.screen = from;
  S.input = from === 'quiz' ? S.quiz.answers.pop().answer : input.change || S.request;
}

function answer(S, text) {
  const q = S.quiz;
  q.answers.push({ question: q.questions[q.answers.length].question, answer: text });
  S.sel.quiz = 0;
  S.input = '';
  if (q.answers.length < q.questions.length) return;
  // Nothing new to tell the assistant: its best guess is already there.
  if (q.answers.every((a) => a.answer === DECIDE)) applyPlan(S, q.plan);
  else startAssist(S, { answers: [...(q.earlier || []), ...q.answers], round: q.round || 1 });
}

// Shows the result for review. What the assistant set replaces the user's own settings until the plan
// is dropped; "before" holds those settings.
function applyPlan(S, plan, changed = false) {
  const followup = isFollowup(S);
  const before = S.plan ? S.plan.before
    : { mode: S.mode, style: S.style, ...(S.auto ? { model: S.model, effort: S.effort, codeMode: S.codeMode } : {}) };
  // An effort the user picked stays, unless they asked for a change.
  const own = (before.effort || S.effort)[S.model] || 'auto';
  const effort = !S.auto && !followup && plan.effort && (changed || own === 'auto') && plan.effort !== effortNow(S) ? plan.effort : null;
  if (effort && !before.effort) before.effort = S.effort;
  S.plan = { auto: S.auto, followup, prompt: plan.prompt, done: plan.done || '', review: plan.review || 'none',
    minutes: S.minutes !== null && !changed ? S.minutes : plan.minutes || 0, reason: plan.reason, overrides: followup && S.plan ? S.plan.overrides : plan.overrides, sources: plan.sources, ownWords: false, before };
  if (!followup) { S.mode = plan.mode; S.style = plan.style; } // a follow-up has no setup of its own
  if (effort) S.effort = { ...S.effort, [S.model]: effort };
  if (S.auto) {
    S.model = plan.model;
    S.sel.model = P.MODELS.findIndex((m) => m.key === plan.model);
    S.effort = { ...before.effort, [plan.model]: plan.effort };
    S.codeMode = plan.codeMode;
  }
  if (!changed) S.session = !followup ? 'new' : S.session === 'resume' ? 'resume' : 'continue';
  S.scroll = 0;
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
  const brief = { prompt: ownPrompt(S), done: S.plan.done, review: S.plan.review, minutes: S.plan.minutes };
  if (S.plan.followup) return brief;
  return { ...brief, model: S.model, effort: effortOf(S), mode: S.mode, style: styleOf(S), code_mode: S.codeMode, blocks_on: on, blocks_off: off, ...(typeof S.plan.sources === 'string' ? { sources: S.plan.sources } : {}) };
}

// ---------------------------------------------------------------- lists
// Several words that are no project's name are a request: "fix the export in photoframe".
function taskText(S) {
  const text = S.input.trim();
  if (S.screen !== 'project' || text.startsWith('/') || !/\S\s+\S/.test(text) || /[\\/]/.test(text.split(/\s/)[0])) return '';
  const q = text.toLowerCase();
  return S.projects.some((p) => p.exists && (p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q))) ? '' : text;
}

function projectItems(S) {
  const q = S.input.startsWith('/') ? '' : S.input.trim().toLowerCase();
  const inHome = norm(S.cwd) === norm(HOME);
  const task = taskText(S);
  const match = (p) => !q || p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q);
  const items = [];
  const cwdName = path.basename(S.cwd) || S.cwd;
  if (!q || cwdName.toLowerCase().includes(q) || S.cwd.toLowerCase().includes(q) || 'this folder'.includes(q)) {
    const known = S.projects.find((x) => norm(x.path) === norm(S.cwd));
    items.push({ kind: 'cwd', path: S.cwd, name: inHome ? 'Home folder' : 'This folder', sub: inHome ? 'no project' : cwdName, model: known && known.model, when: known && Math.max(known.lastOpened || 0, known.lastActive || 0) });
  }
  const usable = S.projects.filter((p) => norm(p.path) !== norm(S.cwd) && p.exists);
  // A whole request instead of a name: the projects it can be about come first, then the others.
  const meant = task ? rank(task, usable) : [];
  for (const p of task ? [...meant, ...usable.filter((x) => !meant.includes(x))] : usable) {
    if (!task && !match(p)) continue;
    items.push({ kind: 'project', path: p.path, name: p.name, model: p.model, pinned: p.pinned, meant: meant.includes(p), when: Math.max(p.lastOpened || 0, p.lastActive || 0) });
  }
  if (task && !items.some((i) => i.kind === 'cwd')) items.splice(meant.length, 0, { kind: 'cwd', path: S.cwd, name: inHome ? 'Home folder' : 'This folder', sub: inHome ? 'no project' : cwdName });
  // Work belongs in a project: only there it has its map, its checks and its CLAUDE.md. So at home the projects come first.
  if (!task && inHome && items.length > 1 && items[0].kind === 'cwd') items.splice(8, 0, items.shift()); // always in sight, as number 9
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
  } else if (row === 'map') {
    save(S, { map: S.cfg.map === 'off' ? 'auto' : 'off' });
  } else if (row === 'checks') {
    save(S, { checks: S.cfg.checks === 'off' ? 'auto' : 'off' });
  } else if (row === 'session') {
    const allowed = S.ctx && S.ctx.sessions ? SESSION_VALUES : ['new'];
    if (!setSession(S, cycle(allowed, S.session, dir))) return;
    if (allowed.length === 1) say(S, 'This folder has no Claude Code conversations to resume yet.');
  }
}

function setAgents(S, agents) {
  S.agents = agents;
  keep(S, { agents });
}

// Deadline and review belong to the prepared prompt.
function changeBrief(S, row, dir) {
  if (row === 'time') S.plan.minutes = B.stepDeadline(S.plan.minutes, dir);
  else if (row === 'review') S.plan.review = cycle(Object.keys(B.REVIEWS), S.plan.review, dir);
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
  if (needsMap(S)) { // first the map, then the session
    const err = startMap(S);
    if (!err) { S.waiting = true; go(S, 'mapping'); return; }
  }
  launchNow(S);
}

function launchNow(S) {
  S.waiting = false;
  S.actions.launch({
    project: S.project, model: S.model, effort: effortOf(S), mode: S.mode, style: styleOf(S), codeMode: S.codeMode, session: S.session, agents: S.agents,
    ...(S.plan ? { prompt: promptOf(S), ...(S.plan.done ? { done: S.plan.done } : {}), overrides: S.plan.overrides, ...(S.plan.minutes ? { minutes: S.plan.minutes } : {}) } : {}),
    ...(S.plan && typeof S.plan.sources === 'string' ? { sources: S.plan.sources } : {}),
    ...(S.plan && S.plan.auto ? { auto: true } : {}),
  });
}

// ---------------------------------------------------------------- update
// Looks for a newer Better Claude and installs it in the background; the session you start is not held up.
// asked: the user typed /update, so also say when there is nothing new or GitHub cannot be reached.
function checkUpdate(S, asked = false) {
  return S.actions.update().then((u) => {
    if (u.status !== 'current') S.update = u;
    if (asked) say(S, u.status === 'current' ? 'You have the newest version, ' + u.version + '.' : u.status === 'updated' ? 'Version ' + u.version + ' is installed. /update again restarts bcc with it.' : 'Version ' + u.version + ' is out, but not installed: ' + u.why + '. Update with: ' + u.how, u.status === 'available' ? 'err' : 'ok');
  }, (e) => { if (asked) say(S, 'No update: ' + e.message, 'err'); }).then(() => redraw(S));
}
const updateNote = (S) => (!S.update ? '' : S.update.status === 'updated' ? C.ok('  \u2191 ' + S.update.version + ' installed') + C.gray(' \u00b7 /update restarts with it') : C.warn('  \u2191 ' + S.update.version + ' is out') + C.gray(' \u00b7 /update'));

// ---------------------------------------------------------------- project map
const mapOf = (S) => (S.ctx && S.ctx.map) || { status: 'small', files: 0 };
const needsMap = (S) => S.session === 'new' && S.cfg.map !== 'off' && !S.skipMap && !mapOf(S).updating && ['none', 'old'].includes(mapOf(S).status);

// Claude reads the project in the background. Returns the reason when it cannot start.
function startMap(S, fresh = false) {
  if (S.mapJob) return null;
  const job = { dir: S.project, started: Date.now(), read: 0, files: [], cancel: () => {} };
  const failed = (e) => {
    if (S.mapJob !== job) return;
    S.mapJob = null;
    S.skipMap = true;
    if (S.waiting) goBack(S);
    say(S, e.message + (S.waiting ? '. Press enter to start without it.' : ''), 'err');
    S.waiting = false;
    redraw(S);
  };
  S.mapJob = job;
  try {
    const call = S.actions.buildMap(S.project, ({ read, file }) => { job.read = read; job.files = [...job.files.slice(-4), file]; redraw(S); }, fresh);
    job.cancel = call.cancel;
    call.done.then((state) => {
      if (S.mapJob !== job) return;
      S.mapJob = null;
      S.skipMap = false;
      if (S.ctx) S.ctx.map = state;
      if (needsChecks(S)) findChecks(S); // after the map, because it knows the commands already
      if (S.waiting) launchNow(S);
      else say(S, 'The map is ready. /map shows it.', 'ok');
      redraw(S);
    }).catch(failed);
  } catch (e) { failed(e); return e.message; }
  return null;
}

// ---------------------------------------------------------------- project checks
const checksOf = (S) => (S.ctx && S.ctx.checks) || { status: 'big', checks: [] };
const needsChecks = (S) => S.cfg.checks !== 'off' && !S.checkJob && checksOf(S).status === 'none' && mapOf(S).files > 2;

function stopChecks(S) {
  if (S.checkJob) S.checkJob.cancel();
  S.checkJob = null;
}

// Those whose script changed since the user turned them on. They wait for another look.
const changedChecks = (s) => s.checks.filter((c) => c.on && c.changed);

// One job at a time: looking for the checks, or running them.
function checkJob(S, kind, begin, ready) {
  if (S.checkJob) return;
  const job = { kind, dir: S.project, started: Date.now(), read: 0, note: '', cancel: () => {} };
  const failed = (e) => { if (S.checkJob !== job) return; S.checkJob = null; say(S, e.message, 'err'); redraw(S); };
  S.checkJob = job;
  try {
    const call = begin(job);
    job.cancel = call.cancel;
    call.done.then((state) => {
      if (S.checkJob !== job) return;
      S.checkJob = null;
      if (S.ctx) S.ctx.checks = state;
      S.sel.checks = Math.max(0, state.checks.findIndex((c) => c.on && c.changed)); // that one needs an answer
      ready(state);
      redraw(S);
    }).catch(failed);
  } catch (e) { failed(e); }
}
const findChecks = (S) => checkJob(S, 'find', (job) => S.actions.findChecks(S.project, ({ read, file }) => { job.read = read; job.note = file; redraw(S); }), (state) => {
  if (S.screen !== 'checks') say(S, state.checks.length ? 'Opus found ' + state.checks.length + ' check' + (state.checks.length === 1 ? '' : 's') + ' for this project. /check shows them and turns them on.' : 'Opus found no checks for this project. /check says why.', 'ok');
});
// The first run turns them on.
const runChecks = (S) => {
  const first = checksOf(S).status === 'found';
  return checkJob(S, 'run', (job) => S.actions.runChecks(S.project, ({ at, of, name }) => { job.note = name + ' (' + at + ' of ' + of + ')'; redraw(S); }, first), (state) => {
    const on = state.checks.filter((c) => c.on);
    const wait = changedChecks(state).length, bad = on.filter((c) => !c.ok && !c.changed);
    if (first) say(S, on.length ? on.length + ' check' + (on.length === 1 ? ' is' : 's are') + ' on. ' + (on.length === 1 ? 'It runs' : 'They run') + ' when Claude changed files and wants to stop.' : 'None passed, so none is on. Space turns one on anyway.', on.length ? 'ok' : 'err');
    else say(S, (bad.length ? 'Failed: ' + bad.map((c) => c.name).join(', ') + '.' : wait ? 'The others passed.' : 'All passed.') + (wait ? ' ' + wait + ' did not run: the script behind it changed.' : ''), bad.length || wait ? 'err' : 'ok');
  });
};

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
  if (S.screen === 'mapping') { S.waiting = false; goBack(S, true); } // the user has something else in mind than starting
  const body = S.input.slice(1).trim();
  const [rawName, ...restParts] = body.split(/\s+/);
  const rest = restParts.join(' ').trim();
  const cmd = COMMANDS.find((c) => c.name === (rawName || '').toLowerCase()) || picked;
  S.input = '';
  S.sel.slash = 0;
  if (!cmd) { say(S, 'Unknown command: /' + rawName, 'err'); return; }
  switch (cmd.name) {
    case 'map': {
      if (rest === 'auto' || rest === 'off') { if (rest === 'off' && S.mapJob) { S.mapJob.cancel(); S.mapJob = null; } save(S, { map: rest }); return say(S, rest === 'off' ? 'Project map off: no session gets one.' : 'Project map on: a new session gets it, and it is made when there is none.', 'ok'); }
      if (rest && rest !== 'new') return say(S, 'Write /map, /map new, /map auto or /map off.', 'err');
      if (!S.project) return say(S, 'Choose a project first.', 'err');
      S.mapScroll = 0;
      if (rest === 'new') { const err = startMap(S, true); if (err) return undefined; }
      return S.screen === 'map' ? undefined : go(S, 'map');
    }
    case 'check': {
      if (rest === 'auto' || rest === 'off') { if (rest === 'off') stopChecks(S); save(S, { checks: rest }); return say(S, rest === 'off' ? 'Project checks off: nothing runs by itself.' : 'Project checks on: they run when Claude changed files and wants to stop.', 'ok'); }
      if (rest && rest !== 'new') return say(S, 'Write /check, /check new, /check auto or /check off.', 'err');
      if (!S.project) return say(S, 'Choose a project first.', 'err');
      if (S.screen !== 'checks') go(S, 'checks');
      if (changedChecks(checksOf(S)).length) S.sel.checks = checksOf(S).checks.findIndex((c) => c.on && c.changed);
      if (rest === 'new' && checksOf(S).status !== 'big') { stopChecks(S); findChecks(S); }
      return undefined;
    }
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
    case 'agents': {
      if (!rest) return S.screen === 'agents' ? undefined : go(S, 'agents');
      try { setAgents(S, P.parseAgents(rest, S.agents)); } catch (e) { return say(S, e.message, 'err'); }
      return say(S, 'Subagents: ' + (agentsLine(S, P.AGENTS) || 'all standard'), 'ok');
    }
    case 'mode': {
      if (rest && !MODE_VALUES.includes(rest)) return say(S, 'Mode must be interactive or autonomous.', 'err');
      if (rest) { S.mode = rest; keep(S, { mode: rest }); } else changeValue(S, 'mode', 1);
      return say(S, 'Mode: ' + S.mode, 'ok');
    }
    case 'style': {
      if (rest && !STYLE_VALUES.includes(rest)) return say(S, 'Style must be one of: ' + STYLE_VALUES.join(', '), 'err');
      setStyle(S, rest || cycle(STYLE_VALUES, styleOf(S), 1));
      return say(S, 'Style: ' + styleShown(S).label + '. ' + styleShown(S).hint, 'ok');
    }
    case 'code': {
      if (rest && !CODE_VALUES.includes(rest)) return say(S, 'Code mode must be auto, on or off.', 'err');
      S.codeMode = rest || cycle(CODE_VALUES, S.codeMode, 1);
      keep(S, { codeMode: S.codeMode });
      return say(S, 'Code mode: ' + codeModeText(S), 'ok');
    }
    case 'auto': endFollowup(S); return openAsk(S, true);
    case 'prompt': endFollowup(S); return openAsk(S, false);
    case 'followup': {
      if (!S.project) return say(S, 'Choose a project first.', 'err');
      if (!S.ctx || !S.ctx.sessions) return say(S, 'This folder has no Claude Code conversation to continue yet.', 'err');
      if (S.session !== 'continue') S.beforeFollowup = S.session;
      S.session = 'continue';
      return openAsk(S, false);
    }
    case 'time': {
      if (!S.plan) return say(S, 'A deadline goes with a prepared prompt. Write one first with /prompt.', 'err');
      const minutes = rest ? B.parseMinutes(rest) : B.stepDeadline(S.plan.minutes, 1);
      if (minutes === null) return say(S, 'Write a time such as 45m, 2h or none (at most 24h).', 'err');
      S.plan.minutes = minutes;
      return say(S, 'Deadline: ' + (minutes ? B.formatMinutes(minutes) : 'none'), 'ok');
    }
    case 'session': {
      if (rest && !SESSION_VALUES.includes(rest)) return say(S, 'Session must be new, continue or resume.', 'err');
      if (rest) { if (!setSession(S, rest)) return undefined; } else { const was = S.session; changeValue(S, 'session', 1); if (S.session === was) return undefined; }
      return say(S, 'Conversation: ' + SESSION_LABEL[S.session], 'ok');
    }
    case 'profile': return go(S, 'profile');
    case 'project': dropPlan(S); S.back = []; S.screen = 'project'; S.input = ''; return undefined;
    case 'new': go(S, 'new'); if (rest) S.input = rest; return undefined;
    case 'open': go(S, 'open'); if (rest) S.input = rest; return undefined;
    case 'permissions': {
      const now = () => (S.cfg.permissions === 'bypass' ? 'bypass: nothing is checked' : 'auto: dangerous actions are blocked') + ' \u00b7 .env files and keys ' + (S.cfg.protectSecrets === false ? 'can be read' : 'are blocked') + ' \u00b7 git commands that lose work ' + (S.cfg.protectWork === false ? 'can run' : 'are blocked');
      const want = rest.toLowerCase().replace(/\s+/g, ' ');
      if (want === 'auto' || want === 'bypass') save(S, { permissions: want });
      else if (want === 'secrets on' || want === 'secrets off') save(S, { protectSecrets: want === 'secrets on' });
      else if (want === 'work on' || want === 'work off') save(S, { protectWork: want === 'work on' });
      else if (want) return say(S, 'Write /permissions auto, bypass, secrets on, secrets off, work on or work off.', 'err');
      return say(S, 'Permissions: ' + now(), 'ok');
    }
    case 'statusline': save(S, { statusLine: !S.cfg.statusLine }); return say(S, 'Context status line ' + (S.cfg.statusLine ? 'on' : 'off'), 'ok');
    case 'graph': startGraph(S); return undefined;
    case 'audit': {
      const problem = audit.problem(S.env);
      return problem ? say(S, problem, 'err') : S.actions.audit(S.project);
    }
    case 'update': {
      if (rest && rest !== 'auto' && rest !== 'off') return say(S, 'Write /update, /update auto or /update off.', 'err');
      if (rest) { save(S, { autoUpdate: rest === 'auto' }); return say(S, rest === 'auto' ? 'Better Claude updates itself at the start.' : 'Better Claude no longer looks for updates. /update does it when you want.', 'ok'); }
      if (S.update && S.update.status === 'updated') return S.actions.restart();
      say(S, 'Looking for a newer Better Claude\u2026');
      checkUpdate(S, true);
      return undefined;
    }
    case 'launch': return launch(S);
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
  if (S.screen === 'busy') { // the assistant is working
    if (key.ctrl && (name === 'c' || name === 'd')) { S.job.cancel(); S.actions.exit(0); } else if (name === 'escape') cancelJob(S);
    return;
  }
  if (!(name === 'return' && S.message && S.message.kind === 'err' && S.screen === 'open')) S.message = null;
  if (key.ctrl && name === 'c') { if (S.input) { S.input = ''; return; } S.actions.exit(0); return; }
  if (key.ctrl && name === 'd') { S.actions.exit(0); return; }
  if (name === 'escape') {
    if (S.screen === 'mapping') { S.waiting = false; goBack(S); return; }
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
  const task = taskText(S);
  S.input = '';
  if (!selectProject(S, item.path) || !task) return;
  S.screen = 'launch'; // what was typed is the request; the model can still be changed
  focusLaunch(S);
  openAsk(S, false);
  S.input = task;
}

const KEYS = {
  map(S, str, key) {
    const step = { up: -1, down: 1, pageup: -(S.page || 10), pagedown: S.page || 10, home: -1e6, end: 1e6 }[key.name];
    if (step) { S.mapScroll = Math.max(0, (S.mapScroll || 0) + step); return; }
    if (key.name !== 'return' || S.mapJob) return;
    if (mapOf(S).status === 'fresh') say(S, 'No file has changed since this map was made. /map new makes a new one.');
    else startMap(S);
  },
  checks(S, str, key) {
    const state = checksOf(S);
    if (moveSel(S, state.checks, key.name) || S.checkJob) return;
    if (key.name === 'space' || str === ' ') {
      if (state.status === 'found') return say(S, 'Enter runs them once first, and turns on the ones that pass.');
      if (state.checks[S.sel.checks]) S.ctx.checks = S.actions.toggleCheck(S.project, S.sel.checks);
      return;
    }
    if (key.name !== 'return' || state.status === 'big') return;
    if (state.status === 'none' || state.status === 'empty') return findChecks(S);
    if (state.status === 'off') return say(S, 'All are off. Space turns one on.');
    const pick = state.checks[S.sel.checks];
    if (pick && pick.on && pick.changed) {
      S.ctx.checks = S.actions.approveCheck(S.project, S.sel.checks, pick.changed.id);
      if (checksOf(S).checks[S.sel.checks].changed) return say(S, 'It changed again just now. Look once more.', 'err');
    } else if (state.checks.every((c) => !c.on || c.changed)) return say(S, 'The script behind it changed. Choose that check to see it.');
    return runChecks(S);
  },
  mapping(S, str, key) {
    if (key.name === 'return') launchNow(S);
  },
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
      if (row === 'map') { S.mapScroll = 0; return go(S, 'map'); }
      if (row === 'checks') return go(S, 'checks');
      if (row === 'model') return go(S, 'model');
      if (row === 'agents') return go(S, 'agents');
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
    if (key.name === 'pageup' || key.name === 'pagedown') { S.scroll = Math.max(0, S.scroll + (key.name === 'pageup' ? -1 : 1) * Math.max(1, S.page > 4 ? S.page - 1 : S.page)); return; }
    if (!S.input && moveSel(S, REVIEW_ROWS, key.name)) return;
    if (!S.input && (key.name === 'left' || key.name === 'right')) return changeBrief(S, REVIEW_ROWS[S.sel.review], key.name === 'left' ? -1 : 1);
    if (key.name === 'enter') { S.input += '\n'; return; }
    if (key.name === 'return') {
      if (S.input.trim()) return startAssist(S, { current: currentPlan(S), change: S.input.trim() });
      const row = REVIEW_ROWS[S.sel.review];
      if (row === 'start') return launch(S);
      if (row === 'words') { S.plan.ownWords = !S.plan.ownWords; S.scroll = 0; return; }
      if (row === 'time' || row === 'review') return changeBrief(S, row, 1);
      go(S, 'launch');
      return focusLaunch(S);
    }
    if (printable(str, key)) S.input += str;
  },
  agents(S, str, key) {
    const keys = Object.keys(P.AGENTS);
    if (moveSel(S, keys, key.name)) return;
    const pick = keys[S.sel.agents];
    const set = (patch) => setAgents(S, P.setAgent(S.agents, pick, patch));
    if (/^[1-4]$/.test(str || '')) return set({ model: P.MODELS[Number(str) - 1].key });
    if (key.name === 'left' || key.name === 'right') return set({ effort: cycle(P.EFFORTS, P.agentSetup(S.agents)[pick].effort, key.name === 'left' ? -1 : 1) });
    if (str === '0') return set({ model: undefined, effort: undefined });
    if (key.name === 'return') goBack(S);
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
// Part of every frame, so it stays on screen. A low window gets one line or none.
const LOGO = ['\u2588\u2584\u2584 \u2588\u2580\u2580 \u2588\u2580\u2580', '\u2588\u2584\u2588 \u2588\u2584\u2584 \u2588\u2584\u2584'];
function renderHeader(S) {
  const cc = (String(S.env.claudeVersion || '').match(/\d+\.\d+\.\d+/) || [])[0];
  if (S.rows < 26) return [];
  if (S.rows < 28) return [trunc(' ' + bold(gradient('Better Claude')) + (S.version ? C.gray(' ' + S.version) : '') + updateNote(S) + C.gray(' \u00b7 ' + shortPath(S.cwd)), S.width - 1)];
  return [
    '',
    ' ' + gradient(LOGO[0]) + '   ' + bold('Better Claude') + (S.version ? C.gray(' ' + S.version) : '') + updateNote(S),
    ' ' + gradient(LOGO[1]) + '   ' + C.gray((cc ? 'Claude Code ' + cc + ' \u00b7 ' : '') + shortPath(S.cwd)),
    '',
  ].map((l) => trunc(l, S.width - 1));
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
  const out = [' ' + bold(taskText(S) ? 'Where is this?' : 'Choose a project') + C.gray(taskText(S) ? '   ' + (items[0].meant ? 'this looks like ' + items[0].name + ' · ' : '') + 'enter opens it with your request' : '   type a name, or what you want to do · ↑↓ to move · enter to select'), ''];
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
    const text = pointer(on) + num + fit(nameS, nameW) + '  ' + fit(sub, pathW) + '  ' + meta;
    out.push(on ? lit(text, W) : text);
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
    const text = pointer(on) + C.gray((i + 1) + '. ') + dot(m) + ' ' + fit(name + cur, 14) + '  ' + fit(C.gray(m.tagline), W - 26);
    out.push(on ? lit(text, W) : text);
  });
  const onAuto = S.sel.model === P.MODELS.length;
  out.push((onAuto ? (s) => lit(s, W) : (s) => s)(pointer(onAuto) + C.gray((P.MODELS.length + 1) + '. ') + C.claude('\u25cb') + ' ' + fit(onAuto ? C.suggestion('Automatic') : 'Automatic', 14) + '  ' + fit(C.gray('Say what you want. Opus picks the model, effort and profile.'), W - 26)));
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
    ' ' + bold(isFollowup(S) ? 'What should change?' : 'What do you want to do?') + C.gray('   in ' + (S.ctx ? S.ctx.name : '')),
    ...(S.auto
      ? [C.gray(' Automatic: write it in your own words. Opus 5.6 asks what it needs to know,'), C.gray(' picks the model and setup, and writes the prompt. You see it all first.')]
      : isFollowup(S) ? [C.gray(S.session === 'resume' ? ' Follow-up for a conversation you pick later. What is not good enough yet, and' : ' Follow-up for the last conversation here. What is not good enough yet, and'), C.gray(' what do you want to keep? Opus 5.6 makes it a clear, specific message.')]
      : [C.gray(' Write it in your own words. Opus 5.6 asks what it needs to know, writes the'), C.gray(' prompt and tunes the profile. Your model stays: ') + model(S.model).name + C.gray(' \u00b7 effort ' + effortOf(S) + '.')]),
    '',
    row('enter', 'send it to Opus'),
    row('enter, nothing typed', 'back to your own setup'),
    row('ctrl+j', 'new line'),
  ];
}

const SPIN = ['\u2502', '/', '\u2500', '\\'];
function bodyBusy(S, height) {
  const secs = Math.floor((Date.now() - S.job.started) / 1000);
  const spin = SPIN[Math.floor((Date.now() - S.job.started) / 250) % SPIN.length];
  const text = S.job.input.change || S.request;
  const out = [' ' + C.claude(spin) + ' ' + bold(S.job.input.change ? 'Opus is changing the prompt and setup' : isFollowup(S) ? 'Opus is writing the follow-up' : 'Opus is preparing the prompt and setup') + C.gray('   ' + secs + ' s \u00b7 usually 5 to 15 \u00b7 esc cancels'), ''];
  for (const l of wrapText(text, S.width - 7).slice(0, Math.max(1, height - 3))) out.push(C.faint('  \u2502 ') + C.gray(l));
  return out;
}

function bodyQuiz(S) {
  const { questions, answers } = S.quiz;
  const q = questions[answers.length];
  const W = S.width - 1;
  const count = questions.length > 1 ? ' (' + (answers.length + 1) + ' of ' + questions.length + ')' : '';
  const out = [' ' + bold((questions.length > 1 ? 'A few things to know first' : 'One thing to know first') + count) + C.gray('   enter or 1-' + (q.options.length + 1) + ' to choose \u00b7 or type your own answer'), ''];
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
  // With your own model, a style or mode that the assistant changed says what yours is.
  const yours = (now, own) => (S.plan.auto || now === own ? '' : C.gray(' \u00b7 for this task, yours is ') + own);
  const label = (style) => styleShown(S, style).label;
  out.push(line('Model', dot(m) + ' ' + m.name + C.gray(' \u00b7 effort ') + effortOf(S) + (S.plan.before.effort ? yours(effortOf(S), S.plan.before.effort[S.model] || 'auto') : '') + (S.session === 'new' && S.cfg.map !== 'off' && mapOf(S).map ? C.gray(' \u00b7 with the project map') : '')));
  if (S.plan.followup) out.push(line('Session', (S.session === 'resume' ? 'you pick the conversation when it starts' : 'continues the last conversation') + C.gray(' \u00b7 it keeps the profile it started with')));
  else out.push(line('Style', label(S.style) + (yours(label(S.style), label(S.plan.before.style)) || C.gray(' \u00b7 ' + styleShown(S).hint))));
  out.push(line('Mode', S.mode + yours(S.mode, S.plan.before.mode) + C.gray(' \u00b7 code mode ') + codeModeText(S)
    + (promptOf(S).startsWith('/goal ') ? C.gray(' \u00b7 until done (/goal)') : '')));
  const standard = (b) => P.defaultOn(b, S.model, S.mode, styleOf(S));
  const off = P.modulesFor(S.model).filter((b) => standard(b) && !blocks.includes(b));
  if (!S.plan.followup) out.push(line('Profile', blocks.length + ' blocks' + C.gray(' \u00b7 ~' + tok(P.estimateTokens(composed(S))) + ' tokens')));
  if (styleOf(S) === 'research' && !S.plan.followup) {
    const src = typeof S.plan.sources === 'string' ? S.plan.sources : P.DEFAULT_SOURCES;
    const web = blocks.some((b) => /-search$/.test(b.id));
    const said = (src || 'nothing in the project') + (web ? ' \u00b7 and current sources on the web' : '');
    const lines = wrap(said, W - 14);
    const most = height < 22 ? 1 : 2;
    lines.slice(0, most).forEach((l, i) => { const t = i === most - 1 && lines.length > most ? l.slice(0, W - 16) + ' \u2026' : l; out.push(i ? ' '.repeat(12) + t : line('Explores', t)); });
  }
  const tail = [''];
  const value = (on, now, hint) => (on ? C.suggestion('\u2039 ' + now + ' \u203a') : now) + C.gray('  ' + hint);
  const review = B.REVIEWS[S.plan.review];
  const labels = {
    start: 'Start Claude Code',
    time: (on) => value(on, S.plan.minutes ? B.formatMinutes(S.plan.minutes) : 'none', S.plan.minutes ? 'Claude can check it with timeleft' : '\u2190\u2192 or /time 45m'),
    review: (on) => value(on, review.label, review.hint + (S.plan.review === 'none' ? '' : ' \u00b7 ' + P.agentText(P.agentSetup(S.agents).reviewer))),
    adjust: 'Change the setup yourself',
    words: S.plan.ownWords ? 'Use the prompt Opus wrote' : 'Use my own words as the prompt',
  };
  REVIEW_ROWS.forEach((row, i) => {
    const on = i === S.sel.review && !S.input;
    const l = labels[row];
    if (row === 'start') tail.push(on ? C.claude('\u276f ') + bold(C.claude(l)) : '  ' + l);
    else if (typeof l === 'function') tail.push(pointer(on) + (on ? C.suggestion : C.gray)(pad(row === 'time' ? 'Deadline' : 'Review', 10)) + l(on));
    else tail.push(pointer(on) + (on ? C.suggestion(l) : C.gray(l)));
  });
  // Share what is left: the prompt matters most, then the reason (it names the guesses), then the block names.
  const names = S.plan.followup ? [] : under(blocks.map((b) => b.title + (standard(b) ? '' : ' (added)')).concat(off.map((b) => b.title + ' (off)')).join(' \u00b7 '));
  const why = S.plan.reason ? wrap(S.plan.reason, W - 14).map((l, i) => (i ? ' '.repeat(12) : '  ' + C.gray(pad('Why', 10))) + C.gray(l)) : [];
  const prompt = wrapText(promptOf(S), W - 6);
  let room = height - out.length - tail.length - 2; // 2: blank line and the "Prompt" label
  const roomy = room > 12;
  const whyRoom = Math.min(why.length, roomy ? 4 : 1);
  const promptRoom = Math.min(prompt.length, Math.max(2, room - whyRoom - (roomy ? Math.min(names.length, 1) : 0)));
  room -= promptRoom;
  const whyShown = why.slice(0, Math.max(0, Math.min(whyRoom, room)));
  if (whyShown.length && whyShown.length < why.length) whyShown.push(trunc(whyShown.pop(), W - 4) + C.gray(' \u2026'));
  out.push(...names.slice(0, Math.max(0, room - whyShown.length)), ...whyShown);
  out.push('', ' ' + bold(S.plan.ownWords ? 'Prompt, your own words' : 'Prompt'));
  const cutOff = prompt.length > promptRoom;
  const shown = cutOff ? promptRoom - 1 : promptRoom;
  S.page = shown; // for page up/down
  S.scroll = Math.max(0, Math.min(S.scroll || 0, prompt.length - shown));
  prompt.slice(S.scroll, S.scroll + shown).forEach((l) => out.push(C.claude('  \u2502 ') + l));
  if (cutOff) out.push(C.faint('  \u2502 \u2026 lines ' + (S.scroll + 1) + '-' + (S.scroll + shown) + ' of ' + prompt.length + ' \u00b7 page up/down to read it all'));
  return [...out, ...tail];
}

function bodyLaunch(S, height = 30) {
  const W = S.width - 1;
  const m = model(S.model);
  const ctx = S.ctx || {};
  const eff = effortOf(S);
  const accent = hexFg(m.accent);
  const prompt = composed(S);
  const blocks = enabledBlocks(S).length;
  const focus = launchRows(S)[S.sel.launch];
  const val = (row, text) => (focus === row ? C.suggestion('‹ ' + text + ' ›') : text);
  const [mapNow, mapHint] = mapText(S);
  const [checksNow, checksHint] = checksText(S);
  const rows = {
    prompt: S.plan ? [(focus === 'prompt' ? C.suggestion : (s) => s)(promptOf(S).replace(/\s+/g, ' ')), C.gray('enter to review')]
      : [(focus === 'prompt' ? C.suggestion : C.gray)('none'), C.gray(isFollowup(S) ? 'enter: Opus writes a specific follow-up' : 'optional \u00b7 enter: Opus asks, then writes it and tunes the profile')],
    project: [bold(ctx.name || ''), C.gray(shortPath(S.project) + (ctx.branch ? '  (' + ctx.branch + ')' : '') + (ctx.sessions ? '  · ' + ctx.sessions + ' conversation' + (ctx.sessions === 1 ? '' : 's') : ''))],
    model: [dot(m) + ' ' + (focus === 'model' ? C.suggestion(m.name) : m.name), C.gray(m.id + '  · 1-4 to switch')],
    map: [val('map', mapNow), C.gray(mapHint)],
    checks: [val('checks', checksNow), C.gray(checksHint)],
    effort: [pad(val('effort', effortText(S)), 17) + meter(effortNow(S), accent), C.gray(P.suggestedEffort(S.model, S.mode, styleOf(S)) + ' is suggested' + (eff === 'auto' ? ' \u00b7 auto keeps your Claude Code setting' : ''))],
    agents: [(focus === 'agents' ? C.suggestion : (s) => s)(agentsLine(S) ? 'your own setup' : 'standard'), C.gray(agentsLine(S) || 'reviewer ' + P.agentText(P.AGENTS.reviewer) + ' \u00b7 enter to change')],
    mode: [val('mode', S.mode), C.gray(P.MODES[S.mode].hint)],
    style: [val('style', styleShown(S).label), C.gray(styleShown(S).hint)],
    codemode: [val('codemode', codeModeText(S)), C.gray(codeModeHint(S))],
    session: [val('session', SESSION_LABEL[S.session]), C.gray(S.session === 'new' ? 'starts with ' + (S.cfg.map !== 'off' && ['none', 'fresh', 'changed', 'old'].includes(mapOf(S).status) ? 'the map and ' : '') + 'the profile below' : 'keeps the prompt it started with')],
    profile: [(focus === 'profile' ? C.suggestion : (s) => s)(blocks + ' blocks · ~' + tok(P.estimateTokens(prompt)) + ' tokens'), C.gray('enter to view and edit')],
  };
  const out = [' ' + bold('Ready to launch') + C.gray('   ↑↓ move · ←→ change · enter select'), ''];
  const rowsShown = launchRows(S).filter((r) => r !== 'launch' && r !== 'auto');
  const roomy = height >= rowsShown.length + 10;
  for (const row of rowsShown) {
    const on = focus === row;
    if (roomy && GROUP_STARTS.has(row)) out.push('');
    const label = row === 'codemode' ? 'Code mode' : row[0].toUpperCase() + row.slice(1);
    const text = pointer(on) + (on ? C.suggestion(pad(label, 10)) : C.gray(pad(label, 10))) + fit(rows[row][0], 28) + '  ' + trunc(rows[row][1], Math.max(10, W - 44));
    out.push(on ? lit(text, W) : text);
  }
  const memTok = ctx.memoryTokens || 0;
  const files = (ctx.memory || []).length;
  out.push('  ' + C.gray(pad('Context', 10)) + C.gray((files ? files + ' CLAUDE.md file' + (files === 1 ? '' : 's') + ' ~' + tok(memTok) : 'no CLAUDE.md files') +
    ' · profile ~' + tok(P.estimateTokens(prompt)) + ' · status line ' + (S.cfg.statusLine ? 'on' : 'off')));
  const st = ctx.stats || { files: 0 };
  if (ctx.graph) {
    out.push('  ' + C.gray(pad('Codebase', 10)) + C.gray(st.files.toLocaleString('en-US') + (st.truncated ? '+' : '') + ' source files \u00b7 ') +
      C.gray('code graph from ' + rel(ctx.graph.builtAt) + (S.env.graphify ? ', /graph refreshes it' : '')));
  }
  const warns = P.compatWarnings({ claudeVersion: S.env.claudeVersion, modelKey: S.model, codeMode: S.codeMode === 'auto' ? (S.userCodeMode === 'on' ? 'on' : 'off') : S.codeMode, style: S.style, agents: S.agents });
  for (const w of warns) out.push('  ' + C.warn('! ' + w));
  out.push('');
  const on = focus === 'launch';
  out.push(on ? lit(C.claude('❯ ') + bold(C.claude('Launch Claude Code')) + C.gray('  enter'), W) : '  ' + C.gray('Launch Claude Code'));
  if (!S.plan) out.push(pointer(focus === 'auto') + (focus === 'auto' ? C.suggestion : C.gray)('Automatic') + C.faint('  say what you want, Opus picks the model and setup'));
  // A low window: the choices matter more than the facts and the air.
  for (const extra of [(l) => strip(l).startsWith('  Context '), (l) => !l]) {
    for (let i = out.findIndex(extra); out.length > height && i >= 0; i = out.findIndex(extra)) out.splice(i, 1);
  }
  return out;
}

// The map row of the launch screen: what there is, and what happens with it.
function mapText(S) {
  const m = mapOf(S);
  if (S.mapJob) return ['reading\u2026 ' + S.mapJob.read + ' files', 'Opus is making the map \u00b7 enter to look'];
  if (S.cfg.map === 'off') return ['off', 'new sessions search for the files themselves'];
  if (m.updating) return ['being updated', 'Opus does it in the background after your last session'];
  const age = m.made ? 'made ' + rel(m.made) : '';
  return {
    none: ['none yet', 'Opus makes it before the session starts, 1 to 2 minutes'],
    fresh: ['up to date', age + ' \u00b7 enter to see it'],
    changed: [m.count + ' file' + (m.count === 1 ? '' : 's') + ' changed', age + ' \u00b7 updated by itself after the session'],
    old: [m.count + ' files changed', age + ' \u00b7 updated before the session starts'],
    small: ['not needed', 'a small project \u00b7 made by itself when it grows'],
    big: ['not here', 'this is not one project \u00b7 choose one in the Project row'],
  }[m.status];
}

// The checks row of the launch screen.
function checksText(S) {
  const s = checksOf(S), n = s.checks.length, on = s.checks.filter((c) => c.on);
  if (S.checkJob) return S.checkJob.kind === 'find' ? ['looking\u2026', 'Opus looks for tests and builds \u00b7 enter to look'] : ['running\u2026', S.checkJob.note];
  if (S.cfg.checks === 'off') return ['off', 'nothing runs by itself when Claude is done'];
  const wait = changedChecks(s).length, bad = on.filter((c) => c.ok === false && !c.changed);
  return {
    none: ['none yet', 'enter: Opus looks for the tests and builds here'],
    empty: ['none', 'nothing here can be checked by a command \u00b7 enter to see'],
    found: [n + ' found', 'enter to see them and turn them on'],
    on: [on.length + ' on' + (bad.length ? ', ' + bad.length + ' failed' : '') + (wait ? ', ' + wait + ' waiting' : ''), wait ? 'a script changed \u00b7 enter to look at it' : 'run by themselves when Claude changed files'],
    off: ['all off', 'enter to choose'],
    big: ['not here', 'this is not one project'],
  }[s.status];
}

// The subagents that differ from the standard, as one line. among: by default the ones this session can use.
function agentsLine(S, among) {
  const setup = P.agentSetup(S.agents);
  return (among ? Object.keys(among) : P.agentsIn(S.model, styleOf(S))).filter((k) => setup[k].changed).map((k) => P.AGENTS[k].label.toLowerCase() + ' ' + P.agentText(setup[k])).join(' \u00b7 ');
}

function bodyAgents(S) {
  const W = S.width - 1;
  const setup = P.agentSetup(S.agents), here = P.agentsIn(S.model, styleOf(S));
  const keys = Object.keys(P.AGENTS);
  const lead = P.otherModel({ other: { model: 'lead' } }, S.model) || S.model;
  const out = [' ' + bold('Subagents') + C.gray('   \u2191\u2193 move \u00b7 1-4 model \u00b7 \u2190\u2192 effort \u00b7 0 standard \u00b7 enter done'),
    C.gray(' The helpers that Claude starts. The main model stays as it is. Saved for all projects.'), ''];
  keys.forEach((k, i) => {
    const on = i === S.sel.agents, a = setup[k], std = P.AGENTS[k];
    const m = model(a.model === 'lead' ? lead : a.model);
    const note = a.changed ? C.claude('changed') + C.gray(', standard is ' + (std.model === 'lead' ? 'the main model ' : '') + P.agentText(std))
      : here.includes(k) ? C.gray('standard' + (a.model === 'lead' ? (S.model === 'fable' ? ' under Fable' : ', like the main model') : '')) : C.faint('not in this session');
    const text = pointer(on) + fit(on ? C.suggestion(std.label) : std.label, 12) + dot(m) + ' ' + fit(m.name, 12) + fit(on ? C.suggestion('\u2039 ' + a.effort + ' \u203a') : '  ' + a.effort, 12) + meter(a.effort, hexFg(m.accent)) + '   ' + note;
    out.push(on ? lit(text, W) : text);
  });
  out.push('');
  const pick = keys[S.sel.agents];
  wrap(P.AGENTS[pick].hint, W - 4).forEach((l) => out.push('  ' + C.gray(l)));
  if (!here.includes(pick)) out.push('  ' + C.gray('Not in the session you have set up now: ' + model(S.model).name + ', ' + styleShown(S).label + '.'));
  out.push('', C.gray('  Models: ' + P.MODELS.map((m, i) => (i + 1) + ' ' + m.name).join(' \u00b7 ')), C.gray('  In one line: /agents review fable xhigh, subagents low'));
  return out;
}

function bodyChecks(S, height) {
  const W = S.width - 1;
  const s = checksOf(S), job = S.checkJob;
  const title = ' ' + bold('Project checks') + C.gray('   ' + (S.ctx ? S.ctx.name : '') + ' \u00b7 esc back');
  const working = job && ' ' + C.claude(SPIN[Math.floor((Date.now() - job.started) / 250) % SPIN.length]) + ' ' + bold(job.kind === 'find' ? 'Opus is looking for the checks' : 'Running') + C.gray('   ' + Math.floor((Date.now() - job.started) / 1000) + ' s \u00b7 ' + (job.kind === 'find' ? job.read + ' files read \u00b7 ' : '') + job.note);
  const para = (t, color = C.gray) => wrap(t, W - 3).map((l) => ' ' + color(l));
  if (!s.checks.length) {
    const why = { big: 'This is a drive or your home folder. Open a project folder instead.', empty: 'Opus found no command here that shows whether the project works.' + (s.missing ? ' ' + s.missing : '') }[s.status]
      || 'Opus reads the project once and finds the commands that show whether it still works: tests, build, type check. You see them before anything runs. After that they run by themselves when Claude changed files and wants to stop, and Claude goes on when one fails.';
    return [title, '', ...para(why), '', working || (s.status === 'big' ? '' : ' ' + C.claude('enter') + C.gray(s.status === 'empty' ? '  look again' : '  look for them now'))];
  }
  const out = [title, ...(s.status === 'found' ? para('These commands will run on your computer without asking. Look at them first. Enter runs each one once and turns on the ones that pass.', C.warn) : para('When Claude changed files and wants to stop, these run. If one fails, Claude gets its output and goes on, three times at most.')), ''];
  const nameW = Math.min(18, Math.max(...s.checks.map((c) => vlen(c.name))));
  s.checks.forEach((c, i) => {
    const on = i === S.sel.checks;
    const last = c.ms === undefined ? 'not run yet' : (c.ok ? C.ok('\u2713 ') : C.err(c.late ? '\u00d7 too slow ' : '\u00d7 ')) + C.gray((c.ms / 1000).toFixed(1) + ' s');
    const box2 = s.status === 'found' ? '' : c.on && c.changed ? C.warn('[!] ') : c.on ? C.ok('[\u2713] ') : C.gray('[ ] ');
    const text = pointer(on) + box2 + fit(on ? C.suggestion(c.name) : c.name, nameW) + '  ' + fit(c.run, Math.max(20, W - nameW - 30)) + '  ' + C.gray(last);
    out.push(on ? lit(text, W) : text);
  });
  const pick = s.checks[S.sel.checks] || s.checks[0];
  out.push('');
  if (vlen(pick.run) > Math.max(20, W - nameW - 30)) wrapText(pick.run, W - 6).forEach((l) => out.push('  ' + C.text(l)));
  if (pick.on && pick.changed) {
    out.push('  ' + C.warn('The script behind it changed since you turned it on, so it does not run.'));
    for (const [label, text] of [['was', pick.changed.was], ['now', pick.changed.now]]) out.push('  ' + C.gray(label + '  ') + trunc(pick.changed.name + ': ' + text.replace(/\t/g, ' '), W - 8));
  } else (pick.script || []).slice(0, height < 24 ? 1 : 3).forEach((l) => out.push('  ' + C.faint(trunc(l.replace(/\t/g, ' '), W - 4))));
  wrap('When it fails: ' + pick.what, W - 4).forEach((l) => out.push('  ' + C.gray(l)));
  if (pick.ok === false && !pick.on) out.push('  ' + C.warn(pick.late ? 'It took too long, so it is off.' : 'It failed before Claude changed anything, so it is off. Ask Claude to repair it, then turn it on.'));
  const foot = ['', ...(s.missing ? para('Not covered: ' + s.missing) : []), working || ' ' + C.claude('enter') + C.gray(s.status === 'found' ? '  run them once and turn them on' : pick.on && pick.changed ? '  allow the new script and run' : '  run them now') + (s.status === 'found' ? '' : C.gray(' \u00b7 ') + C.claude('space') + C.gray('  on or off')) + C.gray(' \u00b7 /check new looks again')];
  const room = height - out.length - foot.length;
  if (pick.ok === false && pick.out && room > 1) pick.out.split('\n').slice(-room).forEach((l) => out.push(C.faint('  \u2502 ') + C.gray(l.replace(/\t/g, '  '))));
  return [...out, ...foot];
}

// The places of the map as a tree. Folders without a text of their own join the next name.
function mapTree(state, W) {
  const root = { kids: new Map() };
  for (const p of state.map.places) {
    let node = root;
    const parts = p.path.split('/');
    parts.forEach((part, i) => {
      if (!node.kids.has(part)) node.kids.set(part, { name: part, path: parts.slice(0, i + 1).join('/'), kids: new Map() });
      node = node.kids.get(part);
    });
    node.what = p.what;
  }
  const sizes = state.sizes || {};
  const dirs = {}; // folder -> size of everything in it
  for (const [f, n] of Object.entries(sizes)) for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d)) dirs[d] = (dirs[d] || 0) + n;
  const changed = new Set(state.changed ? [...state.changed.edited, ...state.changed.added] : []);
  const rows = [];
  const walk = (node, lead) => {
    const kids = [...node.kids.values()];
    kids.forEach((first, i) => {
      let kid = first;
      while (!kid.what && kid.kids.size === 1) { const next = [...kid.kids.values()][0]; kid = { ...next, name: kid.name + '/' + next.name }; }
      const last = i === kids.length - 1;
      const isFile = kid.path in sizes;
      rows.push({ lead: lead + (last ? '\u2570\u2500 ' : '\u251c\u2500 '), below: lead + (last ? '   ' : '\u2502  ') + (kid.kids.size ? '\u2502  ' : '   '), name: kid.name + (isFile ? '' : '/'), isFile, size: isFile ? sizes[kid.path] : dirs[kid.path] || 0, what: kid.what || '', changed: changed.has(kid.path) });
      walk(kid, lead + (last ? '   ' : '\u2502  '));
    });
  };
  walk(root, ' ');
  const nameW = Math.min(Math.floor(W * 0.4), Math.max(12, ...rows.map((r) => vlen(r.lead + r.name) + (r.changed ? 2 : 0))));
  const biggest = Math.max(1, ...rows.filter((r) => r.isFile).map((r) => r.size));
  const barW = W >= 90 ? 6 : 0;
  const textW = Math.max(16, W - nameW - 2 - (barW ? barW + 1 : 0) - 8 - 2);
  const out = [];
  for (const r of rows) {
    const name = r.isFile ? r.name : C.suggestion(r.name);
    const bar = barW ? (r.isFile ? C.claude('\u2501'.repeat(Math.max(1, Math.round((r.size / biggest) * barW)))) : '') : '';
    const text = wrap(r.what, textW);
    out.push(fit(C.faint(r.lead) + name + (r.changed ? C.warn(' \u25cf') : ''), nameW) + '  ' + (barW ? pad(bar, barW) + ' ' : '') + C.faint(kb(r.size).padStart(6)) + '  ' + C.gray(text[0] || ''));
    for (const l of text.slice(1)) out.push(fit(C.faint(r.below), nameW) + '  ' + ' '.repeat((barW ? barW + 1 : 0) + 8) + C.gray(l));
  }
  return out;
}

function mapLines(S, state, W) {
  const m = state.map;
  const head = (t) => ['', ' ' + bold(C.claude(t))];
  const out = wrap(m.summary, W - 3).map((l) => ' ' + l);
  out.push(...head('What is where'), ...mapTree(state, W));
  if (m.flows.length) out.push(...head('How it works together'));
  m.flows.forEach((f, k) => {
    if (k) out.push('');
    out.push('  ' + C.suggestion(f.name));
    f.steps.forEach((s, i) => wrap(s, W - 9).forEach((l, j) => out.push('  ' + C.claude(j ? (i < f.steps.length - 1 ? '\u2502' : ' ') : i === f.steps.length - 1 ? '\u2570' : i ? '\u251c' : '\u256d') + (j ? '   ' : C.claude('\u2500 ')) + C.gray(l))));
  });
  const pairs = (list, a, b) => {
    const w = Math.min(Math.floor(W * 0.5), Math.max(...list.map((x) => vlen(x[a]))));
    for (const x of list) wrap(x[a], w).forEach((l, i) => out.push('  ' + pad(l, w) + (i ? '' : '  ' + C.suggestion(trunc(x[b], W - w - 5)))));
  };
  if (m.find.length) { out.push(...head('Where to start for')); pairs(m.find, 'want', 'path'); }
  if (m.commands.length) { out.push(...head('Commands')); pairs(m.commands, 'what', 'run'); }
  if (m.notes.length) out.push(...head('Good to know'));
  for (const n of m.notes) wrap(n, W - 6).forEach((l, i) => out.push((i ? '    ' : C.claude('  \u00b7 ')) + C.gray(l)));
  return out;
}

const reading = (S) => {
  const j = S.mapJob, ms = Date.now() - j.started;
  return C.claude(SPIN[Math.floor(ms / 250) % SPIN.length]) + ' ' + bold('Opus is reading the project') + C.gray('   ' + Math.floor(ms / 1000) + ' s \u00b7 ' + j.read + ' files read \u00b7 usually 1 to 2 minutes');
};

function bodyMap(S, height) {
  const W = S.width - 1;
  const m = mapOf(S);
  const title = ' ' + bold('Project map') + C.gray('   ' + (S.ctx ? S.ctx.name : ''));
  if (!m.map) {
    const why = { small: 'This project is small, so Claude reads the files themselves faster. When it grows, Opus makes a map by itself.', big: 'This is a drive, a home folder or a very large folder. Open a project folder instead.' }[m.status]
      || 'No map yet. Opus reads the project once and writes down what is where, how it works together and where to change things. Every new session in this folder then starts with it.';
    return [title + C.gray(' \u00b7 esc back'), '', ...wrap(why, W - 3).map((l) => ' ' + C.gray(l)), '', S.mapJob ? ' ' + reading(S) : m.status === 'big' ? '' : ' ' + C.claude('enter') + C.gray('  make it now, 1 to 2 minutes')];
  }
  const lines = mapLines(S, m, W);
  const out = [title + C.gray(' \u00b7 ') + (m.count ? C.warn(m.count + ' file' + (m.count === 1 ? '' : 's') + ' changed since') + C.gray(' \u00b7 ') : '') + C.gray('made ' + rel(m.made) + ' by ' + m.by),
    S.mapJob ? ' ' + reading(S) : C.gray(' \u2191\u2193 scroll' + (m.count ? ' \u00b7 enter updates it' : '') + ' \u00b7 /map new starts over \u00b7 esc back'), ''];
  const room = Math.max(3, height - out.length - 1);
  S.page = Math.max(1, room - 1);
  S.mapScroll = Math.max(0, Math.min(S.mapScroll || 0, lines.length - room));
  out.push(...lines.slice(S.mapScroll, S.mapScroll + room));
  if (lines.length > room) out.push(C.faint('  lines ' + (S.mapScroll + 1) + '-' + Math.min(lines.length, S.mapScroll + room) + ' of ' + lines.length));
  return out;
}

function bodyMapping(S) {
  const j = S.mapJob;
  if (!j) return [' ' + bold('Starting\u2026')];
  return [' ' + reading(S), C.gray(' ' + (mapOf(S).map ? 'Much has changed since the last map, so it is updated first.' : 'The first session here gets a map of the project, and so does every one after it.') + ' Then Claude Code starts.'), '',
    ...j.files.map((f, i) => C.faint(i === j.files.length - 1 ? '  \u2570\u2500 ' : '  \u251c\u2500 ') + (i === j.files.length - 1 ? C.text(f) : C.gray(f))), '',
    '  ' + pad(C.text('enter'), 8) + C.gray('start now, without waiting for the map'), '  ' + pad(C.text('esc'), 8) + C.gray('back; Opus reads on')];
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
  const textLines = wrap(P.textOf(hl, enabledBlocks(S).some((b) => b.id === 'general-full')), W - 8);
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
  project: 'Project name, or what you want to do, for example: fix the export in my-app',
  model: 'Press 1-5 or enter, or type / for commands',
  launch: 'Press enter to launch, or type / for commands',
  map: 'Enter updates the map, or type / for commands',
  checks: 'Enter runs the checks, or type / for commands',
  agents: 'Enter goes back, or type / for commands',
  mapping: 'The session starts by itself',
  profile: 'Space toggles a block, or type / for commands',
  ask: 'For example: fix the login button, it does nothing when i click it',
  busy: 'One moment\u2026',
  quiz: 'Or type your own answer',
  review: 'Type what to change, for example: shorter, 2 hours, also add dark mode',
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
    const left = (S.cfg.permissions === 'bypass' ? C.err('⏵⏵ bypass permissions on') : C.text('⏵⏵ auto mode')) + C.gray(' · ' + S.mode + ' (shift+tab)');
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
  if (S.mapJob && !['map', 'mapping', 'launch'].includes(S.screen)) msg.unshift('  ' + C.claude('\u25cf ') + C.gray('Opus is reading the project for its map \u00b7 ' + S.mapJob.read + ' files'));
  if (S.checkJob && !['checks', 'launch'].includes(S.screen)) msg.unshift('  ' + C.claude('\u25cf ') + C.gray(S.checkJob.kind === 'find' ? 'Opus is looking for the checks of this project' : 'Checks: ' + S.checkJob.note));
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
  const header = renderHeader(S);
  const fixed = header.length + 1 + msg.length + inputBox.length + under.length;
  const height = Math.max(6, (S.rows || 30) - 1 - fixed);
  const bodies = { project: bodyProject, model: bodyModel, launch: bodyLaunch, map: bodyMap, checks: bodyChecks, agents: bodyAgents, mapping: bodyMapping, ask: bodyAsk, busy: bodyBusy, quiz: bodyQuiz, review: bodyReview, profile: bodyProfile, new: bodyNew, open: bodyOpen };
  let body = bodies[S.screen](S, height);
  if (body.length > height) body = body.slice(0, height);
  return [...header, ...body, '', ...msg, ...inputBox, ...under].map((l) => trunc(l, W));
}

// ---------------------------------------------------------------- arguments
const HELP = [
  'Better Claude (bcc): start Claude Code with a prompt profile tuned to the model.',
  '',
  'Usage: bcc [folder] [options]',
  '       bcc audit [folder]                           Anthropic\'s prompt audit of your instructions',
  '       bcc map [folder]                             make or update the project map and print it',
  '       bcc check [folder]                           run the project checks; the exit code says how it went',
  '       bcc update                                   update Better Claude itself',
  '',
  '  folder               project folder (default: pick in the UI; "." = this folder)',
  '  -m, --model <name>   fable | opus | sonnet | haiku (or a full model ID)',
  '  -e, --effort <lvl>   auto | low | medium | high | xhigh | max',
  '      --agents "<who>"  the subagents for this session: "review fable xhigh, subagents low"',
  '      --mode <mode>    interactive | autonomous',
  '      --style <style>  normal | exact | team (Fable plans, Opus codes) | research',
  '      --code <mode>    Code Mode, experimental: auto | on | off',
  '  -t, --task "<text>"  what you want to do; Opus asks, writes the prompt and tunes the profile',
  '      --time <time>    deadline for a --task: 45m, 2h or none (Claude sees it with "timeleft")',
  '  -a, --auto           automatic: Opus also picks the model, effort and code mode',
  '  -c, --continue       continue the last conversation in the folder (with -t: Opus writes a follow-up)',
  '  -r, --resume         pick a conversation to resume',
  '  -y, --yes            launch right away, no UI (a --task is then sent as you wrote it)',
  '      --dry-run        print the Claude Code command and exit',
  '  -v, --version        show the version',
  '  -h, --help           show this help',
].join('\n');

function parseArgs(argv) {
  const a = { path: null, model: null, effort: null, mode: null, session: null, yes: false, dryRun: false, style: null, codeMode: null, agents: null, task: null, minutes: null, auto: false, version: false, help: false, command: null, errors: [] };
  // "audit", "map", "check" and "update" are commands; use ./audit for a folder with that name.
  if (['audit', 'map', 'check', 'update'].includes(argv[0])) { a.command = argv[0]; argv = argv.slice(1); }
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const next = () => { const v = argv[++i]; if (v === undefined) a.errors.push(x + ' needs a value'); return v; };
    switch (x) {
      case '-h': case '--help': a.help = true; break;
      case '-v': case '--version': a.version = true; break;
      case '-m': case '--model': { const v = next(); a.model = resolveModel(v); if (v && !a.model) a.errors.push('Unknown model: ' + v); break; }
      case '-e': case '--effort': { const v = next(); if (v && !EFFORT_VALUES.includes(v)) a.errors.push('Effort must be one of: ' + EFFORT_VALUES.join(', ')); else a.effort = v; break; }
      case '--agents': { const v = next(); if (v === undefined) break; try { P.parseAgents(v); a.agents = v; } catch (e) { a.errors.push('--agents: ' + e.message); } break; }
      case '--mode': { const v = next(); if (v && !MODE_VALUES.includes(v)) a.errors.push('Mode must be interactive or autonomous'); else a.mode = v; break; }
      case '--style': { const v = next(); if (v && !STYLE_VALUES.includes(v)) a.errors.push('Style must be one of: ' + STYLE_VALUES.join(', ')); else a.style = v; break; }
      case '--code': { const v = next(); if (v && !CODE_VALUES.includes(v)) a.errors.push('Code mode must be auto, on or off'); else a.codeMode = v; break; }
      case '-t': case '--task': a.task = next(); break;
      case '--time': { const v = next(); if (v === undefined) break; a.minutes = B.parseMinutes(v); if (a.minutes === null) a.errors.push('--time must be a time such as 45m, 2h or none (at most 24h)'); break; }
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
  if (a.minutes && (a.yes || a.dryRun) && !a.task) a.errors.push('--time needs a --task, because the deadline is part of the first message');
  if (a.auto && a.session) a.errors.push('--auto starts a new conversation, so it does not work with --continue or --resume');
  return a;
}

// ---------------------------------------------------------------- runtime
function dataDir() {
  return path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'Better Claude');
}

// Claude Code has ended: the map follows what the session changed.
function afterSession(core, project) {
  if (core.mapAfterSession(project)) console.log(C.claude('\u25c6 better-claude') + C.gray('  Opus updates the project map in the background. You can close this window.'));
}

function commandLine(spec) {
  const q = (a) => (/[\s"]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a);
  return ['claude', ...spec.args].map(q).join(' ');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return; }
  if (args.version) { console.log(require('../package.json').version); return; }
  if (args.errors.length) { console.error(args.errors.join('\n') + '\n\nRun "bcc --help" for options.'); process.exitCode = 2; return; }

  if (args.command === 'update') {
    updater.update().then((u) => {
      console.log(u.status === 'current' ? 'You have the newest version, ' + u.version + '.' : u.status === 'updated' ? 'Updated to ' + u.version + '.' : 'Version ' + u.version + ' is out, but not installed: ' + u.why + '.\nUpdate with: ' + u.how);
      if (u.status === 'available') process.exitCode = 1;
    }, (e) => { console.error('No update: ' + e.message); process.exitCode = 1; });
    return;
  }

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

  if (args.command === 'map') {
    const project = path.resolve(args.path || '.');
    if (!isDir(project)) { console.error('Not a folder: ' + project); process.exitCode = 1; return; }
    const show = (l) => { if (process.stderr.isTTY) process.stderr.write('\r' + E + 'K' + l); };
    try {
      const now = core.mapState(project);
      const call = now.status === 'fresh' ? { done: Promise.resolve(now) } : core.buildMap(project, ({ read, file }) => show(C.gray(trunc('Opus is reading the project \u00b7 ' + read + ' files \u00b7 ' + file, (process.stderr.columns || 100) - 1))));
      call.done.then((state) => {
        show('');
        const width = Math.min(process.stdout.columns || 110, 140);
        const lines = mapLines(null, state, width - 1);
        console.log((process.stdout.isTTY ? lines : lines.map(strip)).join('\n'));
      }, (e) => { show(''); console.error(e.message); process.exitCode = 1; });
    } catch (e) { console.error(e.message); process.exitCode = 1; }
    return;
  }

  if (args.command === 'check') {
    const project = path.resolve(args.path || '.');
    if (!isDir(project)) { console.error('Not a folder: ' + project); process.exitCode = 1; return; }
    const now = core.checksState(project);
    if (now.status !== 'on') { console.error('No checks are on for this project. Open it in bcc and type /check.'); process.exitCode = 1; return; }
    const call = core.runChecks(project);
    process.on('SIGINT', () => { call.cancel(); process.exit(130); });
    call.done.then((state) => {
      const on = state.checks.filter((c) => c.on);
      for (const c of on) console.log(c.changed ? '! ' + c.name + '  did not run: the script behind it changed (' + c.changed.name + '). Look at it in bcc with /check.' : (c.ok ? '\u2713 ' : '\u00d7 ') + c.name + '  ' + (c.ms / 1000).toFixed(1) + ' s  ' + c.run + (c.ok ? '' : '\n' + c.out));
      if (on.some((c) => !c.ok || c.changed)) process.exitCode = 1;
    }, (e) => { console.error(e.message); process.exitCode = 1; });
    return;
  }

  const build = (opts) => {
    const { spec } = core.buildLaunch(opts);
    return spec;
  };

  // Non-interactive paths: --dry-run and --yes.
  if (args.dryRun || args.yes) {
    const project = path.resolve(args.path || '.');
    if (!isDir(project)) { console.error('Not a folder: ' + project); process.exitCode = 1; return; }
    const known = st.projects.find((x) => norm(x.path) === norm(project));
    const modelKey = args.model || (known && known.model) || config.model || 'opus';
    const mode = args.mode || config.mode;
    const minutes = args.task ? args.minutes || 0 : 0;
    const opts = {
      project, model: modelKey, minutes, effort: args.effort || (config.effort || {})[modelKey] || 'auto', mode,
      style: args.style || config.style, codeMode: args.codeMode || config.codeMode, session: args.session || 'new',
      agents: args.agents ? P.parseAgents(args.agents, config.agents) : config.agents,
      prompt: minutes ? B.message({ prompt: args.task, minutes }, { mode }) : args.task || '',
    };
    if (!st.env.claude && !args.dryRun) { console.error('Claude Code was not found on PATH.'); process.exitCode = 1; return; }
    const spec = build(opts);
    if (args.dryRun) {
      console.log(commandLine(spec));
      console.log('# profile: ' + spec.promptFile + ' (~' + spec.promptTokens + ' tokens)');
      return;
    }
    core.rememberProject(project, modelKey, opts.session === 'new' ? opts.prompt : undefined, spec.sessionId);
    run(spec, () => afterSession(core, project));
    return;
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('bcc needs an interactive terminal. Use --yes or --dry-run in scripts.');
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

  // One repaint per batch of keys, so pasting a long text stays fast.
  let queued = false;
  const redraw = () => {
    if (queued || closed) return;
    queued = true;
    setImmediate(() => { queued = false; if (!closed) paint(renderFrame(S)); });
  };
  const S = createState({
    config, env: st.env, userEffort: st.userEffort, projects: st.projects, cwd: process.cwd(),
    version: st.version, userCodeMode: st.userCodeMode,
    actions: {
      save: (patch) => core.saveConfig(patch),
      projectContext: (p) => core.projectContext(p),
      createProject: (opts) => core.createProject(opts),
      exit: (code) => { teardown(); process.exit(code); },
      launch: (opts) => {
        let spec;
        try { spec = build(opts); } catch (e) { say(S, e.message, 'err'); return; }
        // Automatic picks a model for one task; that is not the project's usual model.
        // The first message stays the start of a follow-up, also after an earlier follow-up.
        core.rememberProject(opts.project, opts.auto ? undefined : opts.model, opts.session === 'new' ? opts.prompt || '' : undefined, spec.sessionId);
        teardown();
        run(spec, () => {
          stopChecks(S);
          if (S.mapJob) { S.mapJob.cancel(); S.mapJob = null; } // this process ends now, so a new one takes over
          afterSession(core, opts.project);
        });
      },
      assist: (input) => core.assist(input),
      redraw: () => redraw(),
      buildGraph: (dir, onLine) => core.buildGraph(dir, onLine),
      buildMap: (dir, onProgress, fresh) => core.buildMap(dir, onProgress, fresh),
      findChecks: (dir, onProgress) => core.findChecks(dir, onProgress),
      runChecks: (dir, onProgress, first) => core.runChecks(dir, onProgress, first),
      toggleCheck: (dir, index) => core.toggleCheck(dir, index),
      approveCheck: (dir, index, id) => core.approveCheck(dir, index, id),
      update: () => updater.update(),
      restart: () => { teardown(); spawn(process.execPath, [__filename, ...(S.project ? [S.project] : [])], { stdio: 'inherit' }).on('exit', (code) => process.exit(code || 0)); },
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
  if (args.agents) S.agents = P.parseAgents(args.agents, S.agents);
  const opened = (args.path || args.task || args.auto) && selectProject(S, path.resolve(args.path || '.'));
  if (args.model) setModel(S, args.model);
  if (args.style) setStyle(S, args.style);
  S.fixed = ['mode', 'style'].filter((k) => args[k]);
  if (args.effort) S.effort = { ...S.effort, [S.model]: args.effort };
  if (args.session === 'continue' && S.ctx && !S.ctx.sessions) say(S, 'This folder has no conversation to continue yet, so this starts a new one.');
  else if (args.session) S.session = args.session;
  S.minutes = args.minutes;
  if (opened) {
    if (args.model || args.style || args.task) { S.screen = 'launch'; focusLaunch(S); } // the model question is settled
    if (args.task || args.auto) openAsk(S, args.auto);
    if (args.task) { S.request = args.task.trim(); startAssist(S, {}); }
  }

  if (config.autoUpdate) checkUpdate(S);
  const clock = setInterval(() => { if (S.screen === 'busy' || S.mapJob || S.checkJob) redraw(); }, 250);
  clock.unref();
  out.write(E + '?25l' + E + '?2004h');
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
    out.write(E + '2J' + E + 'H');
    prevLines = 0;
    redraw();
  });
  process.on('exit', () => { stopChecks(S); if (S.mapJob) S.mapJob.cancel(); if (!closed) out.write('\r' + E + '?2004l' + E + '?25h'); });
}

module.exports = {
  createState, handleKey, renderFrame, renderHeader, parseArgs, resolveModel, projectItems, slashMatches,
  strip, vlen, trunc, wrapText, launchRows, promptOf, LAUNCH_ROWS, COMMANDS, checkUpdate,
};

if (require.main === module) main();
