'use strict';
// Starts Claude Code for one prepared session in this terminal: cli.js calls run(spec).
// Prints a short banner, then hands the terminal to Claude Code.
const { spawn } = require('child_process');
const { formatMinutes } = require('./brief');

const ESC = '\x1b[';
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const fg = (hex) => ESC + '38;2;' + rgb(hex).join(';') + 'm';
const dim = ESC + '2m', bold = ESC + '1m', reset = ESC + '0m';

function banner(spec) {
  const accent = fg(spec.model.accent || '#d97757');
  const parts = [
    accent + bold + '◆ better-claude' + reset,
    bold + spec.model.name + reset,
    'effort ' + bold + spec.effort + reset,
    spec.mode,
    ...(spec.style === 'team' ? [spec.styleLabel] : spec.style === 'exact' ? ['exact task'] : spec.style === 'research' ? ['research'] : []),
    ...(spec.codeMode === 'on' ? ['code mode'] : []),
    ...(spec.minutes ? ['deadline ' + bold + formatMinutes(spec.minutes) + reset] : []),
    ...(spec.mapTokens ? ['project map'] : []),
    ...(spec.checks ? [spec.checks + ' check' + (spec.checks === 1 ? '' : 's')] : []),
    'profile ~' + spec.promptTokens + ' tokens',
    spec.permissions === 'auto' ? 'auto mode' : fg('#ff6b80') + 'bypass permissions on' + reset,
  ];
  const notes = [];
  if ((spec.agents || []).length) notes.push(dim + 'Subagents: ' + spec.agents.join('  ·  ') + reset);
  if (spec.session && spec.session !== 'new') {
    notes.push(dim + 'Resumed conversation: it keeps the system prompt it started with. Profile changes apply after the next compaction.' + reset);
  }
  for (const w of spec.warnings || []) notes.push(fg('#ffc107') + '! ' + w + reset);
  return '\n ' + parts.join(dim + '  ·  ' + reset) + '\n ' + dim + spec.cwd + reset + '\n' + notes.map((n) => ' ' + n + '\n').join('');
}

// The environment Claude Code starts with: this process's, minus what the session spec
// unsets (Windows treats names in any letter case as the same). addPath: a folder to put first on PATH.
function sessionEnv(spec, base = process.env) {
  const drop = new Set((spec.unsetEnv || []).map((k) => k.toUpperCase()));
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!drop.has(k.toUpperCase())) env[k] = v;
  if (spec.addPath) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    env[key] = spec.addPath + (env[key] ? ';' + env[key] : '');
  }
  return { ...env, ...spec.env };
}

function quoteForCmd(a) {
  return !a || /[\s"&|<>^]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a;
}

// Starts Claude Code, by default in this terminal. A .cmd needs cmd.exe in between, which
// cannot pass line breaks, so they become spaces there.
function spawnClaude(claude, args, opts) {
  if (!/\.(cmd|bat)$/i.test(claude)) return spawn(claude, args, { stdio: 'inherit', ...opts });
  const line = [claude, ...args].map((a) => quoteForCmd(a.replace(/\s*\r?\n\s*/g, ' '))).join(' ');
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { stdio: 'inherit', windowsVerbatimArguments: true, ...opts });
}

// Runs Claude Code in this terminal and exits the process with its exit code. after: called when it has ended.
function run(spec, after = () => {}) {
  console.log(banner(spec));
  process.on('SIGINT', () => {}); // Ctrl+C belongs to Claude Code, not to this wrapper.
  const failed = (e) => {
    console.error('\nBetter Claude: could not start Claude Code (' + spec.claude + '): ' + e.message);
    process.exit(1);
  };
  let child;
  try { child = spawnClaude(spec.claude, spec.args, { cwd: spec.cwd, env: sessionEnv(spec) }); } catch (e) { return failed(e); } // such as a command line that is too long
  child.on('error', failed);
  const end = (code) => {
    try { after(); } catch { /* never in the way of leaving */ }
    process.exit(code || 0);
  };
  child.on('exit', end);
  process.on('SIGHUP', () => end(0)); // the window was closed: Windows gives a few seconds
}

module.exports = { run, banner, spawnClaude, sessionEnv };
