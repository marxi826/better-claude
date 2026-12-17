'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const A = require('../src/assistant');
const P = require('../src/profiles');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-assist-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const raw = (over = {}) => ({ questions: [], prompt: 'Fix it.', model: 'opus', effort: 'medium', mode: 'interactive', style: 'normal', code_mode: 'auto', blocks_on: [], blocks_off: [], reason: 'ok', ...over });

// A stand-in for Claude Code: checks its input and prints what the test wants.
function fakeClaude(name, body) {
  const js = path.join(dir, name + '.js');
  fs.writeFileSync(js, "let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{const args=process.argv.slice(2);" + body + '});');
  const cmd = path.join(dir, name + '.cmd');
  fs.writeFileSync(cmd, '@"' + process.execPath + '" "' + js + '" %*\r\n');
  return cmd;
}

test('readPlan: team always means Fable, unknown values fall back, empty prompt keeps the request', () => {
  assert.strictEqual(A.readPlan(raw({ model: 'opus', style: 'team' }), 'x').model, 'fable');
  const p = A.readPlan({ model: 'gpt', effort: 'huge', mode: 3, style: null, code_mode: 'maybe', prompt: ' ' }, ' my words ');
  assert.deepStrictEqual([p.model, p.effort, p.mode, p.style, p.codeMode, p.prompt], ['opus', 'medium', 'interactive', 'normal', 'auto', 'my words']);
});

test('readPlan: keeps only block changes that apply, and never drops "confirm risky actions"', () => {
  const p = A.readPlan(raw({ blocks_on: ['general-evidence', 'fable-ownership', 'opus-frontend'], blocks_off: ['general-reversibility', 'general-cleanup', 'nope'] }), 'x');
  assert.deepStrictEqual(p.overrides, { 'general-evidence': true, 'general-cleanup': false });
  assert.ok(!A.SCHEMA.properties.blocks_off.items.enum.includes('general-reversibility'));
});

const OWN = { model: 'opus', mode: 'autonomous', style: 'normal', overrides: {}, fixed: [] };

test('own model: the assistant tunes mode, style and blocks, and cannot pick a model, effort or code mode', () => {
  const s = A.schemaFor(OWN);
  assert.deepStrictEqual(s.required, ['questions', 'prompt', 'mode', 'style', 'blocks_on', 'blocks_off', 'sources', 'reason']);
  assert.deepStrictEqual(Object.keys(s.properties).sort(), [...s.required].sort());
  const p = A.readPlan(raw({ model: 'sonnet', style: 'exact', mode: 'interactive', blocks_on: ['general-evidence'], blocks_off: ['opus-frontend'], reason: 'Small fix.' }), 'x', OWN);
  assert.deepStrictEqual([p.model, p.style, p.mode, p.overrides, p.reason], ['opus', 'exact', 'interactive', { 'general-evidence': true, 'opus-frontend': false }, 'Small fix.']);
  assert.deepStrictEqual([A.readPlan({}, 'x', OWN).mode, A.readPlan({}, 'x', { ...OWN, style: 'exact' }).style], ['autonomous', 'exact'], 'the fallback is the user\'s own setup');
});

test('own model: the team style is offered only when the model is Fable', () => {
  assert.ok(!A.schemaFor(OWN).properties.style.enum.includes('team'));
  const p = A.readPlan(raw({ style: 'team' }), 'x', OWN);
  assert.deepStrictEqual([p.model, p.style], ['opus', 'normal']);
  const fable = A.readPlan(raw({ style: 'team' }), 'x', { ...OWN, model: 'fable' });
  assert.deepStrictEqual([fable.model, fable.style], ['fable', 'team']);
});

test('own model: blocks switched by hand stay, until the user asks for a change', () => {
  const own = { ...OWN, overrides: { 'opus-frontend': false, 'opus-scope': true } };
  const answer = raw({ blocks_on: ['opus-frontend', 'general-evidence'], blocks_off: ['opus-scope'] });
  assert.ok(!A.schemaFor(own).properties.blocks_on.items.enum.includes('opus-frontend'));
  assert.deepStrictEqual(A.readPlan(answer, 'x', own).overrides, { 'opus-frontend': false, 'opus-scope': true, 'general-evidence': true });
  assert.ok(A.schemaFor(own, 'frontend block on').properties.blocks_on.items.enum.includes('opus-frontend'));
  assert.deepStrictEqual(A.readPlan(answer, 'x', own, 'frontend block on').overrides, { 'general-evidence': true });
});

test('own model: a mode or style given on the command line is not changed', () => {
  const own = { ...OWN, style: 'exact', fixed: ['style', 'mode'] };
  const p = A.readPlan(raw({ style: 'normal', mode: 'interactive' }), 'x', own);
  assert.deepStrictEqual([p.style, p.mode], ['exact', 'autonomous']);
  assert.strictEqual(A.readPlan(raw({ style: 'normal' }), 'x', own, 'normal style please').style, 'normal');
});

test('blocks that belong to a style come only with that style', () => {
  // Alone they contradict the rest: exact scope against code ownership, a team lead without a team.
  const p = A.readPlan(raw({ blocks_on: ['general-exact-scope', 'general-overengineering', 'fable-team-lead', 'general-evidence'] }), 'x', { ...OWN, model: 'fable' });
  assert.deepStrictEqual(p.overrides, { 'general-evidence': true });
  assert.deepStrictEqual(A.readPlan(raw({ model: 'fable', blocks_on: ['general-exact-scope'] }), 'x').overrides, {});
});

test('the instructions say which blocks are on from the start', () => {
  const line = (id) => A.INSTRUCTIONS.split('\n').find((l) => l.startsWith('- ' + id + ' '));
  assert.match(line('fable-ownership'), /\(fable; on, but off in the exact and research styles\)/);
  assert.match(line('research-explore'), /\(all models; off, but on in the research style\)/);
  assert.match(line('fable-finishing'), /\(fable; on\)/);
  assert.match(line('opus-unattended'), /\(opus; on in autonomous mode\)/);
  assert.match(line('general-evidence'), /\(all models; off, but on in the research style\)/);
  assert.match(line('general-commit-approach'), /\(all models; off\)/);
});

test('own model: the assistant sees the setup it starts from', () => {
  const text = A.buildInput({ facts: 'f', request: 'r', own: { ...OWN, overrides: { 'opus-frontend': false, 'opus-scope': true } } });
  assert.ok(text.includes('<own>\n{"model":"opus","mode":"autonomous","style":"normal","switched_on_by_hand":["opus-scope"],"switched_off_by_hand":["opus-frontend"]}\n</own>'));
  assert.ok(!A.buildInput({ facts: 'f', request: 'r' }).includes('<own>'));
});

test('readQuestions: at most three, at most four answers, no empty ones', () => {
  const q = A.readQuestions({ questions: [{ question: ' A? ', options: ['1', '2', '3', '4', '5', ''] }, { question: '' }, null, { question: 'B?' }, { question: 'C?', options: [] }, { question: 'D?', options: [] }] });
  assert.deepStrictEqual(q.map((x) => x.question), ['A?', 'B?', 'C?']);
  assert.deepStrictEqual(q[0].options, ['1', '2', '3', '4']);
});

test('projectFacts: names only, and never .env files', () => {
  const p = path.join(dir, 'shop');
  fs.mkdirSync(path.join(p, 'src'), { recursive: true });
  fs.writeFileSync(path.join(p, '.env.local'), 'SECRET=1');
  fs.writeFileSync(path.join(p, 'notes.txt'), 'private text');
  fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({ dependencies: { react: '1' } }));
  const f = A.projectFacts(p, { files: 12 });
  assert.match(f, /Folder: shop[\s\S]*src\/[\s\S]*Source files: 12[\s\S]*react/);
  assert.ok(!/env|SECRET|private/.test(f));
  fs.mkdirSync(path.join(dir, 'new'));
  assert.match(A.projectFacts(path.join(dir, 'new')), /empty/);
});

test('the instructions name every model, effort, mode, style and block', () => {
  for (const id of [...P.MODELS.map((m) => m.key), ...P.EFFORTS, ...Object.keys(P.MODES), ...Object.keys(P.STYLES), ...P.MODULES.map((m) => m.id).filter((id) => !A.LOCKED.has(id))]) {
    assert.ok(A.INSTRUCTIONS.includes(id), id);
  }
});

test('ask: sends the request on stdin, without tools or saved sessions, and reads the answer', async () => {
  const claude = fakeClaude('good tool', "const s=JSON.parse(args[args.indexOf('--json-schema')+1]);const ok=args.includes('--safe-mode')&&args.includes('--no-session-persistence')&&args[args.indexOf('--tools')+1]===''&&s.required.length===11&&/<request>\\nsay \"hi\" & 100%\\n<.request>/.test(i);console.log('noise');console.log(JSON.stringify({structured_output:" + JSON.stringify(raw({ questions: [{ question: 'Q?', options: ['a'] }] })).replace(/"Fix it\."/, "ok?'checked':'BAD '+args.join('|')+i") + '}));');
  const r = await A.ask({ claude, workDir: dir, facts: 'Folder: x', request: 'say "hi" & 100%' }).done;
  assert.strictEqual(r.plan.prompt, 'checked');
  assert.strictEqual(r.questions.length, 1);
  const again = await A.ask({ claude, workDir: dir, facts: 'Folder: x', request: 'say "hi" & 100%', answers: [{ question: 'Q?', answer: 'a' }] }).done;
  assert.deepStrictEqual(again.questions, [], 'never asks twice');
});

test('ask: with the user\'s own model, the answer format and the plan follow it', async () => {
  const claude = fakeClaude('own', "const s=JSON.parse(args[args.indexOf('--json-schema')+1]);console.log(JSON.stringify({structured_output:{questions:[],prompt:'has model: '+('model' in s.properties)+', own: '+/<own>/.test(i),mode:'interactive',style:'exact',blocks_on:[],blocks_off:[],reason:'r'}}));");
  const { plan } = await A.ask({ claude, workDir: dir, facts: '', request: 'x', own: OWN }).done;
  assert.deepStrictEqual([plan.prompt, plan.model, plan.style], ['has model: false, own: true', 'opus', 'exact']);
});

test('ask: a refusal, an error and a cancel are reported in plain words', async () => {
  const claude = fakeClaude('bad', "console.log(JSON.stringify({is_error:true,result:'Please run /login'}));process.exitCode=1;");
  await assert.rejects(A.ask({ claude, workDir: dir, facts: '', request: 'x' }).done, /Sonnet did not answer: Please run \/login/);
  const slow = A.ask({ claude: fakeClaude('slow', 'setTimeout(()=>{},3000);'), workDir: dir, facts: '', request: 'x' });
  slow.cancel();
  await assert.rejects(slow.done, /cancelled/);
});

test('readReply: an error reply is not a plan, and a missing plan says what Sonnet said', () => {
  assert.strictEqual(A.readReply(JSON.stringify({ type: 'result', is_error: false, structured_output: raw() }), '', 0).prompt, 'Fix it.');
  assert.throws(() => A.readReply(JSON.stringify({ type: 'result', is_error: true, result: 'API Error: overloaded', structured_output: raw() }), '', 1), /Sonnet did not answer: API Error: overloaded/);
  assert.throws(() => A.readReply(JSON.stringify({ type: 'result', is_error: false, result: "I can't help with that." }), '', 0), /Sonnet made no plan\. It said: I can't help with that\./);
  assert.throws(() => A.readReply('', 'boom', null), /Sonnet did not answer: boom/);
});

test('readPlan: in Automatic, Fable falls back to medium effort when you watch and high when you leave', () => {
  assert.strictEqual(A.readPlan(raw({ model: 'fable', effort: 'none', mode: 'interactive' }), 'x').effort, 'medium');
  assert.strictEqual(A.readPlan(raw({ model: 'fable', effort: 'none', mode: 'autonomous' }), 'x').effort, 'high');
});

test('the assistant is Sonnet 5.5 at high effort', async () => {
  assert.deepStrictEqual([A.MODEL, A.EFFORT], ['claude-sonnet-5-5', 'high']);
  const claude = fakeClaude('model', "console.log(JSON.stringify({structured_output:{questions:[],prompt:args[args.indexOf('--model')+1]+' '+args[args.indexOf('--effort')+1],mode:'interactive',style:'normal',blocks_on:[],blocks_off:[],sources:'',reason:'r'}}));");
  const { plan } = await A.ask({ claude, workDir: dir, facts: '', request: 'x', own: OWN }).done;
  assert.strictEqual(plan.prompt, 'claude-sonnet-5-5 high');
});

test('research: the blocks that fit the task can be switched, the rest come with the style', () => {
  for (const id of ['research-explore', 'research-search', 'general-assessment', 'general-evidence']) assert.ok(!A.LOCKED.has(id), id);
  for (const id of ['research-structured', 'research-scale', 'research-parallel', 'research-folder', 'research-report']) assert.ok(A.LOCKED.has(id), id);
  // A codebase analysis needs no web search: the assistant can switch it off for this task.
  const p = A.readPlan(raw({ style: 'research', blocks_off: ['research-search'] }), 'x', OWN);
  assert.deepStrictEqual([p.style, p.overrides], ['research', { 'research-search': false }]);
  assert.ok(A.INSTRUCTIONS.includes('# Sources') && A.INSTRUCTIONS.includes('- research: '));
});

test('readPlan: sources are kept; an empty string means nothing in the project helps', () => {
  assert.strictEqual(A.readPlan(raw({ style: 'research', sources: ' the notes in docs/. ' }), 'x').sources, 'the notes in docs/');
  assert.strictEqual(A.readPlan(raw({ style: 'research', sources: '' }), 'x').sources, '');
  assert.strictEqual(A.readPlan(raw({ style: 'research' }), 'x').sources, undefined, 'not written: Better Claude names the folder itself');
});

test('projectFacts: folders one level down, git and file types, still names only', () => {
  const p = path.join(dir, 'lab');
  fs.mkdirSync(path.join(p, 'docs', 'papers'), { recursive: true });
  fs.mkdirSync(path.join(p, 'node_modules', 'x'), { recursive: true });
  fs.mkdirSync(path.join(p, '.git'));
  fs.writeFileSync(path.join(p, 'docs', 'plan.md'), 'secret plan text');
  fs.writeFileSync(path.join(p, 'docs', '.env'), 'SECRET=1');
  const f = A.projectFacts(p, { files: 3, types: { md: 4, pdf: 2 } });
  assert.match(f, /docs\/: papers\/, plan\.md/);
  assert.match(f, /Git repository: yes/);
  assert.match(f, /File types: 4 \.md, 2 \.pdf/);
  assert.ok(!/node_modules\/:|secret|SECRET|\.env/.test(f));
  assert.match(A.projectFacts(path.join(dir, 'new')), /Git repository: no/);
});
