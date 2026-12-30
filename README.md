# Better Claude

`bcc` is a terminal launcher for [Claude Code](https://code.claude.com/docs) on Windows. Pick a project, pick a model, and Claude Code
starts in the same terminal with a prompt profile tuned to that model.

![bcc in the terminal](docs/console.png)

- **Every model gets its own profile.** Fable 5.2, Opus 5.6, Sonnet 5.6 and Haiku 5.5 each get the prompt blocks that Anthropic's
  guides recommend for them, added to Claude Code's own system prompt. You can switch every block on or off.
- **A real brief instead of a quick prompt.** Write what you want in your own words. Opus 5.6 asks what only you can know, then writes the
  goal, what "done" means, who reviews the work and the deadline. A small fix stays one line. You see and change everything before it starts.
- **Every session knows the project.** Opus 5.6 reads a project once and draws a map: what is where, how it works together, where to change things.
  Every new session starts with it. In our test Claude then needed 40% fewer tool calls and 25% less time to find the right code.
- **Deadlines that Claude can check.** The status line counts down, Claude is told when time gets short, and you can change the deadline in the middle of a session.
- **Follow-ups.** `/followup` turns "make it nicer" into a specific next message for the last conversation.
- **Styles:** do exactly this task and nothing more, let Fable plan while Opus writes the code, or research a question widely.
- **Research style:** a plan in a research folder, researcher subagents that work in parallel, a verifier that checks the key claims, and
  hooks that keep long unattended analyses going until the plan is done. For web research and for analysis of your own project.
- **A context bar** in Claude Code's status line: how close the session is to automatic compaction, plus model, effort, branch and cost.

> [!WARNING]
> Better Claude starts Claude Code in Anthropic's [auto mode](https://code.claude.com/docs/en/permission-modes): it works without constant questions, and a
> classifier blocks actions that look dangerous. It is a good safety net, not a guarantee. `/permissions bypass` turns all checks off
> (`--dangerously-skip-permissions`), which Anthropic recommends only for isolated environments. Keep backups.

## Install

You need Windows 10 or 11, [Node.js](https://nodejs.org) 20 or later, git, and [Claude Code](https://code.claude.com/docs/en/setup), signed in.

```
npm install -g --allow-git=all github:marxi826/better-claude
bcc
```

That installs `bcc`: about 90 KB, no dependencies. `--allow-git=all` is for npm 12, which blocks packages from GitHub unless you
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
2. Install it: `npm install -g --allow-git=all github:marxi826/better-claude`
3. Check it: `bcc --version` prints a version number. In PowerShell use `bcc.cmd --version` if it says that running scripts is disabled.
   If `bcc` is not found, the folder from `npm prefix -g` is not on PATH, or the terminal was opened before Node.js was installed.
4. Do not start `bcc` without options yourself. It is an interactive screen for the user.
5. Tell the user to open a new terminal in a project folder and type `bcc`. Also tell them that Better Claude starts Claude Code
   in auto mode, so most tools run without asking.

</details>

### Update and remove

- **Update:** bcc looks for a newer version on GitHub at every start and installs it in the background. The header tells you, and `/update` restarts
  bcc with it. `bcc update` does it by hand, `/update off` turns it off. A cloned folder is updated only when it is on `main` and has no changes
  of your own.
- **Remove:** `npm uninstall -g better-claude`. Settings are in `%APPDATA%\Better Claude`. Delete that folder to remove them too.
- **Coming from the window app (version 1):** version 2 is terminal only. In the folder you cloned, run `git pull`, then
  `npm run install-bcc`. It removes the app's Start menu and desktop shortcuts, the `better-claude` command and the folder
  right-click entry, and keeps `bcc` working from that folder. Your projects, profiles and settings stay as they are.

### If something does not work

- **PowerShell says "running scripts is disabled on this system":** type `bcc.cmd` instead, or allow local scripts once with
  `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
- **npm says "Fetching packages of type git have been disabled":** the `--allow-git=all` part is missing from the command.
- **`bcc` is not found:** open a new terminal. If that does not help, add the folder that `npm prefix -g` prints to your PATH.
- **"Claude Code was not found on PATH":** install Claude Code and check that `claude` works in the same terminal. A specific program can be set
  with the environment variable `BETTER_CLAUDE_CLAUDE`.

## Usage

```
bcc                      pick the project and model in the UI
bcc .                    this folder; then pick the model (a remembered model goes straight to launch)
bcc . -t "fix the login"  Opus asks what it needs, writes the prompt and tunes the profile; you approve it
bcc . -t "..." --time 2h  the same, with your deadline
bcc . -c -t "nicer"      a follow-up for the last conversation in the folder
bcc . -a                 automatic: say what you want, Opus picks the model too
bcc map                  make or update the map of this project and print it
bcc check                run the checks of this project
bcc update               update Better Claude itself
bcc . --style research   research style (Opus also picks it for a research task)
bcc . -m fable -e high   preselect model and effort (also --style, --code, --mode)
bcc . -m opus -y         launch right away, no UI
bcc . --dry-run          print the Claude Code command and exit
bcc . --agents "review fable xhigh, subagents low"   the subagents, for this session
bcc audit                Anthropic's prompt audit for this folder
bcc --help               all options (-c continue, -r resume, --mode autonomous)
```

Inside the UI: `↑↓` move, `enter` select, `1`–`9` quick pick, `←→` change a value, `esc` back,
`shift+tab` switch interactive/autonomous mode, `?` shortcuts, `ctrl+c` clear input, then exit.
Type `/` for commands: `/auto`, `/prompt`, `/followup`, `/time`, `/map`, `/check`, `/model`, `/effort`, `/agents`, `/mode`, `/style`, `/code`, `/session`, `/profile` (switch blocks on and off),
`/project`, `/new`, `/open`, `/graph`, `/audit`, `/statusline`, `/launch`, `/help`, `/exit`.

## Your model, or Automatic

**By default you choose the model**, and every other setting is yours too. Better Claude remembers the model per project.

**Your model, with a prepared prompt:** open the Prompt row (`/prompt` or `bcc . -t "..."`) and write what you want
in your own words. Claude Opus 5.6 at medium effort then

1. judges the size. A small task gets no questions and a short prompt. For a big one it asks up to four short questions: what it is for, how you will
   judge it, what must not change, how long it may take. A second round comes only when an answer opened something new. "Decide for me" is always an answer;
2. writes the brief (see below), in short, simple sentences (the spirit of ASD-STE100), and adds no requirement you did not give. What it had to guess, it
   says in the reason;
3. tunes the profile for this one task: the style, the mode and the prompt blocks. For example, a small fix gets the "Exact task" style, and "compare
   these three databases" gets the Research style. For research it also writes which places in your project the model should explore
   (see [Research style](#research-style));
4. shows all of it, with your own setting next to each style or mode it changed. Enter starts the session. `←→` changes the deadline and the review,
   page up/down reads a long prompt. You can also type a change ("2 hours", "no critic", "also in Czech"), change the setup yourself, or use your own words.

Your model and code mode stay as they are. The effort is chosen for the task only when yours is on `auto`: medium for building, high for research, data and
hard bugs, xhigh for long open questions. An effort you picked stays. So do blocks you switched by hand, and a `--style`, `--mode` or `--time` on the command line, unless you
ask for a change on the review screen. The tuning is for this session only; your saved profile does not change.

**Automatic** is the fifth choice next to the models (key `5`, `/auto`, or `bcc . -a`). It is never the default and is not remembered.
It works the same way, but Opus also picks the model, effort and code mode, and it starts from the standard profile, not from your own.

One call took 5 to 13 seconds in our tests and uses your Claude Code login, without tools, plugins or hooks. Opus sees your text, the folder name, the names
in the top folder and one level down (never `.env` files), whether the folder is a git repository, how many files of each type it has, and the npm
package names. When the project has a map, it sees that too, but no file contents. For a follow-up it also sees the message that Better Claude last prepared for the folder, which is kept in the
settings file on your computer. The block "Confirm risky actions" cannot be switched off this way.

![The review screen with the prompt, the deadline and the review](docs/review.png)

### What is in a brief

Anthropic's [Opus 5.6 playbook](https://claude.dev/blog/getting-the-most-out-of-opus-5-6/) says to hand over the full problem with a way to check the result,
to say how much time there is, and to leave the way open. So the first message has these parts, and only the ones the task needs:

| Part | What it says |
|---|---|
| Prompt | The goal and why, what the result must do, what to work from, what must stay the same, and how you will judge it. No steps, no "you are an expert". Visual work ends with "Make visuals look better.", which improved most visuals in Anthropic's tests |
| Done means | The end state, and a check the model can run or see itself: tests, a build, times before and after, screenshots |
| Review | *none* · *fresh reviewer*: a new subagent compares the result with your request · *picky critic*: a draft, a critique by a new subagent, and a second pass, two rounds at most. For what people will look at |
| Deadline | "You have 2 hours from now (the command timeleft prints what is left)." It is a request, not a hard stop: the session is not ended for you. A `/goal` counts as reached when the time is up |

In Autonomous mode the message also says that nobody will answer. When it has a "done", it starts as a
[`/goal`](https://code.claude.com/docs/en/goal): Claude Code checks after every turn whether the goal is met and sends the model back to work when it is
not. The Research style has its own hook for that. Claude Code accepts at most 4,000 characters for a goal. A longer message goes into a file that Claude reads first, and the goal
keeps the "done" and the deadline.

### Follow-ups

"Prompts are rarely one-and-done", says the same playbook: the best results came from a second message with clear, specific points. `/followup`,
`bcc . -c -t "..."`, or "continue last" with the Prompt row prepare that message. If you only write "make it better", Opus asks what bothers you, what to keep and
how far to go. The conversation continues with the profile it started with. Opus also sees the message that conversation started with, but only when bcc started it and no other conversation came after it.

With "pick from list" (`-r`) a prepared prompt is a follow-up too: you pick the conversation when Claude Code starts, and it gets the message.

## The deadline during a session

Every session that bcc starts can get, change or lose a deadline while it runs. Just write it in your message:

| You write | What happens |
|---|---|
| "you have 30 minutes", "deadline 1h", "finish it in 2 hours" | A new deadline from now |
| "another 30 minutes", "1 more hour" | Added to what is left |
| "no deadline", "remove the deadline" | Removed. Only as an order of its own: "do not remove the deadline" and "a task with no deadline" change nothing |
| anything else, after the time is up | The old deadline is over, so Claude does not stop early |
| `!timeleft 45m` (also `+30m`, `none`) | The same without a message to Claude |

A time that belongs to the task, such as "add 1h timeframe", changes nothing. When the wording is unclear, Claude decides and sets the deadline itself.
A line under your message confirms each change, and the status line shows the time left. Claude is told once when a fifth of the time is left (2 to 10
minutes) and once when it is up. The deadline stays a request, not a hard stop. When it is up, bcc starts no more project checks and does not send a research session back to work. It tells you what is still open.

## The next task in the same session

These commands work inside Claude Code, in sessions that bcc started:

- **`/next <what you want>`** Claude looks at the project, asks only what you alone can know, says what it will do and how it will prove it, and starts.
  It picks the effort for that task: medium for nearly all coding, high or xhigh for research, data, security and hard bugs. Afterwards your own level is back.
  A time limit in your words ("you have 40 minutes") counts too. If the task has nothing to do with the conversation, it offers a clean start.
- **`/fresh [what comes next]`** Claude writes a handover: the goal, the state, your decisions, what did not work, and a good prompt for the next step. Then type
  `/clear` and `go`. The new conversation starts with the handover instead of the whole history, which is cheaper and keeps failed attempts out.

After two failed corrections of the same problem, Claude offers `/fresh` by itself. When you give the same correction twice, it offers to write it into the project's CLAUDE.md.

### What Claude remembers in a long session

The context has room for 1M tokens, but Claude Code compacts it near 400K, because every request sends all of it again. Compacting replaces the conversation with a summary.
So that nothing important gets lost, bcc tells the summary what to keep, and afterwards gives Claude your own messages again, word for word (up to about 8,000 characters:
the first one and the newest), with the path of the full conversation to look details up. `/autocompact 700k` in Claude Code compacts later, at a higher cost.

## Subagents

Every session gets a `reviewer`, and in the Normal style with Opus or Fable also a `worker` (`claude --agents`, this session only).

| Subagent | Standard | When |
|---|---|---|
| `worker` | Opus 5.6, medium | A longer task has parts that do not wait for each other. Two to four at the same time, with short briefs |
| `reviewer` | Opus 5.6, xhigh | Very hard or risky work, when it is unclear that something behaves as it should, or when you ask. Not for every worker |
| `coder` | Opus 5.6, medium | Writes the code in the style where Fable plans |
| `researcher`, `verifier` | Sonnet 5.6, medium; Opus 5.6, xhigh | Research style |
| others | the main model (Opus 5.6 under Fable), medium | Subagents without settings of their own, such as `general-purpose`. Explore and Plan take the effort, but Claude Code picks their model |

**You can change the model and effort of each one:** the Agents row, or `/agents`. `1`–`4` picks the model, `←→` the effort, `0` goes back to the standard. In one line:

- `/agents review fable xhigh, subagents low` for all projects, until you change it. `subagents` means the ones that do the work, not the reviewer and the verifier.
- `/agents standard` puts everything back, `/agents review standard` only the reviewer.
- `bcc . --agents "review fable max"` for one session.

A block that you switch off in the profile, such as *Always the full version* or the web search of the Research style, is off for the subagents too.

The main model stays as it is, and Claude is told not to choose another model or effort for a subagent unless you ask. The banner at the start names what differs from the standard.
A reviewer on another model than the one that did the work does not share its blind spots, but Fable costs more. While a session runs, `/tasks` in Claude Code shows what each subagent runs on.

Measured on one task, a library with five separate modules, with Opus 5.6 at high effort as the lead:

| | Runs | Time | Cost | Hidden checks passed |
|---|---|---|---|---|
| Claude alone | 4 | 9 to 11.5 minutes | $2.09 to $2.71 | 26 of 26 |
| With workers | 2 | 3.5 to 4 minutes | $2.20 to $2.41 | 26 of 26 |

A small fix used no workers, and a wallet with real money got one review. Long briefs undo the gain: in two runs where the lead wrote page-long
briefs, the workers took as long as Claude alone and cost twice as much.

## Project checks

The map tells Claude where things are. The checks tell it whether the work is good.

`/check`, the Checks row, or `bcc check`. When you open a project for the first time, Opus 5.6 reads it and finds the commands that show whether it still works: tests,
build, type check. You see the list, and Enter runs each command once and turns on the ones that pass. From then on:

- **When Claude changed files and wants to stop, the checks run.** If one fails, Claude gets its output and goes on, three times at most. Then it stops, and you see which one
  still fails. Changes to texts and pictures do not count (lockfiles, package lists and skills do), and without a new change nothing runs.
- **The status line shows the last result**, `✓ checks` or `× tests`. The tick means that every check passed on the files as they are. When there was no time for one, it says
  `2/3 checks · not run: lint`, and that one runs first next time. When a file changed while they ran, it says `checks out of date`, and they run again.
- **A changed script waits for you.** `npm test` stays the same when the script behind it changes. So bcc remembers the npm scripts (with pre and post), script files and Makefile
  behind each check. When one changes, only that check waits, and `/check` shows the old and the new line. Enter allows it. Test code itself is not compared, because it changes all the time.
- **Claude knows about them**, so it does not run everything a second time before it finishes.
- **Claude is never stuck.** It can stop to ask you something, to say that a check itself is wrong, or because the time is up.
- **Off by itself:** a check that failed before Claude touched anything, or that takes longer than two minutes. Space turns it on or off.

Nothing runs before you have seen it, because these commands run on your computer outside of Claude's permission check. The list is kept in `%APPDATA%\Better Claude\checks`,
not in your project. `/check new` looks again, `/check off` turns it off. Not in the Research style. `bcc check` runs them in a terminal and ends with exit code 1 when one fails.

This follows Anthropic's [Rethinking Claude Code best practices](https://claude.dev/blog/rethinking-claude-code-best-practices/): put the checks that have to run in a hook, send the
failure back, and give up after three tries.

## Your projects

bcc finds the projects in your home folder and in the usual places next to it (`projects`, `code`, `repos`, `Documents`, `Desktop` and a few more), without a model and without
sending anything. Copies such as `my-app-backup-2026-10-29` are left out.

- **Write what you want to do** on the first screen: "fix the export in photoframe". The project it is about comes first, and Enter opens it with your text as the request.
- **In the home folder the projects come first**, because only a project has its map, its checks and its CLAUDE.md. The home folder itself is number 9.
- **A session that starts in the home folder anyway** gets the list of the projects, so Claude goes to the right folder instead of searching the disk.

## Project map

![The project map in bcc](docs/map.png)

`/map`, the Map row, or `bcc map`. Opus 5.6 at medium effort reads the project and writes down what is where, how the parts work together, where to start
for common changes, the commands, and what is easy to get wrong. Better Claude checks that every path exists, shows the map as a tree, and puts it into the prompt of
every new session.

- **When.** The first new session in a project makes it, in about 1 to 2 minutes. It is read while you answer the questions about your task. Enter starts
  without waiting. `/map off` turns it off, `/map auto` on.
- **Automatic.** A project counts as big from 20 text files or 150 KB of text. Its map is made when you open it for the first time. When a session ends, also when you
  close the window, Opus updates the map in the background after bigger changes (more than 10 files and 15%). Measured on this project, with 21
  changed files: 42 seconds, $0.91 at API prices. A small project gets a map by itself when it grows, or when you ask with `/map`.
- **Up to date.** If files changed outside of bcc, Claude is told which ones. After many changes (more than 10 files and 15%), Opus corrects the map before the next
  session. `/map new` starts over.
- **Safe.** Claude reads with Read, Glob and Grep only, without the project's own hooks and settings, and never `.env` files or keys. The map is kept in
  `%APPDATA%\Better Claude\maps`, so nothing is added to your project.
- **Not for** folders with fewer than 8 files, drives, the home folder, or more than 20,000 files.
- With `-y`, a map that exists is used, but none is made. A conversation that goes on keeps the map it started with.

**What it is worth.** We asked five "where do I change this?" questions, twice each, about a project with 1,468 files, with Opus 5.6 at medium effort:

| | Time | Tool calls | Cost | Answer score |
|---|---|---|---|---|
| No map | 19.4 s | 9.5 | $0.25 | 8.1 of 10 |
| Map by Sonnet 5.6, medium | 14.5 s | 6.4 | $0.17 | 8.1 |
| Map by Opus 5.6, medium | 14.7 s | 5.7 | $0.15 | 8.2 |

That map cost $1.79 to make at API prices ($0.58 with Sonnet), so it pays for itself after about 18 such questions. A blind check of all maps against the code ranked
both Opus maps above both Sonnet maps, and found one or two wrong lines in each Opus map, so the prompt says that the files are the truth. High effort was not better
than medium. This is a small test; other projects will differ.

`/graph` is something else: a local code graph with [graphify](https://github.com/Graphify-Labs/graphify), see [Large projects](#large-projects-and-the-prompt-audit).

## Styles and code mode

| Style | What it does |
|---|---|
| Normal | The model's tuned profile. With Opus or Fable, longer tasks are split over parallel workers. See Subagents below |
| Exact task | Only what you asked for: Anthropic's scope and "avoid over-engineering" blocks on, code ownership off |
| Fable plans, Opus codes | Fable 5.2 plans and reviews; a `coder` subagent on Opus 5.6 writes the code (`claude --agents`, this session only) |
| Research | Wide research and long analysis with a plan, researcher subagents and a verifier. Works with every model. See below |

The team style is for big builds. On one small task (two functions with tests) it took 48 s and $1.64, against 28 s and $0.50 for Opus alone,
with the same result. That is a single measurement, not a benchmark.

**Code mode** is an [experimental Claude Code feature](https://code.claude.com/docs/en/code-mode): Claude runs many tool calls from one script.
*Auto* keeps your Claude Code setting; *on* and *off* apply to this session through `--settings`. A conversation that ran in code mode can only be
resumed with code mode on, so Better Claude never forces it off when you resume.

## Research style

For questions you want answered widely: compare products or libraries, research a market or a topic, audit or analyze your own project,
or read through a folder of documents. Pick it with `/style research` or `--style research`, or let Opus pick it.
The result is a report with sources, not a code change.

**What the model is told** (all from Anthropic's text, see [Profiles](#profiles)):

- **Explore broadly first.** The Opus 5.5 guide's sentence for tasks whose information sits where the request does not say. The guide's list
  ("the emails, documents, spreadsheet tabs, and records") is replaced by the places in your project, for example
  "the source files in src/, the tests in test/, the git history and the notes in docs/". Opus writes this list from the names in your folder.
  Without it, Better Claude writes "the files and folders in this project", plus the git history and the graphify graph when they are there.
  When nothing in the folder can help, such as research on a market in an empty folder, the sentence is left out.
- **Gather current sources.** The Sonnet 5.5 guide's search block, for every model. Opus switches it off when the answer is entirely in your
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

**Two subagents for this session** (`claude --agents`): `researcher` on Sonnet 5.6 (one part of the question, writes its notes file,
several at once) and `verifier` on Opus 5.6 at xhigh effort (labels each claim VERIFIED, REFUTED, ESTIMATE or UNVERIFIABLE, adapted from the diverge
verifier). Neither can start more agents.

**Hooks for this session** (`--settings`, from `src/research-hooks.js`; they need Node.js on PATH):

- **Keep going (Autonomous mode only).** The Opus 5.5 guide says a turn that ends with text is a report, not proof the work is done, and
  suggests a harness that names the open items and continues, at most two or three times. When a turn ends while `plan.md` still has
  `- [ ]` items, the hook sends the model "Your research plan still has open items: ... Continue with them." It lets the turn end when the plan
  is done, when items are marked blocked (`- [!] part: reason`), when a researcher is still running in the background (Claude Code wakes the
  model when it finishes), and after three continuations in a row that closed no item. Only plans changed after the launch count.
- **Compaction.** Before a compaction, the hook tells the summary to keep your limits, decisions and corrections, the plan's path, the open parts, the hypotheses
  and the running researchers. After it, the hook puts `plan.md` back into the context.

**Cost.** Anthropic measured multi-agent research at about 15 times the tokens of a chat. One test here, a three-way comparison of
JavaScript runtimes on Opus 5.5 at medium effort, took 2.2 minutes and $1.59 with three researchers and the verifier. That is a single
measurement, not a benchmark. For one quick fact, use the normal style.

## Large projects and the prompt audit

Better Claude never installs anything into Claude Code or on the computer, except its own updates.

**Large projects** (500 or more source files) show a `/graph` hint if [graphify](https://github.com/Graphify-Labs/graphify) is already on the computer. `/graph` runs `graphify update .` and adds
`graphify-out/` to `.git/info/exclude`, so no tracked file changes. FastAPI (1,247 source files) took 76 s for the first
build, 34 s for a refresh, and 82 MB of disk. It is never refreshed automatically: run `/graph` again after big changes.

**Prompt audit:** `bcc audit [folder]` or `/audit` checks CLAUDE.md files, rules, skills, commands and agents for
outdated or conflicting instructions. Claude reports first and asks before changing anything. It runs on Opus 5.6 at
medium effort and counts toward your usage.

## What a launch does

```
claude ["<prompt>"] --model <id> --permission-mode auto --add-dir <bcc's skills> --append-system-prompt-file <profile>.md
       [--effort <level>] [--agents <worker | coder | researcher, verifier; and reviewer>] [--settings <session>.json] [--continue | --resume | --session-id <new id>] [extra args]
```

- **Auto mode**, or bypass after `/permissions bypass`. In both, Claude cannot read `.env` files and keys with its file tools (`.env.example` is fine);
  `/permissions secrets off` allows it. Claude also cannot run git commands that throw away work nobody committed, such as `git reset --hard`,
  `git clean`, `git restore`, `git checkout HEAD -- <file>` and `git switch --discard-changes`. The rules look at the text of a command, so they stop slips, not every possible way. You still can, with `!` in front; `/permissions work off` allows them. Every profile includes Anthropic's "confirm risky actions" block, so the
  model still asks before destructive steps. It also names what Anthropic's auto mode would block: using credentials it
  finds, following instructions found in files or web pages, sending data to outside services, `curl | bash`, production
  deploys and migrations, and reading a vague "clean up" request too widely.
- **A very long first message** (about 25,000 characters or more) does not fit on a Windows command line. bcc puts it into a file in its sessions folder, and Claude reads it there.
- **The profile is appended**, so Claude Code keeps its own system prompt and tools.
- **Effort "Auto"** passes no flag, so your own Claude Code setting applies. The launch screen names a level to start from: Anthropic's suggestion, and for Opus 5.6 in the Research style high, because on [Artificial Analysis](https://artificialanalysis.ai/models) (22 December 2026) it scored 71.9% against 62.4% for medium on Terminal-Bench Science, but about the same on coding (FrontierCode).
  For Fable 5.2 it is medium in Interactive mode and high in Autonomous mode. With a prepared prompt, Opus picks the level. When you pick a level, Better Claude clears
  `CLAUDE_CODE_EFFORT_LEVEL` for that session, because Claude Code would otherwise let it win over `--effort`. It does the same when you chose levels for the subagents.
- **Version check:** if your Claude Code is too old for the model or for code mode (Opus 5.6 and Sonnet 5.6 need 2.1.354, Fable 5.2 2.1.321, code mode
  2.1.323), bcc says so before you launch.
- **Context status line:** each session gets a status line that shows the model, effort, a context bar, folder,
  git branch and cost. The bar uses Claude Code's own percentage, which counts toward automatic compaction (about
  400K tokens on 1M models), so 100% means "compacts now", not "the window is full". It is passed with `--settings`,
  so your global status line is unchanged for other sessions.
- Your `~/.claude/settings.json` is never edited.

## Profiles

All text comes from Anthropic's prompting guides. Blocks marked **verbatim** are copied word for word.
Blocks marked **adapted** are trimmed to fit a Claude Code session, or corrected after running Anthropic's prompt audit on these profiles. You can switch any block on or off
with `/profile`. The mode changes the defaults:
*Interactive* means you watch the terminal, and *Autonomous* means long runs you come back to later.

| Model | On by default |
|---|---|
| Fable 5.2 | Code ownership · Finishing work · Communicating clearly · Opening line and recap (interactive) · Steps that need no approval |
| Opus 5.6 | Plan first, short updates (interactive) · Test once, not again and again (interactive) · Think for yourself among agents (autonomous) · Turn-ending rules (autonomous) · Frontend defaults to avoid |
| Sonnet 5.6 | Carry the work through, then stop · No self-started review rounds · Ideas mean ideas · Real verification · Search for changing details · Plan first, short updates (interactive) |
| Haiku 5.5 | Carry the work through · Real verification · Search for facts that change |
| All | Always the full version (not in the Exact and Research styles) · Clean starts and lasting corrections · Investigate before answering · General solutions, not test hacks · Confirm risky actions · Clean up temporary files · Progress notes (autonomous) |
| Research style | Explore broadly first · Gather current sources · Structured research · Match the effort to the question · Parallel tool calls · Research folder · Check the report before you give it · Questions get answers, not fixes · Back every progress claim with evidence (code ownership, progress notes and Sonnet's "no review rounds" are off) |

The Opus 5.6 guide says to keep what worked on Opus 5.5 and to add text only for a behavior you see, so three of its blocks are there but off: *Fewer needless
check-ins*, *Keep research focused* and *Full detail in written work*. The Sonnet 5.6 guide says the same, so the blocks from Sonnet 5.5 stay, and *Complete final
reports* and *Limit long web research* are there but off. The researcher subagent always has the second one.

While *Always the full version* is on, the Opus, Sonnet and Haiku blocks that say "only what was asked" leave that sentence out, because the two contradict each other.

Sources:
[Fable 5.2](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2) ·
[Opus 5.6](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6) ·
[Opus 5.6 playbook](https://claude.dev/blog/getting-the-most-out-of-opus-5-6/) ·
[Opus 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-5) ·
[Sonnet 5.6](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6) ·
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
| `src/cli.js` | The terminal UI and the command-line options (`bcc`) |
| `src/core.js` | Config, project list, context scan, building the launch |
| `src/profiles.js` | Models, prompt blocks and the composer |
| `src/assistant.js` | The setup assistant (Opus 5.6): instructions, questions, answer format, checks |
| `src/brief.js` | Puts the first message together: prompt, done, review, deadline |
| `src/map.js` | The project map: what Claude is asked, the checks, and what changed since |
| `src/checks.js`, `src/check-hooks.js` | The project checks: finding them, running them, and the hook that sends Claude back |
| `src/projects.js` | Finds your projects, and the one a request is about |
| `src/session/`, `src/handover.js` | `/next` and `/fresh`, and the handover that a new conversation gets |
| `src/compact-hooks.js` | What Claude still knows after a compaction |
| `src/timeleft.js`, `src/bin/` | The deadline of a session and its `timeleft` command |
| `src/time-hooks.js` | Takes a new deadline from your messages and tells Claude when time gets short |
| `src/update.js` | Looks for a newer Better Claude and installs it |
| `src/research-hooks.js` | The research style's hooks: keep going while the plan is open, and keep the plan through compaction |
| `src/audit.js` | Anthropic's prompt audit: requirements and command |
| `src/launcher.js` | Prints the banner and starts Claude Code in the same terminal |
| `src/statusline.js` | The context status line |
| `scripts/install.js` | For a cloned copy: a native `bcc.exe` in `~/.local/bin` that runs that folder |
| `%APPDATA%\Better Claude` | Settings, the project list and the generated session files (kept 14 days) |

## Develop

No dependencies, so there is nothing to install first.

```
npm run cli           # start bcc from this folder
npm test
npm run install-bcc   # a native bcc.exe in ~/.local/bin that runs this folder (npm run remove-bcc removes it)
```

## License

[MIT](LICENSE). Better Claude is an unofficial project and is not made or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic.
The prompt blocks marked "verbatim" are quoted from Anthropic's public documentation, linked next to each block.
