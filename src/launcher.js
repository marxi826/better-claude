'use strict';
// Starts Claude Code for one prepared session. Used two ways:
//  - by the window app: a new terminal tab runs "node launcher.js <session.json>";
//  - by the console version (cli.js), which calls run(spec) in its own terminal.
// Prints a short banner, starts Claude Code, and when "shellAfterExit" is set,
// leaves you in a normal shell in the project folder after the session ends.
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');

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
    ...(spec.style === 'team' ? ['Fable plans, Opus codes'] : spec.style === 'exact' ? ['exact task'] : spec.style === 'research' ? ['research'] : []),
    ...(spec.codeMode === 'on' ? ['code mode'] : []),
    'profile ~' + spec.promptTokens + ' tokens',
    fg('#ff6b80') + 'bypass permissions on' + reset,
  ];
  const notes = [];
  if (spec.session && spec.session !== 'new') {
    notes.push(dim + 'Resumed conversation: it keeps the system prompt it started with. Profile changes apply after the next compaction.' + reset);
  }
  for (const w of spec.warnings || []) notes.push(fg('#ffc107') + '! ' + w + reset);
  return '\n ' + parts.join(dim + '  ·  ' + reset) + '\n ' + dim + spec.cwd + reset + '\n' + notes.map((n) => ' ' + n + '\n').join('');
}

// The environment Claude Code starts with: this process's, minus what the session spec
// unsets (Windows treats names in any letter case as the same) and Electron's Node mode.
function sessionEnv(spec, base = process.env) {
  const drop = new Set(['ELECTRON_RUN_AS_NODE', ...(spec.unsetEnv || [])].map((k) => k.toUpperCase()));
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!drop.has(k.toUpperCase())) env[k] = v;
  return { ...env, ...spec.env };
}

function quoteForCmd(a) {
  return !a || /[\s"&|<>^]/.test(a) ? '"' + a.replace(/"/g, '""') + '"' : a;
}

function findShell() {
  const pwsh = spawnSync('where.exe', ['pwsh.exe'], { encoding: 'utf8' });
  if (pwsh.status === 0 && pwsh.stdout.trim()) return { cmd: pwsh.stdout.split(/\r?\n/)[0].trim(), args: ['-NoLogo'] };
  return { cmd: 'powershell.exe', args: ['-NoLogo'] };
}

function waitForEnter() {
  process.stdout.write('Press Enter to close.');
  return new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.once('data', () => resolve());
  });
}

// Starts Claude Code, by default in this terminal. A .cmd needs cmd.exe in between, which
// cannot pass line breaks, so they become spaces there.
function spawnClaude(claude, args, opts) {
  if (!/\.(cmd|bat)$/i.test(claude)) return spawn(claude, args, { stdio: 'inherit', ...opts });
  const line = [claude, ...args].map((a) => quoteForCmd(a.replace(/\s*\r?\n\s*/g, ' '))).join(' ');
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { stdio: 'inherit', windowsVerbatimArguments: true, ...opts });
}

// Runs Claude Code in this terminal and exits the process with its exit code.
function run(spec) {
  console.log(banner(spec));
  process.on('SIGINT', () => {}); // Ctrl+C belongs to Claude Code, not to this wrapper.
  const accent = fg(spec.model.accent || '#d97757');
  const env = sessionEnv(spec);
  const child = spawnClaude(spec.claude, spec.args, { cwd: spec.cwd, env });

  child.on('error', (e) => {
    console.error('\nBetter Claude: could not start Claude Code (' + spec.claude + '): ' + e.message);
    waitForEnter().then(() => process.exit(1));
  });

  child.on('exit', (code) => {
    if (spec.shellAfterExit === false || !process.stdin.isTTY) process.exit(code || 0);
    const msg = code === 0 ? 'Claude Code session ended.' : 'Claude Code exited with code ' + code + '.';
    console.log('\n ' + accent + '◆' + reset + ' ' + msg + dim + ' You are in a shell in the project folder. Type "exit" to close.' + reset + '\n');
    delete env.BETTER_CLAUDE;
    const shell = findShell();
    spawnSync(shell.cmd, shell.args, { cwd: spec.cwd, stdio: 'inherit', env });
    process.exit(0);
  });
}

module.exports = { run, banner, spawnClaude, sessionEnv };

if (require.main === module) {
  const specFile = process.argv[2];
  let spec = null;
  try {
    spec = JSON.parse(fs.readFileSync(specFile, 'utf8'));
  } catch (e) {
    console.error('Better Claude: could not read the session file ' + specFile + '\n' + e.message);
    waitForEnter().then(() => process.exit(1));
  }
  if (spec) run(spec);
}
