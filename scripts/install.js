'use strict';
// Installs the bcc command for a cloned copy of Better Claude (npm install -g needs none of this).
// It puts bcc and better-claude-cli in ~/.local/bin, running src/cli.js from this folder.
// It also removes what the window app of version 1 left behind.
//   npm run install-bcc    install
//   npm run remove-bcc     remove everything this script created
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const appDir = path.resolve(__dirname, '..');
const icon = path.join(appDir, 'assets', 'icon.ico');
const cliScript = path.join(appDir, 'src', 'cli.js');
const remove = process.argv.includes('--remove');

const binDir = path.join(os.homedir(), '.local', 'bin');
const consoleNames = ['bcc', 'better-claude-cli'];
const consoleFiles = consoleNames.flatMap((n) => [path.join(binDir, n + '.exe'), path.join(binDir, n + '.cmd')]);

function shellFolder(name) {
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', '[Environment]::GetFolderPath("' + name + '")'], { encoding: 'utf8' }).trim();
}

// The window app (version 1) added Start menu and desktop shortcuts, a "better-claude" command,
// and optionally a right-click entry for folders. They point at files that are gone now.
function removeWindowApp() {
  const links = ['Programs', 'Desktop'].map(shellFolder).filter(Boolean).map((dir) => path.join(dir, 'Better Claude.lnk'));
  for (const f of [...links, path.join(binDir, 'better-claude.cmd')]) if (fs.existsSync(f)) { fs.unlinkSync(f); console.log('removed', f); }
  for (const key of ['HKCU\\Software\\Classes\\Directory\\shell\\BetterClaude', 'HKCU\\Software\\Classes\\Directory\\Background\\shell\\BetterClaude']) {
    try { execFileSync('reg.exe', ['delete', key, '/f'], { stdio: 'ignore' }); console.log('removed', key); } catch { /* not there */ }
  }
}

removeWindowApp();
if (remove) {
  for (const f of consoleFiles) if (fs.existsSync(f)) { fs.unlinkSync(f); console.log('removed', f); }
  process.exit(0);
}
fs.mkdirSync(binDir, { recursive: true });

// A tiny native bcc.exe when the Windows C# compiler exists (a .cmd shim can show
// "Terminate batch job (Y/N)?" after Ctrl+C), else a .cmd.
const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const source = [
  'using System;',
  'using System.Diagnostics;',
  'using System.Text;',
  'static class Program {',
  '  const string Node = @"' + process.execPath + '";',
  '  const string Script = @"' + cliScript + '";',
  '  static string Quote(string a) {',
  '    if (a.Length > 0 && a.IndexOfAny(new[] { \' \', \'\\t\', \'"\' }) < 0) return a;',
  '    var sb = new StringBuilder("\\"");',
  '    int bs = 0;',
  '    foreach (char c in a) {',
  '      if (c == \'\\\\\') { bs++; continue; }',
  '      if (c == \'"\') { sb.Append(\'\\\\\', bs * 2 + 1); sb.Append(\'"\'); bs = 0; continue; }',
  '      sb.Append(\'\\\\\', bs); bs = 0; sb.Append(c);',
  '    }',
  '    sb.Append(\'\\\\\', bs * 2); sb.Append(\'"\');',
  '    return sb.ToString();',
  '  }',
  '  static int Main(string[] args) {',
  '    Console.CancelKeyPress += (s, e) => { e.Cancel = true; };',
  '    var line = new StringBuilder(Quote(Script));',
  '    foreach (var a in args) line.Append(\' \').Append(Quote(a));',
  '    var psi = new ProcessStartInfo(System.IO.File.Exists(Node) ? Node : "node", line.ToString()) { UseShellExecute = false };',
  '    try { using (var p = Process.Start(psi)) { p.WaitForExit(); return p.ExitCode; } }',
  '    catch (Exception e) { Console.Error.WriteLine("bcc: could not start Node.js: " + e.Message); return 1; }',
  '  }',
  '}',
].join('\r\n');

let exeOk = false;
if (fs.existsSync(csc) && !/"/.test(process.execPath + cliScript)) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bcc-'));
  const src = path.join(tmp, 'bcc.cs');
  const exe = path.join(tmp, 'bcc.exe');
  fs.writeFileSync(src, source);
  try {
    execFileSync(csc, ['/nologo', '/target:exe', '/optimize+', '/out:' + exe, ...(fs.existsSync(icon) ? ['/win32icon:' + icon] : []), src], { stdio: 'pipe' });
    for (const n of consoleNames) {
      const target = path.join(binDir, n + '.exe');
      try { fs.copyFileSync(exe, target); } catch (e) {
        if (!fs.existsSync(target)) throw e;
        console.log('note: ' + target + ' is in use, kept the existing one.');
      }
    }
    exeOk = true;
  } catch (e) {
    console.log('note: could not compile bcc.exe (' + String(e.stdout || e.message).trim().split(/\r?\n/)[0] + '); using .cmd files instead.');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
for (const n of consoleNames) {
  const cmd = path.join(binDir, n + '.cmd');
  if (exeOk) { if (fs.existsSync(cmd)) fs.unlinkSync(cmd); }
  else fs.writeFileSync(cmd, '@"' + process.execPath + '" "' + cliScript + '" %*\r\n');
  console.log('command ', path.join(binDir, n + (exeOk ? '.exe' : '.cmd')));
}

const onPath = (process.env.PATH || '').split(';').some((p) => p && path.resolve(p).toLowerCase() === path.resolve(binDir).toLowerCase());
if (!onPath) console.log('note: ' + binDir + ' is not on PATH, so the commands need the full path.');
