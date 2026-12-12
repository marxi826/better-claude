'use strict';
// Creates Start Menu and Desktop shortcuts for the window app, and the terminal
// commands: "better-claude" (window app) and "bcc" / "better-claude-cli" (console).
//   npm run install-app    install (after "npm install")
//   npm run remove-app     remove everything this script created
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const appDir = path.resolve(__dirname, '..');
const electron = path.join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const icon = path.join(appDir, 'assets', 'icon.ico');
const cliScript = path.join(appDir, 'src', 'cli.js');
const remove = process.argv.includes('--remove');

function shellFolder(name) {
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', '[Environment]::GetFolderPath("' + name + '")'], { encoding: 'utf8' }).trim();
}
const links = ['Programs', 'Desktop'].map(shellFolder).filter(Boolean).map((dir) => path.join(dir, 'Better Claude.lnk'));
const binDir = path.join(os.homedir(), '.local', 'bin');
const guiShim = path.join(binDir, 'better-claude.cmd');
const consoleNames = ['bcc', 'better-claude-cli'];
const consoleFiles = consoleNames.flatMap((n) => [path.join(binDir, n + '.exe'), path.join(binDir, n + '.cmd')]);

if (remove) {
  for (const f of [...links, guiShim, ...consoleFiles]) if (fs.existsSync(f)) { fs.unlinkSync(f); console.log('removed', f); }
  process.exit(0);
}

if (!fs.existsSync(electron)) {
  const fetch = path.join(appDir, 'node_modules', 'electron', 'install.js');
  if (!fs.existsSync(fetch)) {
    console.error('Run "npm install" in ' + appDir + ' first.');
    process.exit(1);
  }
  console.log('Downloading Electron for the window app, about 100 MB...');
  execFileSync(process.execPath, [fetch], { stdio: 'inherit' });
}

// ---- window app: shortcuts + "better-claude" command
const ps = (s) => "'" + s.replace(/'/g, "''") + "'";
for (const lnk of links) {
  const script = [
    '$s = (New-Object -ComObject WScript.Shell).CreateShortcut(' + ps(lnk) + ')',
    '$s.TargetPath = ' + ps(electron),
    '$s.Arguments = ' + ps('"' + appDir + '"'),
    '$s.WorkingDirectory = ' + ps(appDir),
    '$s.IconLocation = ' + ps(icon),
    '$s.Description = ' + ps('Launch Claude Code with a prompt profile tuned to the model'),
    '$s.Save()',
  ].join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { stdio: 'inherit' });
  console.log('shortcut', lnk);
}
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(guiShim, '@echo off\r\nstart "" "' + electron + '" "' + appDir + '" %*\r\n');
console.log('command ', guiShim);

// ---- console version: a tiny native bcc.exe when the Windows C# compiler exists
// (a .cmd shim can show "Terminate batch job (Y/N)?" after Ctrl+C), else a .cmd.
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
    execFileSync(csc, ['/nologo', '/target:exe', '/optimize+', '/out:' + exe, '/win32icon:' + icon, src], { stdio: 'pipe' });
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
