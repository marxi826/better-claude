'use strict';
// Finds the projects on this computer, and the one that a request is about. Everything here is local: names of folders,
// and the first lines of a README. Nothing is sent anywhere.
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLACES = ['', 'projects', 'code', 'dev', 'src', 'repos', 'git', 'workspace', 'source/repos', 'Documents', 'Documents/GitHub', 'Desktop'];
const MARKS = new Set(['.git', 'package.json', 'pyproject.toml', 'requirements.txt', 'setup.py', 'cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'gemfile',
  'pubspec.yaml', 'cmakelists.txt', 'deno.json', 'claude.md', 'agents.md', 'project.godot']);
const MARK_END = /\.(sln|slnx|csproj|fsproj|vcxproj|uproject)$/i;
const SKIP = new Set(['appdata', 'node_modules', 'downloads', 'onedrive', 'application data', 'local settings', 'my documents']);
const MAX = 200;
// A dated or named copy of another project, such as my-app-backup-2026-10-29.
const COPY = /(^|[-_ .])(backup|bak|copy|safepoint|old)([-_ .\d]|$)|\d{8}|\d{4}-\d{2}-\d{2}/i;

const entries = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

// What the project is, in its own words: the description in package.json, or the first real line of the README.
function about(dir, names) {
  const read = (n) => { try { const fd = fs.openSync(path.join(dir, n), 'r'); try { const b = Buffer.alloc(6000); return b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0)); } finally { fs.closeSync(fd); } } catch { return ''; } };
  if (names.includes('package.json')) {
    const m = read('package.json').match(/"description"\s*:\s*"((?:[^"\\]|\\.)+)"/);
    if (m) return m[1].slice(0, 200);
  }
  const readme = names.find((n) => /^readme(\.(md|txt|rst))?$/i.test(n));
  if (!readme) return '';
  const lines = read(readme).replace(/<!--[\s\S]*?-->|<[^>]+>|!\[[^\]]*\]\([^)]*\)|\ufeff/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').split('\n').map((l) => l.replace(/^[#>*\s-]+/, '').trim()).filter((l) => /[a-z]{3}/i.test(l) && !/^[=\s-]+$/.test(l));
  return lines.slice(0, 2).join('. ').slice(0, 200);
}

function findProjects({ home = os.homedir(), extra = [] } = {}) {
  const found = new Map();
  for (const root of [...PLACES.map((p) => path.join(home, p)), ...extra.filter(Boolean)]) {
    for (const e of entries(root)) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name.startsWith('$') || SKIP.has(e.name.toLowerCase())) continue; // links are no directories here
      const dir = path.join(root, e.name);
      const key = path.resolve(dir).toLowerCase();
      if (found.has(key) || found.size >= MAX) continue;
      const names = entries(dir).map((x) => x.name);
      if (!names.some((n) => MARKS.has(n.toLowerCase()) || MARK_END.test(n))) continue;
      let touched = 0;
      for (const f of ['.git/logs/HEAD', '']) { try { touched = Math.max(touched, fs.statSync(path.join(dir, f)).mtimeMs); } catch { /* not there */ } }
      found.set(key, { path: path.resolve(dir), name: e.name, about: about(dir, names), touched });
    }
  }
  const all = [...found.values()];
  return all.filter((p) => !all.some((o) => o !== p && p.name.length > o.name.length && p.name.toLowerCase().startsWith(o.name.toLowerCase()) && COPY.test(p.name.slice(o.name.length))));
}

// ---------------------------------------------------------------- which one is meant
const STOP = new Set(('the and for with that this from into have has make add fix app new project code file files please want need when then does not work works working '
  + 'you your can could should would like about some all more please change update build create use using get set run test tests page better').split(' '));
const flat = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const words = (s) => s.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w));

// The projects that a request can be about, the best one first. The whole name counts most, then a part of it, then its description.
function rank(text, projects) {
  const said = new Set(words(text)), all = flat(text);
  const has = (w) => said.has(w) || said.has(w + 's') || (w.endsWith('s') && said.has(w.slice(0, -1)));
  return projects.map((p) => {
    const name = flat(p.name);
    const parts = new Set(words(p.name));
    let score = name.length >= 4 && all.includes(name) ? 10 : 0;
    for (const w of parts) if (has(w)) score += 3;
    for (const w of new Set(words(p.about || ''))) if (!parts.has(w) && has(w)) score += 1;
    return { p, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.p);
}

// For a session that starts in a folder above the projects, such as the home folder. Only paths: the words of a README
// stay out, because they would become instructions.
function toPrompt(projects) {
  if (!projects.length) return '';
  return [
    '# Projects on this computer',
    'This session started in a folder that is not one project. These are the projects:',
    ...projects.slice(0, 80).map((p) => '- ' + p.path.replace(/\\/g, '/')),
    'When the request is about one of them, work in that folder instead of searching the whole disk, and first read its CLAUDE.md or AGENTS.md if it has one: it does not load by itself here.',
  ].join('\n');
}

module.exports = { findProjects, rank, toPrompt, about };
