'use strict';
// Keeps Better Claude itself up to date. The newest version is what package.json on GitHub's main branch says.
//   npm install -g ...   installs it again from GitHub
//   a cloned folder      git pull, only on main and without changes of your own; anything else is left alone
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const REPO = 'marxi826/better-claude';
const ROOT = path.join(__dirname, '..');
const VERSION = require('../package.json').version;
const PULL = 'git pull';
const INSTALL = 'npm install -g --allow-git=all github:' + REPO;

function newer(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split('.').map((n) => parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

const kindOf = (root = ROOT) => (fs.existsSync(path.join(root, '.git')) ? 'git' : /[\\/]node_modules[\\/]/.test(root + path.sep) ? 'npm' : 'copy');

// The version on GitHub. Sends nothing but the request itself.
function latest(url = 'https://raw.githubusercontent.com/' + REPO + '/main/package.json') {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 5000, headers: { 'User-Agent': 'better-claude' } }, (res) => {
      let body = '';
      res.setEncoding('utf8').on('data', (d) => { body += d; }).on('end', () => {
        try {
          const { version } = res.statusCode === 200 ? JSON.parse(body) : {};
          if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('GitHub gave no version (status ' + res.statusCode + ')');
          resolve(version);
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('GitHub did not answer in time')));
    req.on('error', reject);
  });
}

function exec(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => execFile(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 180000, ...opts }, (e, out, err) =>
    (e ? reject(new Error((String(err).trim().split('\n').pop() || e.message).slice(0, 200))) : resolve(out.trim()))));
}

// Installs the newest version. Throws, with nothing changed, when that is not safe.
async function apply({ root = ROOT, kind = kindOf(root), run = exec } = {}) {
  if (kind === 'git') {
    const git = (...a) => run('git', a, { cwd: root, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (await git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') throw new Error('this copy is on another branch than main');
    if (await git('status', '--porcelain')) throw new Error('this copy has changes of your own');
    await git('fetch', '-q', 'origin', 'main');
    try { await git('merge', '-q', '--ff-only', 'FETCH_HEAD'); } catch { throw new Error('this copy has commits of its own'); }
  } else if (kind === 'npm') {
    await run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', INSTALL], {});
  } else throw new Error('this copy was not installed with npm or git');
}

// { status: 'current' | 'updated' | 'available', version, why, how }. install: false only looks.
async function update({ install = true, current = VERSION, root = ROOT, kind = kindOf(root), getLatest = latest, run = exec } = {}) {
  const version = await getLatest();
  if (!newer(version, current)) return { status: 'current', version: current };
  const how = kind === 'git' ? PULL : INSTALL;
  if (!install) return { status: 'available', version, how };
  try { await apply({ root, kind, run }); return { status: 'updated', version }; } catch (e) { return { status: 'available', version, why: e.message, how }; }
}

module.exports = { newer, kindOf, latest, apply, update };
