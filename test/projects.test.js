'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../src/projects');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-home-'));
const make = (rel, files) => { for (const [f, text] of Object.entries(files)) { const p = path.join(home, rel, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); } };
make('PhotoFrame', { 'README.md': '<p align="center"><img src="x"></p>\n# PhotoFrame\n\nEditor for [voiceover](http://x) videos with subtitles.\n' });
make('PhotoFrame/.git', { HEAD: 'ref: refs/heads/main' });
make('PhotoFrame-backup-2026-10-29', { 'package.json': '{}' });
make('price-radar', { 'pyproject.toml': '', 'README.md': '# price-radar\nFinds prices early.' });
make('projects/shop', { 'package.json': '{"name":"shop","description":"Web shop for shoes"}' });
make('code/tool', { 'Tool.sln': '' });
make('Pictures', { 'a.png': '' });
make('AppData', { 'package.json': '{}' });
make('.hidden', { 'package.json': '{}' });
make('extra/elsewhere', { 'go.mod': '' });

test('finds project folders in the usual places, and no copies, hidden or system folders', () => {
  const found = F.findProjects({ home, extra: [path.join(home, 'extra')] });
  assert.deepStrictEqual(found.map((p) => p.name).sort(), ['PhotoFrame', 'elsewhere', 'price-radar', 'shop', 'tool']);
  const by = Object.fromEntries(found.map((p) => [p.name, p]));
  assert.strictEqual(by.PhotoFrame.about, 'PhotoFrame. Editor for voiceover videos with subtitles.');
  assert.strictEqual(by.shop.about, 'Web shop for shoes');
  assert.ok(by.shop.touched > 0);
  assert.deepStrictEqual(F.findProjects({ home: path.join(home, 'nowhere') }), []);
});

test('a request leads to the project it names, or whose description it fits', () => {
  const found = F.findProjects({ home });
  const first = (text) => (F.rank(text, found)[0] || {}).name;
  assert.strictEqual(first('fix the export in photoframe'), 'PhotoFrame');
  assert.strictEqual(first('the photo frame timeline is slow'), 'PhotoFrame');
  assert.strictEqual(first('price radar misses alerts'), 'price-radar');
  assert.strictEqual(first('change the shoes on the front page'), 'shop');
  assert.strictEqual(first('write a poem'), undefined);
});

test('the list for a session in the home folder has paths only, no words from the projects', () => {
  const text = F.toPrompt(F.findProjects({ home }));
  assert.match(text, /^# Projects on this computer/);
  assert.ok(text.includes('/PhotoFrame') && !text.includes('voiceover') && !text.includes('shoes'));
  assert.strictEqual(F.toPrompt([]), '');
});
