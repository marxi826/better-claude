'use strict';
// Anthropic's prompt audit ("/doctor prompt-audit"): Claude reads the CLAUDE.md files,
// rules, skills, commands and agents and reports instructions that are outdated, point
// at missing things, or contradict each other. It asks before it changes anything.
// https://code.claude.com/docs/en/memory (Audit your instruction files)
const MIN_VERSION = '2.1.283';

function versionAtLeast(have, want) {
  const a = (String(have || '').match(/\d+(\.\d+)+/) || ['0'])[0].split('.').map(Number);
  const b = want.split('.').map(Number);
  for (let i = 0; i < b.length; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i];
  return true;
}

// Why the audit cannot run with this Claude Code, or null when it can.
function problem(env) {
  if (!env.claude) return 'Claude Code was not found on PATH.';
  if (!versionAtLeast(env.claudeVersion, MIN_VERSION)) return 'The audit needs Claude Code ' + MIN_VERSION + ' or later. Run "claude update".';
  return null;
}

// Opus at medium effort: enough for the job, and much cheaper than an xhigh default.
const ARGS = ['--model', 'claude-opus-5-5', '--effort', 'medium', '--dangerously-skip-permissions', '/doctor prompt-audit'];

module.exports = { MIN_VERSION, versionAtLeast, problem, ARGS };
