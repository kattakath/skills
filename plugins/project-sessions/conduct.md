# Task-list conduct

The ONE home of the rule "keep the native Claude Code task list live", and of every line the
project-sessions hooks emit about it. `hooks/task-list.js` reads the sections below by their
`## <key>` heading and emits each body as one line. `skills/project-sessions/SKILL.md`,
`commands/ps.md` and `bin/project-session`'s launch prompt point here instead of restating it.
`tests/task-list.test.js` fails when a section's text turns up anywhere else in the repo.

Scope: every top-level session (interactive, a named project session, an ad-hoc background
job). Never a subagent or workflow agent: the hooks stay silent when the input carries
`agent_id`.

## core

Keep the native Claude Code task list live: when work has three or more steps, or runs longer than one turn, TaskCreate its milestones before starting and TaskUpdate each one as it starts and finishes. A ledger or plan file is the record, but the operator watches the task panel, so mirror its milestones there. A step that is queued for later still gets a task now.

## task-list-ask

If this prompt asks to see or update YOUR task list, the operator means the native Claude Code task panel, not a markdown table or menu: call TaskList, and if it is empty while work is in flight, TaskCreate the milestones from your ledger or plan first, then answer from the panel. If it asks to build or edit a task list in a file or a product, this note does not apply.

## plan-file

You just wrote a ledger, plan or hand-off brief. Mirror its milestones in TaskCreate/TaskUpdate now: the file is the record, the task panel is what the operator watches. Carry any "TaskCreate per step" ask from the brief into the file too, so a rewrite or compaction cannot drop it.

## stop-warn

This turn wrote a ledger, plan or hand-off brief, but no task tool has been used since the last compaction, so the operator's task panel is empty or stale.

## precompact

Carry forward verbatim into the summary: every obligation to track work in the native task list (TaskCreate per step, TaskUpdate as steps finish), every requester owed progress lines and the milestone each is waiting on, and the path of any ledger, plan or brief file the next turn must work from. After compaction, check TaskList before continuing.

## project-session

You are this repository's project session: for a multi-step task, TaskCreate one task per step when the task arrives (even when you queue it), and send the requester ONE SendMessage line each time a step completes (`✓ 3/8 <subject>`), then the full report at the end.
