#!/usr/bin/env node
'use strict';
// Claude Code status line for Better Claude sessions.
// Shows model, effort, how full the context window is, the time left, the project checks, the folder, git branch and cost.
// Claude Code pipes a JSON description of the session to stdin on every update.
const fs = require('fs');
const path = require('path');
const { msLeft } = require('./timeleft');

const ESC = '\x1b[';
const c = {
  reset: ESC + '0m', dim: ESC + '2m', bold: ESC + '1m',
  green: ESC + '38;2;126;217;166m', yellow: ESC + '38;2;240;200;95m', red: ESC + '38;2;248;113;113m',
  gray: ESC + '38;2;140;135;130m', text: ESC + '38;2;220;215;210m', accent: ESC + '38;2;217;119;87m',
};

function fmtTokens(n) {
  if (n == null || isNaN(n)) return '?';
  if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 1) + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'k';
  return String(n);
}

function gitBranch(dir) {
  let cur = dir;
  for (let i = 0; i < 40 && cur; i++) {
    try {
      const txt = fs.readFileSync(path.join(cur, '.git', 'HEAD'), 'utf8').trim();
      const m = txt.match(/^ref: refs\/heads\/(.+)$/);
      return m ? m[1] : txt.slice(0, 7);
    } catch { /* keep walking */ }
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return null;
}

// Returns { used, size, pct } for the context, or null when unknown. Since Claude Code
// 2.1.336, used_percentage is measured against the auto-compact window (about 400K tokens
// on 1M models), the limit that matters while you work, so it wins. Then size is null.
// Older versions send it against the full window, which is what the fallback computes.
function contextUsage(d) {
  const cw = d.context_window || {};
  const size = Number(cw.context_window_size) || null;
  const cu = cw.current_usage;
  const fromLast = cu ? (cu.input_tokens || 0) + (cu.cache_creation_input_tokens || 0) + (cu.cache_read_input_tokens || 0) : null;
  const used = typeof cw.total_input_tokens === 'number' ? cw.total_input_tokens : fromLast;
  if (typeof cw.used_percentage === 'number') return { used, size: null, pct: Math.min(100, cw.used_percentage) };
  if (used != null && size) return { used, size, pct: Math.min(100, (used * 100) / size) };
  return null;
}

function bar(pct, width = 12) {
  const filled = Math.round((pct / 100) * width);
  return '\u2588'.repeat(filled) + c.gray + '\u2591'.repeat(Math.max(0, width - filled));
}

// How the last run of the project checks went (check-hooks.js). Nothing before the first run.
function checksText(file = process.env.BETTER_CLAUDE_CHECKS) {
  let s;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return ''; }
  if (s.status === 'running') return c.yellow + 'checks running' + c.reset;
  if (s.status === 'fail') return c.red + '\u00d7 ' + s.failed.join(', ') + c.reset;
  if (s.status === 'partial') return c.yellow + s.ran.length + '/' + (s.ran.length + s.open.length) + ' checks' + c.gray + ' \u00b7 not run: ' + s.open.map((p) => p.name).join(', ') + c.reset;
  if (s.status === 'stale') return c.yellow + 'checks out of date' + c.reset;
  return s.status === 'pass' ? c.green + '\u2713 checks' + c.reset : '';
}

function render(d) {
  const sep = c.gray + '  \u2502  ' + c.reset;
  const out = [];
  const model = (d.model && d.model.display_name) || process.env.BETTER_CLAUDE_MODEL || 'Claude';
  const effort = (d.effort && d.effort.level) || '';
  out.push(c.accent + '\u25c6 ' + c.bold + c.text + model + c.reset + (effort ? c.gray + ' \u00b7 ' + effort + c.reset : ''));

  const ctx = contextUsage(d);
  if (ctx) {
    const color = ctx.pct >= 80 ? c.red : ctx.pct >= 55 ? c.yellow : c.green;
    const pct = ctx.pct < 1 && ctx.pct > 0 ? '<1' : String(Math.round(ctx.pct));
    out.push(c.gray + 'context ' + color + bar(ctx.pct) + c.reset + ' ' + color + c.bold + pct + '%' + c.reset +
      (ctx.used == null ? '' : c.gray + ' ' + fmtTokens(ctx.used) + (ctx.size ? '/' + fmtTokens(ctx.size) : '') + c.reset));
  } else {
    out.push(c.gray + 'context ' + bar(0) + c.reset + c.gray + ' waiting for first reply' + c.reset);
  }

  const left = msLeft();
  if (left !== null) {
    const min = Math.ceil(left / 60000);
    out.push(left <= 0 ? c.red + 'time is up' + c.reset : (min <= 5 ? c.yellow : c.gray) + (min >= 60 ? Math.floor(min / 60) + 'h ' : '') + (min % 60) + 'm left' + c.reset);
  }

  const checks = checksText();
  if (checks) out.push(checks);

  const dir = (d.workspace && (d.workspace.current_dir || d.workspace.project_dir)) || d.cwd || process.cwd();
  const branch = gitBranch(dir);
  out.push(c.text + path.basename(dir) + c.reset + (branch ? c.gray + ' (' + branch + ')' + c.reset : ''));

  const cost = d.cost && d.cost.total_cost_usd;
  if (typeof cost === 'number' && cost > 0) out.push(c.gray + '$' + cost.toFixed(2) + c.reset);
  return out.join(sep);
}

module.exports = { render, checksText, contextUsage, fmtTokens };

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    let data = {};
    try { data = JSON.parse(input || '{}'); } catch { /* render with defaults */ }
    try { process.stdout.write(render(data)); } catch (e) { process.stdout.write('better-claude status line error: ' + e.message); }
  });
}
