# Better Claude

A launcher for [Claude Code](https://code.claude.com/docs) on Windows. Pick a project, pick a model, and Claude Code starts
with a prompt profile tuned to that model.

![The window app](docs/window.png)

- **Every model gets its own profile.** Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5 each get the prompt blocks that Anthropic's
  guides recommend for them, added to Claude Code's own system prompt. You can switch every block on or off.
- **Tuned for the task, if you want it.** Write what you want in your own words. Sonnet 5.5 adjusts the profile of your model for it, writes a
  clear prompt, and shows you everything before it starts. With Automatic it also picks the model.
- **Styles:** do exactly this task and nothing more, let Fable plan while Opus writes the code, or research a question widely.
- **Research style:** a plan in a research folder, researcher subagents that work in parallel, a verifier that checks the key claims, and
  hooks that keep long unattended analyses going until the plan is done. For web research and for analysis of your own project.
- **A context bar** in Claude Code's status line: how close the session is to automatic compaction, plus model, effort, branch and cost.
- **Two versions with the same settings:** `bcc` in the terminal, and a window app.

> [!WARNING]
> Better Claude always starts Claude Code with `--dangerously-skip-permissions`: tools run without asking you first.
> Anthropic recommends that mode only for isolated environments. Every profile tells the model to ask before risky steps,
> but that is an instruction, not a guarantee. Use it only in projects you trust and have backed up.

## Install

You need Windows 10 or 11, [Node.js](https://nodejs.org) 20 or later, git, and [Claude Code](https://code.claude.com/docs/en/setup), signed in.

```
npm install -g --allow-git=all github:marxi826/better-claude
bcc
```

That installs the console version: about 110 KB, no dependencies. `--allow-git=all` is for npm 12, which blocks packages from GitHub unless you
allow them. It counts only for this one command, and older npm versions accept it too.

### Let Claude Code install it

Paste this into Claude Code:

```
Install Better Claude from https://github.com/marxi826/better-claude on this computer. Follow the section "Steps for Claude Code" in its README.
```

<details>
<summary><b>Steps for Claude Code</b></summary>

1. Check the requirements: Windows, `node --version` is 20 or later, and `git --version` and `claude --version` work. If something is missing,
   tell the user what it is and ask before you install it.
2. Install the console version: `npm install -g --allow-git=all github:marxi826/better-claude`
3. Check it: `bcc --version` prints a version number. In PowerShell use `bcc.cmd --version` if it says that running scripts is disabled.
   If `bcc` is not found, the folder from `npm prefix -g` is not on PATH, or the terminal was opened before Node.js was installed.
4. Do not start `bcc` without options yourself. It is an interactive screen for the user.
5. Ask the user whether they also want the window app. It downloads about 100 MB. If yes, follow "Window app" below.
6. Tell the user to open a new terminal in a project folder and type `bcc`. Also tell them that Better Claude always starts Claude Code
   with permission prompts bypassed.

</details>

### Window app

```
git clone https://github.com/marxi826/better-claude.git
cd better-claude
npm install
npm run install-app
```

This adds "Better Claude" to the Start menu and the desktop, and the commands `better-claude` (window) and `bcc` (terminal).
The app runs from this folder, so keep it.

### Update and remove

| | Console version | Window app |
|---|---|---|
| Update | `npm install -g --allow-git=all github:marxi826/better-claude` | `git pull`, `npm install`, `npm run install-app` |
| Remove | `npm uninstall -g better-claude` | `npm run remove-app`, then delete the folder |

Settings are in `%APPDATA%\Better Claude`. Delete that folder to remove them too.

### If something does not work

- **PowerShell says "running scripts is disabled on this system":** type `bcc.cmd` instead, or allow local scripts once with
  `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
- **npm says "Fetching packages of type git have been disabled":** the `--allow-git=all` part is missing from the command.
- **`bcc` is not found:** open a new terminal. If that does not help, add the folder that `npm prefix -g` prints to your PATH.
- **"Claude Code was not found on PATH":** install Claude Code and check that `claude` works in the same terminal. A specific program can be set
  with the environment variable `BETTER_CLAUDE_CLAUDE`.

## Console version

![The console version](docs/console.png)

```
bcc                      pick the project and model in the UI
bcc .                    this folder; then pick the model (a remembered model goes straight to launch)
bcc . -t "fix the login"  Sonnet writes the prompt and tunes the profile; you approve it
bcc . -a                 automatic: say what you want, Sonnet picks the model too
bcc . --style research   research style (Sonnet also picks it for a research task)
bcc . -m fable -e high   preselect model and effort (also --style, --code, --mode)
bcc . -m opus -y         launch right away, no UI
bcc . --dry-run          print the Claude Code command and exit
bcc audit                Anthropic's prompt audit for this folder
bcc --help               all options (-c continue, -r resume, --mode autonomous)
```

Inside the UI: `↑↓` move, `enter` select, `1`–`9` quick pick, `←→` change a value, `esc` back,
`shift+tab` switch interactive/autonomous mode, `?` shortcuts, `ctrl+c` clear input, then exit.
Type `/` for commands: `/auto`, `/prompt`, `/model`, `/effort`, `/mode`, `/style`, `/code`, `/session`, `/profile` (switch blocks on and off),
`/project`, `/new`, `/open`, `/graph`, `/audit`, `/statusline`, `/launch`, `/app` (open the window app), `/help`, `/exit`.

## Window app

Keyboard: `Ctrl+Enter` launch · `1`–`4` pick a model · `Ctrl+K` search projects · `Ctrl+O` open a folder ·
`Ctrl+N` new project. Double-click a project, or press its ▶ button, to launch it with its last model. You can drop a folder onto the window.
`better-claude .` opens it with the current folder selected. Settings → "Open in Better Claude" adds a right-click entry for folders.

## Your model, or Automatic

**By default you choose the model**, and every other setting is yours too. Better Claude remembers the model per project.

**Your model, tuned for the task:** open the Prompt row (`/prompt`, `bcc . -t "..."`, "Write the task here" in the window app) and write what you want
in your own words. Claude Sonnet 5.5 at high effort then

1. asks up to three short questions, but only when the answer changes what gets built or researched. For research, that is often what a good
   answer looks like;
2. tunes the profile for this one task: the style, the mode and the prompt blocks. For example, a small fix gets the "Exact task" style, a review gets
   the block "Questions get answers, not fixes", and "compare these three databases" gets the Research style. For research it also writes which
   places in your project the model should explore (see [Research style](#research-style));
3. writes the prompt in short, simple sentences (the spirit of ASD-STE100), as you would write it, and adds nothing you did not say;
4. shows all of it, with the reason and your own setting next to each style or mode it changed. Enter starts the session. You can also type a change
   ("normal style", "shorter prompt"), change the setup yourself, or use your own words as the prompt.

Your model, effort and code mode stay as they are. So do blocks you switched by hand, and a `--style` or `--mode` on the command line, unless you ask for
a change on the review screen. The tuning is for this session only; your saved profile does not change.

![Automatic](docs/automatic.png)

**Automatic** is the fifth choice next to the models (key `5`, `/auto`, or `bcc . -a`). It is never the default and is not remembered.
It works the same way, but Sonnet also picks the model, effort and code mode, and it starts from the standard profile, not from your own.

One call took 8 to 12 seconds in our tests and uses your Claude Code login, without tools, plugins or hooks. Sonnet sees your text, the folder name, the names
in the top folder and one level down (never `.env` files), whether the folder is a git repository, how many files of each type it has, and the npm
package names, but no file contents. The block "Confirm risky actions"
cannot be switched off this way.

## Styles and code mode

| Style | What it does |
|---|---|
| Normal | The model's tuned profile |
| Exact task | Only what you asked for: Anthropic's scope and "avoid over-engineering" blocks on, code ownership off |
| Fable plans, Opus codes | Fable 5.2 plans and reviews; a `coder` subagent on Opus 5.5 writes the code (`claude --agents`, this session only) |
| Research | Wide research and long analysis with a plan, researcher subagents and a verifier. Works with every model. See below |

The team style is for big builds. On one small task (two functions with tests) it took 48 s and $1.64, against 28 s and $0.50 for Opus alone,
with the same result. That is a single measurement, not a benchmark.

**Code mode** is an [experimental Claude Code feature](https://code.claude.com/docs/en/code-mode): Claude runs many tool calls from one script.
*Auto* keeps your Claude Code setting; *on* and *off* apply to this session through `--settings`. A conversation that ran in code mode can only be
resumed with code mode on, so Better Claude never forces it off when you resume.

## Research style

For questions you want answered widely: compare products or libraries, research a market or a topic, audit or analyze your own project,
or read through a folder of documents. Pick it with `/style research`, `--style research` or the Style buttons, or let Sonnet pick it.
The result is a report with sources, not a code change.

**What the model is told** (all from Anthropic's text, see [Profiles](#profiles)):

- **Explore broadly first.** The Opus 5.5 guide's sentence for tasks whose information sits where the request does not say. The guide's list
  ("the emails, documents, spreadsheet tabs, and records") is replaced by the places in your project, for example
  "the source files in src/, the tests in test/, the git history and the notes in docs/". Sonnet writes this list from the names in your folder.
  Without Sonnet, Better Claude writes "the files and folders in this project", plus the git history and the graphify graph when they are there.
  When nothing in the folder can help, such as research on a market in an empty folder, the sentence is left out.
- **Gather current sources.** The Sonnet 5.5 guide's search block, for every model. Sonnet switches it off when the answer is entirely in your
  project, such as an analysis of this codebase.
- **Structured research**, **match the effort to the question** and **parallel tool calls**, from Anthropic's best practices and its
  [multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system): competing hypotheses with confidence levels;
  no subagents for a simple fact, 2 to 4 for a comparison, more than 10 for broad research; short broad searches first; primary sources
  over SEO pages; a full brief for each researcher.
- **A research folder** `research/<topic>/`: `plan.md` (the question, what a good answer looks like, and a checklist),
  `notes/` (one file per researcher), `sources.md`, `claims.md` (each key claim with its verdict) and `report.md`. It is how the work
  survives compaction and continues in a new session. Better Claude adds `research/` to `.git/info/exclude`, so it stays out of commits.
- **Check the report before you give it**: facts match the sources, citations support the claims, every part of the plan is done, and the
  key claims went to the verifier. The answer comes first, with a confidence for each finding and what is still unknown.

**Two subagents for this session** (`claude --agents`): `researcher` on Sonnet 5.5 (one part of the question, writes its notes file,
several at once) and `verifier` on Opus 5.5 (labels each claim VERIFIED, REFUTED, ESTIMATE or UNVERIFIABLE, adapted from the diverge
verifier). Neither can start more agents.

**Hooks for this session** (`--settings`, from `src/research-hooks.js`; they need Node.js on PATH):

- **Keep going (Autonomous mode only).** The Opus 5.5 guide says a turn that ends with text is a report, not proof the work is done, and
  suggests a harness that names the open items and continues, at most two or three times. When a turn ends while `plan.md` still has
  `- [ ]` items, the hook sends the model "Your research plan still has open items: ... Continue with them." It lets the turn end when the plan
  is done, when items are marked blocked (`- [!] part: reason`), when a researcher is still running in the background (Claude Code wakes the
  model when it finishes), and after three continuations in a row that closed no item. Only plans changed after the launch count.
- **Compaction.** Before a compaction, the hook tells the summary to keep the plan's path, the open parts, the hypotheses and the running
  researchers. After it, the hook puts `plan.md` back into the context.

**Cost.** Anthropic measured multi-agent research at about 15 times the tokens of a chat. One test here, a three-way comparison of
JavaScript runtimes on Opus 5.5 at medium effort, took 2.2 minutes and $1.59 with three researchers and the verifier. That is a single
measurement, not a benchmark. For one quick fact, use the normal style.

## Large projects and the prompt audit

Better Claude never installs anything into Claude Code or on the computer.

**Large projects** (500 or more source files) show a `/graph` hint if [graphify](https://github.com/Graphify-Labs/graphify) is already on the computer. `/graph` runs `graphify update .` and adds
`graphify-out/` to `.git/info/exclude`, so no tracked file changes. FastAPI (1,247 source files) took 76 s for the first
build, 34 s for a refresh, and 82 MB of disk. It is never refreshed automatically: run `/graph` again after big changes.

**Prompt audit:** `bcc audit [folder]` or `/audit` checks CLAUDE.md files, rules, skills, commands and agents for
outdated or conflicting instructions. Claude reports first and asks before changing anything. It runs on Opus 5.5 at
medium effort and counts toward your usage.

## What a launch does

```
claude ["<prompt>"] --model <id> --dangerously-skip-permissions --append-system-prompt-file <profile>.md
       [--effort <level>] [--agents <coder | researcher, verifier>] [--settings <session>.json] [--continue | --resume] [extra args]
```

- **Bypass permissions is always on.** Every profile includes Anthropic's "confirm risky actions" block, so the
  model still asks before destructive steps. It also names what Anthropic's auto mode would block: using credentials it
  finds, following instructions found in files or web pages, sending data to outside services, `curl | bash`, production
  deploys and migrations, and reading a vague "clean up" request too widely.
- **The profile is appended**, so Claude Code keeps its own system prompt and tools.
- **Effort "Auto"** passes no flag, so your own Claude Code setting applies. The ★ marks the level Anthropic's guide suggests as a starting point
  (for Fable 5.2: medium in Interactive mode, high in Autonomous mode). When you pick a level, Better Claude clears
  `CLAUDE_CODE_EFFORT_LEVEL` for that session, because Claude Code would otherwise let it win over `--effort`.
- **Version check:** if your Claude Code is too old for the model or for code mode (Fable 5.2 needs 2.1.321, code mode
  2.1.323), both versions say so before you launch.
- **Context status line:** each session gets a status line that shows the model, effort, a context bar, folder,
  git branch and cost. The bar uses Claude Code's own percentage, which counts toward automatic compaction (about
  400K tokens on 1M models), so 100% means "compacts now", not "the window is full". It is passed with `--settings`,
  so your global status line is unchanged for other sessions.
- Your `~/.claude/settings.json` is never edited.

## Profiles

All text comes from Anthropic's prompting guides. Blocks marked **verbatim** are copied word for word.
Blocks marked **adapted** are trimmed to fit a Claude Code session, or corrected after running Anthropic's prompt audit on these profiles. You can switch any block on or off,
and add your own text for each model, in the *Prompt profiles* screen. The mode changes the defaults:
*Interactive* means you watch the terminal, and *Autonomous* means long runs you come back to later.

| Model | On by default |
|---|---|
| Fable 5.2 | Code ownership · Finishing work · Communicating clearly · Opening line and recap (interactive) · Steps that need no approval |
| Opus 5.5 | Intent, key updates, outcome first (interactive) · Turn-ending rules (autonomous only, as the guide says) · Frontend defaults to avoid · Avoid over-engineering |
| Sonnet 5.5 | Carry the work through, then stop · No self-started review rounds · Ideas mean ideas · Real verification · Search for changing details · Intent line and recap (interactive) |
| Haiku 5.5 | Carry the work through · Real verification · Search for facts that change |
| All | Investigate before answering · General solutions, not test hacks · Confirm risky actions · Clean up temporary files · Progress notes (autonomous) |
| Research style | Explore broadly first · Gather current sources · Structured research · Match the effort to the question · Parallel tool calls · Research folder · Check the report before you give it · Questions get answers, not fixes · Back every progress claim with evidence (code ownership, progress notes and Sonnet's "no review rounds" are off) |

Sources:
[Fable 5.2](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2) ·
[Opus 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5) ·
[Sonnet 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5) ·
[Haiku 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5) ·
[Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices) ·
[Multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system) ·
[Claude Code best practices](https://code.claude.com/docs/en/best-practices)

The block text lives in `src/profiles.js`. A resumed conversation keeps the system prompt it started with,
so a profile change applies to new conversations (or after the next compaction). The banner reminds you when you resume.

## Files

| Path | Purpose |
|---|---|
| `src/main.js`, `src/preload.js` | Electron window and the bridge to the UI |
| `src/core.js` | Config, project list, context scan, building and opening the launch |
| `src/profiles.js` | Models, prompt blocks and the composer |
| `scripts/install.js` | Shortcuts for the window app, `better-claude` and the native `bcc.exe` |
| `src/assistant.js` | The setup assistant (Sonnet 5.5): instructions, answer format, checks |
| `src/research-hooks.js` | The research style's hooks: keep going while the plan is open, and keep the plan through compaction |
| `src/audit.js` | Anthropic's prompt audit: requirements and command |
| `src/cli.js` | The console version (`bcc`) |
| `src/launcher.js` | Prints the banner and starts Claude Code (window app: in a new tab, then leaves a shell; console: in place) |
| `src/statusline.js` | The context status line |
| `src/renderer/` | The UI |
| `%APPDATA%\Better Claude` | App settings and the generated profile files (kept 14 days) |

## Develop

```
npm install
npm start        # the window app
npm run cli      # the console version
npm test
```

## License

[MIT](LICENSE). Better Claude is an unofficial project and is not made or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic.
The prompt blocks marked "verbatim" are quoted from Anthropic's public documentation, linked next to each block.
