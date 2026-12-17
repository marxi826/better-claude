'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { render, contextUsage, fmtTokens } = require('../src/statusline');
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

test('context usage comes from the last request when present', () => {
  const u = contextUsage({ context_window: { context_window_size: 1000000, current_usage: { input_tokens: 1000, cache_creation_input_tokens: 9000, cache_read_input_tokens: 240000 } } });
  assert.strictEqual(u.used, 250000);
  assert.strictEqual(Math.round(u.pct), 25);
});

test('used_percentage wins: Claude Code measures it against the auto-compact window', () => {
  const u = contextUsage({ context_window: { context_window_size: 1000000, used_percentage: 40, total_input_tokens: 160000,
    current_usage: { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 159000 } } });
  assert.strictEqual(u.pct, 40);
  assert.strictEqual(u.used, 160000);
  assert.strictEqual(contextUsage({ context_window: { used_percentage: 40, context_window_size: 200000 } }).used, null);
  assert.strictEqual(contextUsage({}), null);
});

test('the bar shows used tokens, not the full window, when the percentage is of the compaction point', () => {
  const line = strip(render({ workspace: { current_dir: process.cwd() }, context_window: { context_window_size: 1000000, used_percentage: 40, total_input_tokens: 160000 } }));
  assert.match(line, /context \S+ 40% 160k/);
  assert.doesNotMatch(line, /160k\/1M/);
});

test('renders model, effort, bar, folder and cost', () => {
  const line = strip(render({ model: { display_name: 'Opus 5.5' }, effort: { level: 'medium' }, workspace: { current_dir: process.cwd() },
    context_window: { context_window_size: 1000000, current_usage: { input_tokens: 500000 } }, cost: { total_cost_usd: 2.5 } }));
  assert.match(line, /Opus 5\.5 · medium/);
  assert.match(line, /context \S+ 50% 500k\/1M/);
  assert.match(line, /\$2\.50/);
});

test('fmtTokens', () => {
  assert.strictEqual(fmtTokens(950), '950');
  assert.strictEqual(fmtTokens(12345), '12k');
  assert.strictEqual(fmtTokens(1000000), '1M');
});
