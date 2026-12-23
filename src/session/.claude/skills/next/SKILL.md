---
name: next
description: Your next task in this session. Claude sharpens it, picks the effort, and builds the full version
argument-hint: "[what you want next, in your own words, with a time limit if you like]"
disable-model-invocation: true
effort: medium
---

The user's next task, in their own words:

<task>
$ARGUMENTS
</task>

If the task is empty, ask what they want next and stop there.

1. **Same subject?** If the task has nothing to do with this conversation, and the conversation is already long, a clean session is cheaper and works better. Ask once, with the question tool: start clean (you then follow the "fresh" skill with this task as the next step), or go on here. Otherwise skip this.
2. **Look first.** Read what the task touches, so that you ask nothing the project can answer.
3. **Ask only what the user alone can know** and what changes the result: who it is for, how they will judge it, what must stay as it is, an example they like. Use the question tool, at most four short questions in simple words, your suggested answer first. A small, clear task needs no questions. Never ask whether they want a simple or a full version: it is always the full version.
4. **Effort.** This turn runs at medium effort, which is right for nearly all coding. Call the skill "effort-high" first when thinking decides the result: research, data analysis, statistics, finance, security, a data migration, or a bug that is hard to find. Call "effort-xhigh" when the task is also long and open, with no known answer, or when an earlier attempt at it failed.
5. **Time.** If the user named a time limit for your work, it is usually set already, and a note with this message says so. If there is no such note, set it with the command `timeleft 45m`. If the user named none, do not set one.
6. **Say in a few lines what you will do**: the goal, what done means and how you will prove it, and the effort. Then start. Do not wait for approval.

When you are done, show the proof and not only a claim: the command and the part of its output that matters, or a screenshot for something people look at.
