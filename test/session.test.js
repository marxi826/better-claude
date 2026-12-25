'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../src/core');
const P = require('../src/profiles');
const A = require('../src/assistant');
const { take } = require('../src/handover');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-session-'));
const proj = path.join(dir, 'p');
fs.mkdirSync(proj);
core.init(path.join(dir, 'data'));
const settings = (spec) => JSON.parse(fs.readFileSync(spec.args[spec.args.indexOf('--settings') + 1], 'utf8'));

test('a session gets the skills folder, no forks, and a handover file of its own', () => {
  const { spec } = core.buildLaunch({ project: proj, model: 'opus' });
  const skills = path.join(spec.args[spec.args.indexOf('--add-dir') + 1], '.claude', 'skills');
  assert.deepStrictEqual(fs.readdirSync(skills).sort(), ['effort-high', 'effort-xhigh', 'fresh', 'next']);
  for (const name of fs.readdirSync(skills)) assert.match(fs.readFileSync(path.join(skills, name, 'SKILL.md'), 'utf8'), new RegExp('^---\\r?\\nname: ' + name + '\\r?\\n'));
  if (!process.env.CLAUDE_CODE_FORK_SUBAGENT) assert.strictEqual(spec.env.CLAUDE_CODE_FORK_SUBAGENT, '0');
  assert.match(spec.env.BETTER_CLAUDE_HANDOVER, /handover\.md$/);
});

test('secrets: .env files and keys are blocked, .env.example is not, and it can be switched off', () => {
  const deny = settings(core.buildLaunch({ project: proj, model: 'opus' }).spec).permissions.deny;
  assert.ok(deny.includes('Read(//**/.env)') && deny.includes('Read(//**/*.pem)'));
  assert.ok(!deny.some((r) => r.includes('.env*') || r.includes('example')));
  assert.ok(['Bash(git * --hard*)', 'PowerShell(git clean *)', 'Bash(git checkout -- *)'].every((r) => deny.includes(r)), 'work that nobody committed is safe too');
  core.saveConfig({ protectSecrets: false });
  assert.ok(!settings(core.buildLaunch({ project: proj, model: 'opus' }).spec).permissions.deny.some((r) => r.startsWith('Read(')));
  core.saveConfig({ protectWork: false });
  assert.strictEqual(settings(core.buildLaunch({ project: proj, model: 'opus' }).spec).permissions, undefined);
  core.saveConfig({ protectSecrets: true, protectWork: true });
});

test('handover: given once to the next conversation, never when it is old or missing', () => {
  const file = path.join(dir, 'x.handover.md');
  const env = { BETTER_CLAUDE_HANDOVER: file };
  assert.strictEqual(take(env), null);
  fs.writeFileSync(file, '## Next step\nBuild it');
  assert.match(take(env).hookSpecificOutput.additionalContext, /<handover>\n## Next step\nBuild it\n<\/handover>/);
  assert.strictEqual(take(env), null);
  fs.writeFileSync(file, 'old');
  assert.strictEqual(take(env, Date.now() + 25 * 3600000), null);
  assert.strictEqual(take({}), null);
});

test('always the full version: in the lead, the worker and the coder, but not in the exact and research styles', () => {
  const has = (t) => t.includes('# Always the full version');
  for (const modelKey of ['fable', 'opus', 'sonnet', 'haiku']) {
    assert.ok(has(P.composePrompt({ modelKey })), modelKey);
    assert.ok(!P.composePrompt({ modelKey }).includes('Avoid over-engineering.'), modelKey);
    assert.ok(!has(P.composePrompt({ modelKey, style: 'exact' })) && !has(P.composePrompt({ modelKey, style: 'research' })));
  }
  assert.ok(has(P.sessionAgents('opus', 'normal').worker.prompt) && has(P.teamAgents().coder.prompt));
  assert.ok(!A.INSTRUCTIONS.includes('- general-full '), 'the assistant cannot switch it off');
  assert.ok(A.INSTRUCTIONS.includes('Never ask whether it should be simple or full'));
});

test('after a compaction Claude gets the user\'s own messages, and nothing that the user did not type', () => {
  const C = require('../src/compact-hooks');
  const u = (content, more = {}) => ({ type: 'user', message: { role: 'user', content }, ...more });
  const file = path.join(dir, 't.jsonl');
  const lines = [u('Build a shop. Never use blue.'), { type: 'assistant', message: { content: 'ok' } }, u([{ type: 'tool_result', content: 'x' }]), u('meta', { isMeta: true }),
    u('summary', { isCompactSummary: true }), u('sub', { isSidechain: true }), u('<task-notification>x</task-notification>'),
    u('<command-name>/next</command-name><command-args>add a cart</command-args>'), u('<command-name>/compact</command-name><command-args>x</command-args>'), u([{ type: 'text', text: 'prices in CZK' }])];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n{"type":"user", broken');
  assert.deepStrictEqual(C.userMessages(file), ['Build a shop. Never use blue.', '/next add a cart', 'prices in CZK']);
  const text = C.afterCompact({ transcript_path: file, cwd: dir }).hookSpecificOutput.additionalContext;
  assert.ok(text.includes('1. Build a shop. Never use blue.') && text.includes(file));
  // Too much for the room: the first and the newest stay.
  const many = C.pick(['FIRST', ...Array.from({ length: 50 }, (_, i) => 'm' + i + ' ' + 'x'.repeat(900)), 'LAST']);
  assert.ok(many.text.startsWith('1. FIRST') && many.text.endsWith('LAST') && many.left > 0 && many.text.length < 9000);
});
