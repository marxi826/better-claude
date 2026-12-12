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
  const claude = fakeClaude('good tool', "const s=JSON.parse(args[args.indexOf('--json-schema')+1]);const ok=args.includes('--safe-mode')&&args.includes('--no-session-persistence')&&args[args.indexOf('--tools')+1]===''&&s.required.length===10&&/<request>\\nsay \"hi\" & 100%\\n<.request>/.test(i);console.log('noise');console.log(JSON.stringify({structured_output:" + JSON.stringify(raw({ questions: [{ question: 'Q?', options: ['a'] }] })).replace(/"Fix it\."/, "ok?'checked':'BAD '+args.join('|')+i") + '}));');
  const r = await A.ask({ claude, workDir: dir, facts: 'Folder: x', request: 'say "hi" & 100%' }).done;
  assert.strictEqual(r.plan.prompt, 'checked');
  assert.strictEqual(r.questions.length, 1);
  const again = await A.ask({ claude, workDir: dir, facts: 'Folder: x', request: 'say "hi" & 100%', answers: [{ question: 'Q?', answer: 'a' }] }).done;
  assert.deepStrictEqual(again.questions, [], 'never asks twice');
});

test('ask: a refusal, an error and a cancel are reported in plain words', async () => {
  const claude = fakeClaude('bad', "console.log(JSON.stringify({is_error:true,result:'Please run /login'}));process.exitCode=1;");
  await assert.rejects(A.ask({ claude, workDir: dir, facts: '', request: 'x' }).done, /Haiku did not answer: Please run \/login/);
  const slow = A.ask({ claude: fakeClaude('slow', 'setTimeout(()=>{},3000);'), workDir: dir, facts: '', request: 'x' });
  slow.cancel();
  await assert.rejects(slow.done, /cancelled/);
});
