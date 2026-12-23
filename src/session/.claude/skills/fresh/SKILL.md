---
name: fresh
description: Clean start. Claude writes a handover, you type /clear, and the new conversation knows what matters
argument-hint: "[what comes next]"
---

Write a handover, so that a new conversation can go on without this one. What comes next, if the user said it: $ARGUMENTS

Run the command `handover` in the shell. It prints the path of a file. Write the handover to that file with the Write tool. The new conversation sees only that file and the project, so write for a capable colleague who was not here. At most about 60 lines, with these parts, and leave out any part that is empty:

- **Goal**: what the user wants, in their own words where the wording matters, and what done means.
- **State**: what is finished and checked, what is half done, and the files that matter. Say what you did not check.
- **Decisions**: what the user decided or corrected, and why.
- **What did not work**: each failed attempt, and what it showed. This is the most valuable part after failed corrections.
- **Next step**: one good prompt for what comes next: the outcome, the files, what must stay as it is, and the check that proves it. Always the full version of the task.

No passwords, keys or other secrets. No story of the conversation.

Then tell the user in one or two sentences what the next step is, and: "Type /clear, then write go (or something else you want)." Do not start the next step here.
