'use strict';
/* global BCProfiles */
const P = BCProfiles;
// "bc" (the bridge to the main process) is a global set by preload.js.

const S = {
  config: null,
  env: {},
  userEffort: {},
  projects: [],
  selected: null,
  ctx: null,
  filter: '',
  view: 'launch',
  promptModel: null,
};

// ------------------------------------------------------------------ helpers
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (p) => (p || '').replace(/[\\/]+$/, '').toLowerCase();
const tok = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n || 0));

function shortPath(p) {
  if (!p) return '';
  const home = S.env.home || '';
  return home && p.toLowerCase().startsWith(home.toLowerCase()) ? '~' + p.slice(home.length) : p;
}

function rel(ms) {
  if (!ms) return '';
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  if (s < 86400 * 30) return Math.floor(s / 86400) + ' d ago';
  return new Date(ms).toLocaleDateString();
}

let saveTimer = null;
function save(patch, debounce = 0) {
  Object.assign(S.config, patch);
  clearTimeout(saveTimer);
  const run = () => bc.saveConfig(patch).catch((e) => toast('Could not save settings', e.message, true));
  if (debounce) saveTimer = setTimeout(run, debounce); else run();
}

function toast(title, body, error = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' error' : '');
  el.innerHTML = '<b>' + esc(title) + '</b>' + (body ? '<span class="muted">' + esc(body) + '</span>' : '');
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), error ? 7000 : 3800);
}

const ICON = {
  check: '<svg viewBox="0 0 12 12"><path d="m2.5 6.2 2.3 2.3 4.7-5"/></svg>',
  play: '<svg viewBox="0 0 20 20"><path d="M6.5 4.5v11l9-5.5z" fill="currentColor"/></svg>',
  pin: '<svg viewBox="0 0 20 20"><path d="m12 3 5 5-3 1-3 3 .5 3.5-1.5 1.5-3-3L3 17m4-4-3-3L5.5 8.5 9 9l3-3z"/></svg>',
  x: '<svg viewBox="0 0 20 20"><path d="m5 5 10 10M15 5 5 15"/></svg>',
  folder: '<svg viewBox="0 0 20 20"><path d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h3.6l1.8 2h6.6a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5z"/></svg>',
  branch: '<svg viewBox="0 0 20 20"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="15" r="2"/><circle cx="14" cy="7" r="2"/><path d="M6 7v6M14 9c0 3-4 2.5-7 5"/></svg>',
  clock: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><path d="M10 6v4l2.5 2"/></svg>',
  layers: '<svg viewBox="0 0 20 20"><path d="m10 3 7 4-7 4-7-4zM3 11l7 4 7-4"/></svg>',
  doc: '<svg viewBox="0 0 20 20"><path d="M5.5 2.5h6l3 3v12h-9zM11.5 2.5v3h3M8 10h4.5M8 13h4.5"/></svg>',
  chev: '<svg viewBox="0 0 20 20" class="chev"><path d="m8 5 5 5-5 5"/></svg>',
  copy: '<svg viewBox="0 0 20 20"><rect x="7" y="7" width="9.5" height="9.5" rx="1.5"/><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7"/></svg>',
  warn: '<svg viewBox="0 0 20 20"><path d="M10 3 2.5 16.5h15zM10 8.5v3.5M10 14.5v.01"/></svg>',
  terminal: '<svg viewBox="0 0 20 20"><rect x="2.5" y="3.5" width="15" height="13" rx="2"/><path d="m6 8 2.5 2L6 12M10.5 12.5H14"/></svg>',
};
const GLYPH = {
  fable: '<svg viewBox="0 0 20 20"><path d="M10 2.5c.6 3.9 3.6 6.9 7.5 7.5-3.9.6-6.9 3.6-7.5 7.5-.6-3.9-3.6-6.9-7.5-7.5 3.9-.6 6.9-3.6 7.5-7.5z"/></svg>',
  opus: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><circle cx="10" cy="10" r="3"/></svg>',
  sonnet: '<svg viewBox="0 0 20 20"><path d="M2.5 8c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3.5-2.5 5 0M2.5 13c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3.5-2.5 5 0"/></svg>',
  haiku: '<svg viewBox="0 0 20 20"><path d="M4 16c0-7 4-11 12-12-1 8-5 12-12 12zM4 16l7-7"/></svg>',
};

const model = (key) => P.MODELS.find((m) => m.key === key) || P.MODELS[1];
const effortFor = (key) => (S.config.effort || {})[key] || 'auto';
const overridesFor = (key) => (S.config.overrides || {})[key] || {};

// What the Launch view uses: what Sonnet set for this session (S.plan), otherwise the user's own
// settings. Sonnet sets the mode, style and blocks; with Automatic (S.auto) also the rest.
const TUNED = ['mode', 'style', 'overrides'];
const autoPlan = () => !!(S.plan && S.auto);
const fromPlan = (name) => !!S.plan && (S.auto || TUNED.includes(name));
const pick = (name) => (fromPlan(name) ? S.plan[name] : S.config[name]);
const currentModel = () => model(pick('model'));
const currentStyle = () => P.styleFor(currentModel().key, pick('style'));
const currentEffort = () => (autoPlan() ? S.plan.effort : effortFor(currentModel().key));
const currentOverrides = () => (S.plan ? S.plan.overrides : overridesFor(currentModel().key));
const currentPrompt = () => (S.plan ? (S.plan.ownWords ? S.plan.request : S.plan.prompt) : '');
// Changes by hand are saved, except to what Sonnet set for this session.
function setOption(patch) {
  const own = {};
  for (const [k, v] of Object.entries(patch)) (fromPlan(k) ? S.plan : own)[k] = v;
  if (Object.keys(own).length) save(own);
}

function composed(key, { mode = S.config.mode, style = S.config.style, overrides = overridesFor(key), sources = S.plan ? S.plan.sources : undefined } = {}) {
  return P.composePrompt({
    modelKey: key,
    mode,
    style,
    overrides,
    sources,
    custom: (S.config.custom || {})[key] || '',
    globalCustom: S.config.globalCustom || '',
  });
}

function setAccent(hex) {
  document.documentElement.style.setProperty('--accent', hex);
  document.documentElement.style.setProperty('--accent-soft', hex + '24');
}

// ------------------------------------------------------------------ boot
async function boot() {
  const st = await bc.getState();
  S.config = st.config;
  S.env = st.env;
  S.userEffort = st.userEffort;
  S.userCodeMode = st.userCodeMode;
  S.projects = st.projects;
  resetTask();
  S.dataDir = st.dataDir;
  S.promptModel = S.config.model;
  setAccent(currentModel().accent);
  bindGlobal();
  renderSidebar();
  if (st.openPath) await selectProject(st.openPath);
  else renderMain();
  bc.onOpenPath((p) => { showView('launch'); selectProject(p); });
  if (!S.env.claude) toast('Claude Code not found', 'Install Claude Code and make sure "claude" works in a terminal, then restart.', true);
}

function bindGlobal() {
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-view]');
    if (b) showView(b.dataset.view);
  });
  $('#btn-open').addEventListener('click', openFolder);
  $('#btn-new').addEventListener('click', newProjectModal);
  $('#search').addEventListener('input', (e) => { S.filter = e.target.value; renderSidebar(); });
  $('#search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = filteredProjects()[0];
      if (first) selectProject(first.path);
    }
    if (e.key === 'Escape') { e.target.value = ''; S.filter = ''; renderSidebar(); e.target.blur(); }
  });

  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
    if (e.ctrlKey && e.key === 'Enter' && S.view === 'launch') {
      e.preventDefault();
      const at = document.activeElement && document.activeElement.id;
      if (at === 'task-text') runAssist(); else if (at === 'plan-change') changePlan(); else doLaunch();
    }
    else if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); showView('launch'); $('#search').focus(); $('#search').select(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); openFolder(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newProjectModal(); }
    else if (e.key === 'Escape') closeModal();
    else if (!typing && !e.ctrlKey && !e.altKey && /^[1-4]$/.test(e.key) && S.view === 'launch' && S.selected) {
      pickModel(P.MODELS[Number(e.key) - 1].key);
    }
  });

  // Drag a folder onto the window to open it.
  let depth = 0;
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) document.body.classList.remove('dragging'); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dragging');
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    const p = bc.pathForFile(f);
    if (p) { showView('launch'); await selectProject(p, true); }
  });
}
const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');

function showView(v) {
  S.view = v;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
  document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === 'view-' + v));
  if (v === 'prompts') renderPrompts();
  if (v === 'settings') renderSettings();
  if (v === 'launch') renderMain();
}

// ------------------------------------------------------------------ projects
function filteredProjects() {
  const q = S.filter.trim().toLowerCase();
  if (!q) return S.projects;
  return S.projects.filter((p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q));
}

function renderSidebar() {
  const list = filteredProjects();
  const pinned = list.filter((p) => p.pinned);
  const rest = list.filter((p) => !p.pinned);
  const item = (p) => {
    const m = p.model ? model(p.model) : null;
    const when = rel(Math.max(p.lastOpened || 0, p.lastActive || 0));
    const glyphStyle = m ? 'style="color:' + m.accent + ';background:' + m.accent + '1f"' : '';
    return '<div class="project' + (norm(p.path) === norm(S.selected) ? ' selected' : '') + (p.exists ? '' : ' missing') + '" data-path="' + esc(p.path) + '" title="' + esc(p.path) + '">' +
      '<div class="project-glyph" ' + glyphStyle + '>' + esc((p.name[0] || '?').toUpperCase()) + '</div>' +
      '<div class="project-text"><div class="project-name">' + esc(p.name) + '</div>' +
      '<div class="project-meta">' + (m ? '<span class="dot" style="background:' + m.accent + '"></span>' + esc(m.name) + ' · ' : '') + esc(when || shortPath(p.path)) + '</div></div>' +
      '<div class="project-actions">' +
      '<button class="icon-btn' + (p.pinned ? ' on' : '') + '" data-act="pin" title="' + (p.pinned ? 'Unpin' : 'Pin to top') + '">' + ICON.pin + '</button>' +
      (p.source === 'app' ? '<button class="icon-btn" data-act="forget" title="Remove from recent">' + ICON.x + '</button>' : '') +
      '<button class="icon-btn" data-act="quick" title="Launch now with ' + esc((m || currentModel()).name) + '">' + ICON.play + '</button>' +
      '</div></div>';
  };
  let html = '';
  if (pinned.length) html += '<div class="list-label">Pinned</div>' + pinned.map(item).join('');
  if (rest.length) html += '<div class="list-label">' + (S.filter ? 'Matches' : 'Recent') + '</div>' + rest.map(item).join('');
  if (!list.length) html = '<div class="list-label">' + (S.filter ? 'No matches' : 'No projects yet') + '</div>';
  const el = $('#project-list');
  el.innerHTML = html;
  el.onclick = async (e) => {
    const row = e.target.closest('.project');
    if (!row) return;
    const p = row.dataset.path;
    const act = e.target.closest('[data-act]');
    if (act) {
      e.stopPropagation();
      const pr = S.projects.find((x) => norm(x.path) === norm(p));
      if (act.dataset.act === 'pin') { S.projects = await bc.pinProject(p, !(pr && pr.pinned)); renderSidebar(); }
      if (act.dataset.act === 'forget') { S.projects = await bc.forgetProject(p); renderSidebar(); }
      if (act.dataset.act === 'quick') { await selectProject(p); doLaunch(); }
      return;
    }
    selectProject(p);
  };
  el.ondblclick = async (e) => {
    const row = e.target.closest('.project');
    if (row && !e.target.closest('[data-act]')) { await selectProject(row.dataset.path); doLaunch(); }
  };
  $('#sidebar-foot').innerHTML = S.env.claude
    ? ICON.terminal + '<span>' + esc(S.env.claudeVersion || 'Claude Code') + '</span>'
    : '<span style="color:var(--danger)">' + ICON.warn + ' Claude Code not found on PATH</span>';
}

async function selectProject(p, resolve = false) {
  const ctx = await bc.projectContext(p);
  if (resolve && ctx.exists && ctx.path) p = ctx.path;
  if (norm(ctx.path || p) !== norm(S.selected)) resetTask();
  S.selected = ctx.path || p;
  S.ctx = ctx;
  const known = S.projects.find((x) => norm(x.path) === norm(S.selected));
  if (known && known.model) S.config.model = known.model;
  if (!known && ctx.exists) {
    S.projects.unshift({ path: S.selected, name: ctx.name, exists: true, sessions: ctx.sessions, lastActive: ctx.lastActive, source: 'new' });
  }
  setAccent(currentModel().accent);
  renderSidebar();
  renderMain();
  const row = document.querySelector('.project.selected');
  if (row) row.scrollIntoView({ block: 'nearest' });
}

async function openFolder() {
  const p = await bc.pickFolder({ title: 'Open a project folder' });
  if (p) { showView('launch'); await selectProject(p); }
}

// ------------------------------------------------------------------ audit and code graph
const ipcError = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

async function openAudit(project) {
  try { toast(await bc.openAudit(project || null), 'Opened in a terminal window.'); }
  catch (e) { toast('Could not start the audit', ipcError(e), true); }
}

async function buildGraph(project) {
  if (S.graphing) return;
  S.graphing = project;
  renderMain();
  try {
    const g = await bc.buildGraph(project);
    if (S.selected === project && S.ctx) S.ctx.graph = { builtAt: g.builtAt };
    toast('Code graph ready', (g.summary || '') + ' New sessions in this project can query it.');
  } catch (e) { toast('Could not build the code graph', ipcError(e), true); }
  S.graphing = null;
  renderMain();
}
function codebaseRow(ctx) {
  const st = ctx.stats || { files: 0 };
  if (!ctx.graph && !(st.large && S.env.graphify)) return '';
  const count = st.files.toLocaleString('en-US') + (st.truncated ? '+' : '') + ' source files';
  const busy = S.graphing === S.selected;
  return '<div class="codebase"><div class="set-text"><b>' + (st.large ? 'Large project' : 'Code graph') + '</b> <span class="muted">' + count +
    (ctx.graph ? ' \u00b7 graph from ' + esc(rel(ctx.graph.builtAt)) : ' \u00b7 a code graph lets Claude look up callers and definitions instead of searching') + '</span></div>' +
    (S.env.graphify ? '<button class="btn" id="graph-btn"' + (S.graphing ? ' disabled' : '') + '>' + (busy ? 'Mapping\u2026' : ctx.graph ? 'Refresh' : 'Build graph') + '</button>' : '') + '</div>';
}

// ------------------------------------------------------------------ assistant
// S.task: { phase: 'write' | 'busy' | 'quiz', text, questions, answers, guess, started }
const DECIDE = 'Decide for me';
function resetTask() {
  if (S.task && S.task.phase === 'busy') bc.cancelAssist();
  S.task = { phase: 'write', text: '', open: false };
  S.plan = null;
  S.auto = false;
}

// Turns Automatic on or off. What was written stays.
function setAuto(on) {
  const text = S.task.text;
  resetTask();
  S.auto = on;
  S.task.text = text;
  S.task.open = on;
  setAccent(currentModel().accent);
  renderMain();
  if (on && $('#task-text')) $('#task-text').focus();
}

// The user's own setup, which Sonnet starts from when they chose the model.
function ownSetup() {
  const { model: key, mode, style } = S.config;
  return { model: key, mode, style: P.styleFor(key, style), overrides: overridesFor(key), fixed: [] };
}

async function runAssist(input = {}) {
  const task = S.task;
  if (!task.text.trim()) { $('#task-text').focus(); return; }
  const back = S.plan ? 'plan' : 'write';
  task.phase = 'busy';
  task.started = Date.now();
  task.change = input.change || '';
  renderMain();
  try {
    const { questions, plan } = await bc.assist({ project: S.selected, request: task.text, ...(S.auto ? {} : { own: ownSetup() }), ...input });
    if (S.task !== task || task.phase !== 'busy') return;
    if (questions.length) Object.assign(task, { phase: 'quiz', questions, answers: questions.map(() => ''), guess: plan });
    else usePlan(plan);
  } catch (e) {
    if (S.task !== task || task.phase !== 'busy') return; // cancelled or another project
    task.phase = back;
    toast('Sonnet did not finish', ipcError(e), true);
  }
  renderMain();
}

function usePlan(plan) {
  S.plan = { ...plan, request: S.task.text.trim(), ownWords: false };
  S.task.phase = 'plan';
  setAccent(currentModel().accent);
}

function changePlan() {
  const change = $('#plan-change').value.trim();
  if (!change) return;
  const on = [], off = [];
  for (const [id, v] of Object.entries(S.plan.overrides)) (v ? on : off).push(id);
  runAssist({ change, current: { prompt: currentPrompt(), model: currentModel().key, effort: currentEffort() === 'auto' ? 'medium' : currentEffort(), mode: pick('mode'), style: currentStyle(), code_mode: pick('codeMode'), blocks_on: on, blocks_off: off, ...(typeof S.plan.sources === 'string' ? { sources: S.plan.sources } : {}) } });
}

function taskCard() {
  const t = S.task;
  const spark = GLYPH.haiku;
  if (t.phase === 'busy') {
    return '<div class="card task"><div class="task-busy"><span class="spinner"></span><div class="set-text"><b>' + (t.change ? 'Sonnet is changing the setup' : S.auto ? 'Sonnet is choosing the setup' : 'Sonnet is tuning the prompt and profile') + '</b> <span class="faint" id="task-secs"></span>' +
      '<div class="muted task-quote">' + esc(t.change || t.text) + '</div></div><button class="btn" id="task-cancel">Cancel</button></div></div>';
  }
  if (t.phase === 'quiz') {
    return '<div class="card task"><div class="card-head"><div class="card-title">' + spark + 'One thing to know first</div></div>' +
      t.questions.map((q, i) => '<div class="quiz"><div class="quiz-q">' + esc(q.question) + '</div><div class="quiz-opts">' +
        [...q.options, DECIDE].map((o) => '<button class="opt' + (t.answers[i] === o ? ' on' : '') + '" data-q="' + i + '" data-a="' + esc(o) + '">' + esc(o) + '</button>').join('') +
        '<input class="input" data-own="' + i + '" placeholder="Or your own answer" value="' + esc(t.answers[i] && ![...q.options, DECIDE].includes(t.answers[i]) ? t.answers[i] : '') + '"></div></div>').join('') +
      '<div class="task-actions"><button class="btn" id="quiz-back">Back</button><div style="flex:1"></div><button class="btn btn-primary" id="quiz-go">Continue</button></div></div>';
  }
  if (t.phase === 'plan') {
    const p = S.plan;
    const m = currentModel();
    const style = currentStyle();
    const codeMode = pick('codeMode');
    const mods = P.modulesFor(m.key);
    const isOn = (b) => P.isEnabled(b, m.key, p.mode, p.overrides, style);
    const standard = (b) => P.defaultOn(b, m.key, p.mode, style);
    const chip = (text) => '<span class="chip">' + text + '</span>';
    // With your own model, a style or mode that Sonnet changed says what yours is.
    const yours = (now, own) => esc(now) + (S.auto || now === own ? '' : ' <span class="faint">yours: ' + esc(own) + '</span>');
    const setup = chip('<span class="dot" style="background:' + m.accent + '"></span>' + esc(m.name)) + chip('effort ' + esc(currentEffort())) +
      chip(yours(P.STYLES[style].label, P.STYLES[P.styleFor(m.key, S.config.style)].label)) + chip(yours(p.mode, S.config.mode)) +
      chip('code mode ' + (codeMode === 'auto' ? 'auto (' + (S.userCodeMode === 'on' ? 'on' : 'off') + ')' : codeMode));
    const names = mods.filter(isOn).map((b) => esc(b.title) + (standard(b) ? '' : ' (added)')).concat(mods.filter((b) => standard(b) && !isOn(b)).map((b) => esc(b.title) + ' (off)')).join(' \u00b7 ');
    return '<div class="card task planned"><div class="card-head"><div class="card-title">' + spark + 'Ready to start</div><button class="link" id="plan-drop">Start over</button></div>' +
      '<textarea class="input" id="plan-prompt" spellcheck="false">' + esc(currentPrompt()) + '</textarea>' +
      '<div class="chips">' + setup + '</div>' +
      '<div class="task-why"><b>Profile</b> <span class="muted">' + names + '</span></div>' +
      (style === 'research' ? '<div class="task-why"><b>Explores</b> <span class="muted">' + esc((typeof p.sources === 'string' ? p.sources : P.DEFAULT_SOURCES) || 'nothing in the project') + (mods.some((b) => /-search$/.test(b.id) && isOn(b)) ? ' \u00b7 and current sources on the web' : '') + '</span></div>' : '') +
      (p.reason ? '<div class="task-why"><b>Why</b> <span class="muted">' + esc(p.reason) + '</span></div>' : '') +
      '<div class="task-actions"><input class="input" id="plan-change" placeholder="Change something, for example: ' + (S.auto ? 'use xhigh' : 'normal style') + ', shorter prompt, add dark mode"><button class="btn" id="plan-apply">Change</button>' +
      '<button class="btn" id="plan-words">' + (p.ownWords ? 'Use Sonnet\'s prompt' : 'Use my own words') + '</button></div></div>';
  }
  if (!S.auto && !t.open) return '<button class="link task-open" id="task-open">Write the task here</button> <span class="faint" style="font-size:12.5px">optional, Sonnet writes a clear prompt and tunes the profile for it</span>';
  return '<div class="card task"><div class="card-head"><div class="card-title">' + spark + 'What do you want to do?</div>' + (S.auto ? '' : '<button class="link" id="task-close">Close</button>') + '</div>' +
    '<textarea class="input" id="task-text" placeholder="Write it in your own words, for example: fix the login button, it does nothing when i click it">' + esc(t.text) + '</textarea>' +
    '<div class="task-actions"><span class="muted" style="flex:1;font-size:12.5px">' + (S.auto ? 'Sonnet 5.5 picks the model, effort and profile, and writes a clear prompt. You see everything before it starts.' : 'Sonnet 5.5 writes a clear prompt and tunes the profile for it. Your model and effort stay.') + '</span>' +
    '<button class="btn btn-primary" id="task-go"' + (S.env.claude ? '' : ' disabled') + '>Set it up<kbd>Ctrl \u21b5</kbd></button></div></div>';
}

function bindTask() {
  const t = S.task;
  const on = (id, event, fn) => { const el = $('#' + id); if (el) el[event] = fn; };
  on('task-text', 'oninput', (e) => { t.text = e.target.value; });
  on('task-go', 'onclick', () => runAssist());
  on('task-open', 'onclick', () => { t.open = true; renderMain(); $('#task-text').focus(); });
  on('task-close', 'onclick', () => { t.open = false; renderMain(); });
  on('task-cancel', 'onclick', () => { bc.cancelAssist(); t.phase = S.plan ? 'plan' : 'write'; renderMain(); });
  on('quiz-back', 'onclick', () => { t.phase = 'write'; renderMain(); });
  on('quiz-go', 'onclick', () => {
    const answers = t.questions.map((q, i) => ({ question: q.question, answer: t.answers[i] || DECIDE }));
    if (answers.every((a) => a.answer === DECIDE)) { usePlan(t.guess); renderMain(); } else runAssist({ answers });
  });
  document.querySelectorAll('[data-q]').forEach((b) => { b.onclick = () => { t.answers[b.dataset.q] = b.dataset.a; renderMain(); }; });
  document.querySelectorAll('[data-own]').forEach((el) => {
    el.oninput = () => {
      t.answers[el.dataset.own] = el.value.trim();
      document.querySelectorAll('[data-q="' + el.dataset.own + '"]').forEach((b) => b.classList.remove('on'));
    };
  });
  on('plan-prompt', 'oninput', (e) => { if (S.plan.ownWords) S.plan.request = e.target.value; else S.plan.prompt = e.target.value; });
  on('plan-drop', 'onclick', () => { S.plan = null; t.phase = 'write'; setAccent(currentModel().accent); renderMain(); });
  on('plan-words', 'onclick', () => { S.plan.ownWords = !S.plan.ownWords; renderMain(); });
  on('plan-apply', 'onclick', changePlan);
  on('plan-change', 'onkeydown', (e) => { if (e.key === 'Enter' && !e.ctrlKey) changePlan(); });
  for (const id of ['task-text', 'plan-prompt']) { const el = $('#' + id); if (el) { const fit = () => { el.style.height = 'auto'; el.style.height = Math.min(260, el.scrollHeight + 2) + 'px'; }; el.addEventListener('input', fit); fit(); } }
}
setInterval(() => { const el = $('#task-secs'); if (el) el.textContent = Math.floor((Date.now() - S.task.started) / 1000) + ' s, usually 10 to 20'; }, 500);

// ------------------------------------------------------------------ main panel
function renderMain() {
  const main = $('#launch-main');
  if (!S.selected) {
    main.innerHTML = '<div class="empty"><div>' +
      '<div class="empty-art"><img src="../../assets/icon.png" alt=""></div>' +
      '<h2>Pick a project to start</h2>' +
      '<p>Choose one on the left, open any folder, or create a new one. You can also drop a folder onto this window.</p>' +
      '<div class="row"><button class="btn" id="e-open">' + ICON.folder + 'Open folder</button><button class="btn btn-primary" id="e-new">New project</button></div>' +
      '</div></div>';
    $('#e-open').onclick = openFolder;
    $('#e-new').onclick = newProjectModal;
    return;
  }
  const ctx = S.ctx || {};
  const m = currentModel();
  const eff = currentEffort();
  const mode = pick('mode');
  const style = currentStyle();
  const codeMode = pick('codeMode');
  const prompt = composed(m.key, { mode, style, overrides: currentOverrides() });
  const promptTokens = P.estimateTokens(prompt);
  const enabled = P.modulesFor(m.key).filter((x) => P.isEnabled(x, m.key, mode, currentOverrides(), style));
  const custom = ((S.config.custom || {})[m.key] || '').trim() || (S.config.globalCustom || '').trim();
  const pinned = (S.projects.find((x) => norm(x.path) === norm(S.selected)) || {}).pinned;

  const chips = [];
  if (!ctx.exists) chips.push('<span class="chip warn">' + ICON.warn + 'Folder not found</span>');
  if (ctx.branch) chips.push('<span class="chip">' + ICON.branch + esc(ctx.branch) + '</span>');
  if (ctx.sessions) chips.push('<span class="chip">' + ICON.clock + ctx.sessions + ' Claude session' + (ctx.sessions === 1 ? '' : 's') + (ctx.lastActive ? ' · last ' + rel(ctx.lastActive) : '') + '</span>');
  else if (ctx.exists) chips.push('<span class="chip">' + ICON.clock + 'No Claude sessions yet</span>');
  if (ctx.mcpServers && ctx.mcpServers.length) chips.push('<span class="chip">' + ICON.layers + ctx.mcpServers.length + ' MCP server' + (ctx.mcpServers.length === 1 ? '' : 's') + '</span>');
  if (ctx.skills) chips.push('<span class="chip">' + ctx.skills + ' skill' + (ctx.skills === 1 ? '' : 's') + '</span>');
  if (ctx.agents) chips.push('<span class="chip">' + ctx.agents + ' agent' + (ctx.agents === 1 ? '' : 's') + '</span>');
  if (ctx.commands) chips.push('<span class="chip">' + ctx.commands + ' command' + (ctx.commands === 1 ? '' : 's') + '</span>');

  const choosing = S.auto && !S.plan; // Automatic, and Sonnet has not picked anything yet
  const modelCards = P.MODELS.map((x, i) =>
    '<button class="model' + (x.key === m.key && !choosing ? ' selected' : '') + '" data-model="' + x.key + '" style="--m:' + x.accent + '" title="Press ' + (i + 1) + '">' +
    '<div class="model-top"><div class="model-glyph">' + GLYPH[x.key] + '</div><div class="model-check">' + ICON.check + '</div></div>' +
    '<div class="model-name">' + esc(x.name) + '</div>' +
    '<div class="model-tag">' + esc(x.tagline) + '</div>' +
    '<div class="model-id">' + esc(x.id) + '</div></button>').join('');

  const effortBtns = ['auto', ...P.EFFORTS].map((e) => {
    const label = e === 'auto' ? 'Auto · ' + (S.userEffort[m.key] || 'medium') : e;
    const star = e === P.suggestedEffort(m.key, mode, style) ? '<span class="star" title="Recommended by Anthropic\'s guide for this model">★</span>' : '';
    return '<button data-effort="' + e + '" class="' + (eff === e ? 'active' : '') + '">' + esc(label) + star + '</button>';
  }).join('');
  const modeBtns = Object.entries(P.MODES).map(([k, v]) => '<button data-mode="' + k + '" class="' + (mode === k ? 'active' : '') + '" title="' + esc(v.hint) + '">' + esc(v.label) + '</button>').join('');
  const styleBtns = Object.entries(P.STYLES).map(([k, v]) => '<button data-style="' + k + '" class="' + (style === k ? 'active' : '') + '" title="' + esc(v.hint) + '">' + esc(v.label) + '</button>').join('');
  const codeBtns = [['auto', 'Auto \u00b7 ' + (S.userCodeMode === 'on' ? 'on' : 'off')], ['on', 'On'], ['off', 'Off']].map(([k, l]) => '<button data-code="' + k + '" class="' + (codeMode === k ? 'active' : '') + '">' + l + '</button>').join('');
  const codeHint = codeMode === 'on' && S.userCodeMode === 'off' ? 'A 0 in your Claude Code settings keeps it off.'
    : 'Experimental. Claude runs many tool calls from one script. Such a conversation resumes only with code mode on.';
  const sess = S.plan ? 'new' : S.config.session || 'new';
  const sessBtns = [['new', 'New'], ['continue', 'Continue last'], ['resume', 'Pick…']].map(([k, l]) =>
    '<button data-session="' + k + '" class="' + (sess === k ? 'active' : '') + '"' + (k !== 'new' && (!ctx.sessions || S.plan) ? ' disabled style="opacity:.4"' : '') + '>' + l + '</button>').join('');

  const effortHint = eff === 'auto'
    ? 'Auto passes no flag, so Claude Code uses your own setting (' + esc(S.userEffort[m.key] || 'medium') + '). ★ = Anthropic\'s suggested start for ' + esc(m.name) + (m.key === 'fable' ? (style === 'research' ? ' for research' : ' in ' + esc(mode) + ' mode') : '') + ': ' + esc(P.suggestedEffort(m.key, mode, style)) + '.'
    : 'Applies to this session only. ★ = Anthropic\'s suggested start for ' + esc(m.name) + '.';
  const sessHint = sess === 'new' ? 'A fresh conversation gets the profile below.'
    : 'A resumed conversation keeps the system prompt it started with; the new profile applies after the next compaction.';

  const blocks = enabled.map((x) => '<div class="block-item' + (x.models.length > 1 ? ' general' : '') + '"><span class="dot"></span>' + esc(x.title) + '</div>').join('') +
    (custom ? '<div class="block-item"><span class="dot" style="background:var(--text-2)"></span>Your custom instructions</div>' : '');
  const tips = m.tips.map((t) => '<li>' + esc(t) + '</li>').join('');

  const mem = ctx.memory || [];
  const memRows = mem.map((f) => '<div class="ctx-row"><span class="ctx-scope">' + esc(f.scope) + '</span><span class="ctx-file" title="' + esc(f.path) + '">&lrm;' + esc(shortPath(f.path)) + '</span><span class="ctx-tok">~' + tok(f.tokens) + '</span></div>').join('');
  const memTok = ctx.memoryTokens || 0;
  const total = memTok + promptTokens;
  const memPct = total ? (memTok / total) * 100 : 0;

  main.innerHTML =
    '<div class="main-inner">' +
      '<div class="proj-head"><div style="flex:1;min-width:0">' +
        '<h1>' + esc(ctx.name || S.selected) + '</h1>' +
        '<div class="proj-path" id="proj-path" title="Show in Explorer">' + esc(S.selected) + '</div>' +
        '<div class="chips">' + chips.join('') + '</div>' +
      '</div><div style="display:flex;gap:6px">' +
        '<button class="icon-btn' + (pinned ? ' on' : '') + '" id="pin-cur" title="' + (pinned ? 'Unpin' : 'Pin to top') + '">' + ICON.pin + '</button>' +
        '<button class="icon-btn" id="open-cur" title="Show in Explorer">' + ICON.folder + '</button>' +
      '</div></div>' +

      '<div class="section"><div class="section-head"><span class="section-title">Model</span><span class="section-note">Keys 1–4 switch models</span></div>' +
        '<div class="models" id="models">' + modelCards + '</div>' +
        '<button class="auto-choice' + (S.auto ? ' on' : '') + '" id="auto-choice" aria-pressed="' + S.auto + '">' + GLYPH.haiku + '<b>Automatic</b><span class="muted">Say what you want. Sonnet picks the model, effort and profile.</span><span class="model-check">' + ICON.check + '</span></button></div>' +

      '<div class="section">' + taskCard() + '</div>' +
      (choosing ? '' :

      '<div class="section controls">' +
        '<div><div class="control-label">Effort</div><div class="seg" id="seg-effort">' + effortBtns + '</div><div class="hint">' + effortHint + '</div></div>' +
        '<div><div class="control-label">Mode</div><div class="seg" id="seg-mode">' + modeBtns + '</div><div class="hint">' + esc(P.MODES[mode].hint) + '</div></div>' +
        '<div><div class="control-label">Style</div><div class="seg" id="seg-style">' + styleBtns + '</div><div class="hint">' + esc(P.STYLES[style].hint) + '</div></div>' +
        '<div><div class="control-label">Code mode</div><div class="seg" id="seg-code">' + codeBtns + '</div><div class="hint">' + codeHint + '</div></div>' +
        '<div><div class="control-label">Conversation</div><div class="seg" id="seg-session">' + sessBtns + '</div><div class="hint">' + sessHint + '</div></div>' +
      '</div>' +

      '<div class="grid-2">' +
        '<div class="card"><div class="card-head"><div class="card-title">' + GLYPH[m.key] + 'Optimized for ' + esc(m.name) + '</div>' +
          '<button class="link" id="customize">Customize</button></div>' +
          '<div class="muted" style="font-size:12.5px;margin-bottom:10px">' + enabled.length + ' blocks appended to Claude Code\'s system prompt · ~' + tok(promptTokens) + ' tokens · ' + esc(P.MODES[mode].label.toLowerCase()) + ' mode' + (style === 'normal' ? '' : ' \u00b7 ' + esc(P.STYLES[style].label.toLowerCase().replace('fable', 'Fable').replace('opus', 'Opus'))) + '</div>' +
          '<div class="block-list">' + (blocks || '<span class="faint">Nothing appended.</span>') + '</div>' +
          '<ul class="tips">' + tips + '</ul>' +
          '<div style="margin-top:10px;font-size:12px"><a class="link" data-href="' + esc(m.guide) + '">Anthropic\'s prompting guide for ' + esc(m.name) + ' ↗</a></div>' +
        '</div>' +
        '<div class="card"><div class="card-head"><div class="card-title">' + ICON.doc + 'Context at startup</div><span class="faint" style="font-size:12px">estimated</span></div>' +
          (memRows || '<div class="faint" style="font-size:12.5px;padding:4px 0 8px">No CLAUDE.md memory files for this folder.</div>') +
          '<div class="ctx-row"><span class="ctx-scope" style="color:var(--accent)">Profile</span><span class="ctx-file" style="direction:ltr">' + esc(m.name) + ' profile (appended)</span><span class="ctx-tok">~' + tok(promptTokens) + '</span></div>' +
          '<div class="meter"><span style="width:' + memPct + '%;background:#5fb3f0"></span><span style="width:' + (100 - memPct) + '%;background:var(--accent)"></span></div>' +
          '<div class="ctx-total"><span>Added by memory and profile</span><span class="ctx-tok" style="color:var(--text)">~' + tok(total) + ' tokens</span></div>' +
          '<div class="faint" style="font-size:12px;margin-top:8px">Plus Claude Code\'s own system prompt, tools' + (ctx.mcpServers && ctx.mcpServers.length ? ', MCP servers (' + esc(ctx.mcpServers.join(', ')) + ')' : '') + ' and skills. ' +
          (S.config.statusLine ? 'The status line shows live context use while you work.' : 'Turn on the status line in Settings to see live context use.') + '</div>' +
          codebaseRow(ctx) +
          '<div style="margin-top:10px;font-size:12px"><a class="link" id="audit-btn" title="Runs /doctor prompt-audit: Claude reports outdated or conflicting instructions and asks before changing anything">Audit this project\'s instructions</a></div>' +
        '</div>' +
      '</div>') +
    '</div>' +
    '<div class="launchbar">' +
      '<div class="launch-cmd" id="launch-cmd" title="Command Better Claude will run">' + (choosing ? 'Automatic: write what you want first' : commandPreview(m, eff)) + '</div>' +
      launchWarning(choosing ? [] : P.compatWarnings({ claudeVersion: S.env.claudeVersion, modelKey: m.key, codeMode: codeMode === 'auto' ? (S.userCodeMode === 'on' ? 'on' : 'off') : codeMode })) +
      '<span class="bypass" title="Better Claude always starts Claude Code with --dangerously-skip-permissions"><span class="dot"></span>Bypass permissions</span>' +
      '<button class="btn btn-primary btn-launch" id="launch"' + (ctx.exists && S.env.claude && !choosing && !['busy', 'quiz'].includes(S.task.phase) ? '' : ' disabled') + '>' + ICON.play + (choosing ? 'Launch' : (S.plan ? 'Start ' : 'Launch ') + esc(m.name)) + '<kbd>Ctrl ↵</kbd></button>' +
    '</div>';

  $('#models').onclick = (e) => { const b = e.target.closest('[data-model]'); if (b) pickModel(b.dataset.model); };
  $('#auto-choice').onclick = () => setAuto(!S.auto);
  bindTask();
  $('#launch').onclick = doLaunch;
  $('#proj-path').onclick = () => bc.openPath(S.selected);
  $('#open-cur').onclick = () => bc.openPath(S.selected);
  $('#pin-cur').onclick = async () => { S.projects = await bc.pinProject(S.selected, !pinned); renderSidebar(); renderMain(); };
  main.querySelectorAll('[data-href]').forEach((a) => { a.onclick = () => bc.openExternal(a.dataset.href); });
  if (choosing) return; // the rest is not on the page yet
  $('#seg-effort').onclick = (e) => { const b = e.target.closest('[data-effort]'); if (b) { setOption(autoPlan() ? { effort: b.dataset.effort } : { effort: { ...S.config.effort, [m.key]: b.dataset.effort } }); renderMain(); } };
  $('#seg-mode').onclick = (e) => { const b = e.target.closest('[data-mode]'); if (b) { setOption({ mode: b.dataset.mode }); renderMain(); } };
  $('#seg-style').onclick = (e) => {
    const b = e.target.closest('[data-style]');
    if (!b) return;
    if (b.dataset.style === 'team' && m.key !== 'fable') pickModel('fable', 'team'); // only Fable leads a team
    else { setOption({ style: b.dataset.style }); renderMain(); }
  };
  $('#seg-code').onclick = (e) => { const b = e.target.closest('[data-code]'); if (b) { setOption({ codeMode: b.dataset.code }); renderMain(); } };
  $('#seg-session').onclick = (e) => { const b = e.target.closest('[data-session]'); if (b && !b.disabled) { save({ session: b.dataset.session }); renderMain(); } };
  $('#audit-btn').onclick = () => openAudit(S.selected);
  if ($('#graph-btn')) $('#graph-btn').onclick = () => buildGraph(S.selected);
  $('#customize').onclick = () => { S.promptModel = m.key; showView('prompts'); };
}

// One short chip when the installed Claude Code is too old for this setup; hover lists why.
function launchWarning(warns) {
  if (!warns.length) return '';
  return '<span class="chip warn" style="white-space:nowrap" title="' + esc(warns.join('\n')) + '">' + ICON.warn + 'Update Claude Code</span>';
}

function commandPreview(m, eff) {
  const parts = ['<b>claude</b>', ...(S.plan ? ['<b>"' + esc(currentPrompt().replace(/\s+/g, ' ').slice(0, 40)) + '\u2026"</b>'] : []), '--model ' + m.id, '--dangerously-skip-permissions'];
  if (composed(m.key, { mode: pick('mode'), style: currentStyle(), overrides: currentOverrides() }).trim()) parts.push('--append-system-prompt-file <b>' + esc(m.key) + '-profile.md</b>');
  if (eff !== 'auto') parts.push('--effort ' + eff);
  if (currentStyle() === 'team') parts.push('--agents <b>coder (Opus 5.5)</b>');
  if (currentStyle() === 'research') parts.push('--agents <b>researcher (Sonnet 5.5), verifier (Opus 5.5)</b>');
  if ((S.config.statusLine && S.env.node) || pick('codeMode') !== 'auto' || (currentStyle() === 'research' && S.env.node)) parts.push('--settings session.json');
  if (!S.plan && S.config.session === 'continue') parts.push('--continue');
  if (!S.plan && S.config.session === 'resume') parts.push('--resume');
  if (S.config.extraArgs) parts.push(esc(S.config.extraArgs));
  return parts.join(' ');
}

function pickModel(key, style) {
  if (S.auto && !S.plan) { // choosing a model ends Automatic
    const text = S.task.text;
    resetTask();
    S.task.text = text;
  }
  const next = style || (key !== 'fable' && pick('style') === 'team' ? 'normal' : pick('style'));
  // The blocks Sonnet picked were for the other model.
  setOption({ model: key, style: next, ...(S.plan && key !== currentModel().key ? { overrides: S.auto ? {} : overridesFor(key) } : {}) });
  S.promptModel = key;
  setAccent(model(key).accent);
  renderMain();
}

let launching = false;
async function doLaunch() {
  if (launching || !S.selected || (S.auto && !S.plan) || ['busy', 'quiz'].includes(S.task.phase)) return;
  if (!S.ctx || !S.ctx.exists) return toast('Folder not found', S.selected, true);
  launching = true;
  const m = currentModel();
  try {
    const r = await bc.launch({ project: S.selected, model: m.key, effort: currentEffort(), mode: pick('mode'), style: currentStyle(), codeMode: pick('codeMode'),
      session: S.plan ? 'new' : S.config.session || 'new', ...(S.plan ? { prompt: currentPrompt(), overrides: S.plan.overrides } : {}), ...(S.plan && typeof S.plan.sources === 'string' ? { sources: S.plan.sources } : {}), ...(autoPlan() ? { auto: true } : {}) });
    S.projects = r.projects;
    renderSidebar();
    toast('Launched ' + m.name, r.title + ' opened in ' + (S.config.terminal === 'console' || !S.env.wt ? 'a console window' : 'Windows Terminal'));
  } catch (e) {
    toast('Could not launch Claude Code', String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true);
  } finally {
    setTimeout(() => { launching = false; }, 800);
  }
}

// ------------------------------------------------------------------ new project
function newProjectModal() {
  const root = S.config.newProjectRoot || '';
  $('#modal').innerHTML =
    '<div class="modal" role="dialog">' +
    '<h2>New project</h2><p>Creates an empty folder and selects it, ready to launch.</p>' +
    '<div class="field"><label for="np-name">Name</label><input class="input" id="np-name" placeholder="my-new-app" spellcheck="false"></div>' +
    '<div class="field"><label>Location</label><div class="field-row"><input class="input" id="np-parent" value="' + esc(root) + '" spellcheck="false"><button class="btn" id="np-browse">Browse</button></div></div>' +
    '<label class="check"><input type="checkbox" id="np-git"' + (S.config.gitInit ? ' checked' : '') + '> Initialize a git repository</label>' +
    '<div class="faint" id="np-full" style="font:12px var(--mono);margin-top:12px"></div>' +
    '<div class="form-error" id="np-err"></div>' +
    '<div class="modal-actions"><button class="btn" id="np-cancel">Cancel</button><button class="btn btn-primary" id="np-create">Create project</button></div>' +
    '</div>';
  $('#modal').classList.add('open');
  const name = $('#np-name'), parent = $('#np-parent');
  const upd = () => { $('#np-full').textContent = name.value.trim() ? parent.value.replace(/[\\/]+$/, '') + '\\' + name.value.trim() : ''; };
  name.oninput = upd; parent.oninput = upd;
  name.focus();
  $('#np-browse').onclick = async () => { const p = await bc.pickFolder({ title: 'Where should the project go?', defaultPath: parent.value }); if (p) { parent.value = p; upd(); } };
  $('#np-cancel').onclick = closeModal;
  $('#modal').onclick = (e) => { if (e.target.id === 'modal') closeModal(); };
  const create = async () => {
    try {
      const git = $('#np-git').checked;
      const r = await bc.createProject({ parent: parent.value.trim(), name: name.value.trim(), git });
      save({ newProjectRoot: parent.value.trim(), gitInit: git });
      closeModal();
      S.projects = await bc.listProjects();
      await selectProject(r.path);
      toast('Project created', shortPath(r.path) + (r.git ? ' · git initialized' : ''));
    } catch (e) {
      $('#np-err').textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    }
  };
  $('#np-create').onclick = create;
  name.onkeydown = (e) => { if (e.key === 'Enter') create(); };
}
function closeModal() { $('#modal').classList.remove('open'); $('#modal').innerHTML = ''; }

// ------------------------------------------------------------------ prompt profiles view
function renderPrompts() {
  const key = S.promptModel || S.config.model;
  const m = model(key);
  const mode = S.config.mode;
  const style = P.styleFor(key, S.config.style);
  const ov = overridesFor(key);
  const mods = P.modulesFor(key);
  const specific = mods.filter((x) => x.models.length === 1);
  const general = mods.filter((x) => x.models.length > 1);
  const text = composed(key);
  const modTpl = (x) => {
    const on = P.isEnabled(x, key, mode, ov, style);
    const changed = Object.prototype.hasOwnProperty.call(ov, x.id) && ov[x.id] !== P.defaultOn(x, key, mode, style);
    return '<div class="module' + (on ? '' : ' off') + '" data-id="' + x.id + '">' +
      '<div class="module-row"><div class="switch' + (on ? ' on' : '') + '" data-toggle="' + x.id + '" role="switch" aria-checked="' + on + '" title="' + (on ? 'On' : 'Off') + '"></div>' +
      '<div class="module-main"><div class="module-title">' + esc(x.title) +
      '<span class="badge ' + x.origin + '">' + x.origin + '</span>' + (changed ? '<span class="badge changed">changed</span>' : '') + '</div>' +
      '<div class="module-why">' + esc(x.why) + '</div></div>' + ICON.chev + '</div>' +
      '<div class="module-body"><div class="module-text">' + esc(x.text) + '</div>' +
      '<div class="module-src"><a class="link" data-href="' + esc(x.source) + '">Source ↗</a></div></div></div>';
  };
  const tabs = P.MODELS.map((x) => '<button class="model-tab' + (x.key === key ? ' active' : '') + '" data-pm="' + x.key + '" style="--m:' + x.accent + '"><span class="dot" style="background:' + x.accent + '"></span>' + esc(x.name) + '</button>').join('');
  const modeBtns = Object.entries(P.MODES).map(([k, v]) => '<button data-mode="' + k + '" class="' + (mode === k ? 'active' : '') + '">' + esc(v.label) + '</button>').join('');

  $('#view-prompts').innerHTML =
    '<div class="page">' +
    '<h1>Prompt profiles</h1>' +
    '<p class="page-sub">Each model gets its own text, appended to Claude Code\'s system prompt at launch. The blocks come from Anthropic\'s prompting guides: <b>verbatim</b> blocks are copied word for word, <b>adapted</b> ones are trimmed to fit a Claude Code session. Defaults depend on the mode and the style.</p>' +
    '<div class="prompts-top"><div class="model-tabs" id="pm-tabs">' + tabs + '</div>' +
    '<div class="seg" id="pm-mode">' + modeBtns + '</div>' +
    '<div class="seg" id="pm-style">' + Object.entries(P.STYLES).filter(([k]) => k !== 'team' || key === 'fable').map(([k, v]) => '<button data-style="' + k + '" class="' + (style === k ? 'active' : '') + '" title="' + esc(v.hint) + '">' + esc(v.label) + '</button>').join('') + '</div>' +
    '<div style="flex:1"></div><button class="btn" id="pm-reset">Reset ' + esc(m.name) + ' to recommended</button></div>' +
    '<div class="prompts-grid">' +
      '<div>' +
        '<div class="group-title"><span>Tuned for ' + esc(m.name) + '</span><a class="link" data-href="' + esc(m.guide) + '" style="text-transform:none;letter-spacing:0">Guide ↗</a></div>' +
        specific.map(modTpl).join('') +
        '<div class="group-title" style="margin-top:18px"><span>General best practices</span></div>' +
        general.map(modTpl).join('') +
        '<div class="group-title" style="margin-top:18px"><span>Your instructions for ' + esc(m.name) + '</span></div>' +
        '<textarea class="input" id="pm-custom" placeholder="Added at the end of the ' + esc(m.name) + ' profile.">' + esc((S.config.custom || {})[key] || '') + '</textarea>' +
        '<div class="group-title" style="margin-top:18px"><span>Your instructions for every model</span></div>' +
        '<textarea class="input" id="pm-global" placeholder="Added to every profile, after the model blocks.">' + esc(S.config.globalCustom || '') + '</textarea>' +
        '<div class="hint">Plain wording works best. Anthropic notes that current models over-apply rules written in capitals or with "CRITICAL"/"MUST".</div>' +
      '</div>' +
      '<div class="preview"><div class="card"><div class="preview-head"><div class="card-title">' + GLYPH[key] + 'What ' + esc(m.name) + ' receives</div>' +
        '<div style="display:flex;gap:10px;align-items:center"><span class="faint" id="pm-tok">~' + tok(P.estimateTokens(text)) + ' tokens</span><button class="icon-btn" id="pm-copy" title="Copy">' + ICON.copy + '</button></div></div>' +
        '<pre class="preview-text" id="pm-preview">' + esc(text || '(nothing appended)') + '</pre></div></div>' +
    '</div></div>';
  const root = $('#view-prompts');
  root.style.setProperty('--accent', m.accent);
  $('#pm-tabs').onclick = (e) => { const b = e.target.closest('[data-pm]'); if (b) { S.promptModel = b.dataset.pm; renderPrompts(); } };
  $('#pm-mode').onclick = (e) => { const b = e.target.closest('[data-mode]'); if (b) { save({ mode: b.dataset.mode }); renderPrompts(); } };
  $('#pm-style').onclick = (e) => { const b = e.target.closest('[data-style]'); if (b) { save({ style: b.dataset.style }); renderPrompts(); } };
  $('#pm-reset').onclick = () => {
    const overrides = { ...S.config.overrides }; delete overrides[key];
    const custom = { ...S.config.custom }; delete custom[key];
    save({ overrides, custom });
    renderPrompts();
    toast(m.name + ' profile reset', 'Back to the recommended blocks for ' + P.MODES[mode].label.toLowerCase() + ' mode.');
  };
  $('#pm-copy').onclick = () => { navigator.clipboard.writeText(composed(key)); toast('Copied', 'The ' + m.name + ' profile is on the clipboard.'); };
  root.querySelectorAll('.module-row').forEach((row) => {
    row.onclick = (e) => {
      const sw = e.target.closest('[data-toggle]');
      const modEl = row.parentElement;
      if (!sw) { modEl.classList.toggle('open'); return; }
      const mod = P.MODULES.find((x) => x.id === sw.dataset.toggle);
      const now = !P.isEnabled(mod, key, mode, ov, style);
      const next = { ...ov };
      if (now === P.defaultOn(mod, key, mode, style)) delete next[mod.id]; else next[mod.id] = now;
      save({ overrides: { ...S.config.overrides, [key]: next } });
      if (S.plan && !S.auto && key === S.config.model) S.plan.overrides = { ...S.plan.overrides, [mod.id]: now }; // also for the session being prepared
      renderPrompts();
      const again = document.querySelector('.module[data-id="' + mod.id + '"]');
      if (again && modEl.classList.contains('open')) again.classList.add('open');
    };
  });
  const refreshPreview = () => {
    const t = composed(key);
    $('#pm-preview').textContent = t || '(nothing appended)';
    $('#pm-tok').textContent = '~' + tok(P.estimateTokens(t)) + ' tokens';
  };
  $('#pm-custom').oninput = (e) => { save({ custom: { ...S.config.custom, [key]: e.target.value } }, 400); refreshPreview(); };
  $('#pm-global').oninput = (e) => { save({ globalCustom: e.target.value }, 400); refreshPreview(); };
  root.querySelectorAll('[data-href]').forEach((a) => { a.onclick = (e) => { e.stopPropagation(); bc.openExternal(a.dataset.href); }; });
}

// ------------------------------------------------------------------ settings view
function renderSettings() {
  const c = S.config;
  const seg = (id, val, opts) => '<div class="seg" id="' + id + '">' + opts.map(([k, l]) => '<button data-v="' + k + '" class="' + (val === k ? 'active' : '') + '">' + l + '</button>').join('') + '</div>';
  const sw = (id, on) => '<div class="switch' + (on ? ' on' : '') + '" id="' + id + '" role="switch" aria-checked="' + on + '"></div>';
  const demo = '<div class="statusline-demo"><span style="color:#d97757">◆ </span><b style="color:#dcd7d2">Fable 5.2</b><span style="color:#8c8782"> · xhigh  │  context </span>' +
    '<span style="color:#7ed9a6">████</span><span style="color:#8c8782">░░░░░░░░</span> <b style="color:#7ed9a6">31%</b><span style="color:#8c8782"> 311k/1M  │  </span><span style="color:#dcd7d2">better-claude</span><span style="color:#8c8782"> (main)  │  $1.23</span></div>';
  const env = S.env;
  $('#view-settings').innerHTML =
    '<div class="page settings"><h1>Settings</h1><p class="page-sub">Your Claude Code settings files are never changed: every session option is passed as a command-line flag. Better Claude keeps its own settings and prompt files in <a class="link" id="datadir">' + esc(shortPath(S.dataDir || '')) + '</a>.</p>' +

    '<div class="set-group"><h3>Session</h3>' +
      '<div class="set-row"><div class="set-text"><div class="set-title">Permissions</div><div class="set-desc">Every session starts with <code>--dangerously-skip-permissions</code>: tools run without asking. Each profile includes Anthropic\'s "confirm risky actions" block so the model still asks before destructive steps.</div></div><div class="set-ctrl"><span class="locked"><span class="dot" style="background:var(--danger)"></span>Bypass · always on</span></div></div>' +
      '<div class="set-row" style="align-items:flex-start"><div class="set-text"><div class="set-title">Context status line</div><div class="set-desc">Shows model, effort, a context-window bar, folder, branch and cost at the bottom of Claude Code. Applied per session with <code>--settings</code>; your global status line stays as it is for other sessions.</div>' + demo + '</div><div class="set-ctrl">' + sw('set-status', c.statusLine) + '</div></div>' +
      '<div class="set-row"><div class="set-text"><div class="set-title">Terminal</div><div class="set-desc">Where Claude Code opens. Windows Terminal gets a tab colored by model.</div></div><div class="set-ctrl">' + seg('set-term', c.terminal, [['auto', 'Auto'], ['wt', 'Windows Terminal'], ['console', 'Console window']]) + '</div></div>' +
      '<div class="set-row"><div class="set-text"><div class="set-title">Extra Claude Code arguments</div><div class="set-desc">Added to every launch, for example <code>--add-dir ../shared --chrome</code>.</div></div><div class="set-ctrl" style="width:300px"><input class="input" id="set-args" value="' + esc(c.extraArgs) + '" spellcheck="false"></div></div>' +
    '</div>' +

    '<div class="set-group"><h3>Instructions</h3>' +
      '<div class="set-row"><div class="set-text"><div class="set-title">Prompt audit</div><div class="set-desc">Anthropic\'s <code>/doctor prompt-audit</code> checks your CLAUDE.md files, skills, commands and agents for outdated or conflicting instructions. It reports first and counts toward your usage.</div></div><div class="set-ctrl"><button class="btn" id="set-audit">Run audit</button></div></div>' +
    '</div>' +

    '<div class="set-group"><h3>Projects</h3>' +
      '<div class="set-row"><div class="set-text"><div class="set-title">Show Claude Code\'s projects</div><div class="set-desc">Lists every folder you have used Claude Code in (from ~/.claude.json), next to the ones opened here.</div></div><div class="set-ctrl">' + sw('set-import', c.importClaudeProjects) + '</div></div>' +
      '<div class="set-row"><div class="set-text"><div class="set-title">Folder for new projects</div><div class="set-desc" style="font-family:var(--mono)">' + esc(c.newProjectRoot) + '</div></div><div class="set-ctrl"><button class="btn" id="set-root">Change</button></div></div>' +
      '<div class="set-row"><div class="set-text"><div class="set-title">"Open in Better Claude" in Explorer</div><div class="set-desc">Adds an entry to the right-click menu of folders (under "Show more options" on Windows 11).</div></div><div class="set-ctrl">' + sw('set-menu', c.explorerMenu) + '</div></div>' +
    '</div>' +

    '<div class="set-group"><h3>Environment</h3><div class="env-grid">' +
      '<div class="k">Claude Code</div><div class="v">' + esc(env.claude ? (env.claudeVersion || '') + '  ' + env.claude : 'not found') + '</div>' +
      '<div class="k">Node.js</div><div class="v">' + esc(env.node || 'not found (status line off; launcher uses Electron)') + '</div>' +
      '<div class="k">Windows Terminal</div><div class="v">' + esc(env.wt || 'not found') + '</div>' +
      '<div class="k">Console version</div><div class="v">bcc  (run it in any terminal: same projects, profiles and settings)</div>' +
      '<div class="k">Effort in your settings</div><div class="v">' + esc(P.MODELS.map((m) => m.name + ': ' + S.userEffort[m.key]).join('   ')) + '</div>' +
    '</div></div></div>';

  $('#datadir').onclick = () => bc.openPath(S.dataDir);
  const bindSeg = (id, k) => { $('#' + id).onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) { save({ [k]: b.dataset.v }); renderSettings(); } }; };
  bindSeg('set-term', 'terminal');
  $('#set-audit').onclick = () => openAudit();
  $('#set-status').onclick = () => { save({ statusLine: !c.statusLine }); renderSettings(); };
  $('#set-import').onclick = async () => { save({ importClaudeProjects: !c.importClaudeProjects }); await new Promise((r) => setTimeout(r, 50)); S.projects = await bc.listProjects(); renderSidebar(); renderSettings(); };
  $('#set-args').oninput = (e) => save({ extraArgs: e.target.value }, 400);
  $('#set-root').onclick = async () => { const p = await bc.pickFolder({ title: 'Folder for new projects', defaultPath: c.newProjectRoot }); if (p) { save({ newProjectRoot: p }); renderSettings(); } };
  $('#set-menu').onclick = async () => {
    try { S.config = await bc.setExplorerMenu(!c.explorerMenu); renderSettings(); toast(S.config.explorerMenu ? 'Added to the folder menu' : 'Removed from the folder menu'); }
    catch (e) { toast('Could not change the Explorer menu', e.message, true); }
  };
}

boot().catch((e) => {
  document.body.innerHTML = '<pre style="padding:24px;color:#f87171;white-space:pre-wrap">Better Claude failed to start:\n' + esc(e.stack || e) + '</pre>';
});
