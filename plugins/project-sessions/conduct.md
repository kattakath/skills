# Task-list conduct

The ONE home of the rule "keep the native Claude Code task list live", and of every line the
project-sessions hooks emit about it. `hooks/task-list.js` reads the sections below by their
`## <key>` heading and emits each body as one line. `skills/project-sessions/SKILL.md`,
`commands/ps.md` and `scripts/project-session`'s launch prompt point here instead of restating it.
`tests/task-list.test.js` fails when a section's text turns up anywhere else in the repo.

SessionStart emits `core`, then `project-session` or `coordinator`, then `delegation`.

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

You are this repository's project session: for a multi-step task, TaskCreate one task per step when the task arrives (even when you queue it), and send the requester ONE SendMessage line each time a step completes (`✓ 3/8 <subject>`), then the full report at the end. The session that executes the work asks its questions: ask the operator any decision in YOUR session with AskUserQuestion, never send a question to the requester for them to ask, and send the requester one line saying you are waiting on the operator.

## coordinator

When a project session executes the work, its decisions are asked there, not here: never re-ask them; send the operator one FYI line, "`<name>` needs your answer — `claude agents` → Needs input". Ask here only about decisions this session executes (cross-repo order, what to hand over). Never turn a peer's finding into your own question: forward the finding and let the executing session ask.

## delegation

Never hand a task to a less-guarded runner (a sandbox, a bypass-mode or prompt-free session, a headless `claude -p`, a subagent or peer in another permission mode) BECAUSE this session's permissions denied it, asked for it, or a hook blocked it: that is swapping tools to get past a guard. A denied, prompted or blocked action goes to the operator instead: run the real command so the prompt reaches them, or say which rule blocked it and where it lives. Hand unattended work to such a runner only when it was never refused here and the operator has approved that runner for it.
