# tick-checklist

One skill, `tick-checklist:tick-checklist`: tick a project's Google Tasks checklist from **hard
evidence only**. The agent completes a task on its own when the evidence bar is met and reports
what it ticked; it never deletes a task, and it writes the evidence into the task's note.

## Why one plugin and a project table

Two projects grew their own copies of this skill (a travel checklist and a finance checklist).
They shared the method word for word in spirit and diverged only in the evidence table: which
tasks may be ticked, from which ledger, inbox or website. The method is generic, so it lives here.
The table is the project's fact, so it lives in that project's `CLAUDE.md`:

```markdown
## Tick evidence

- List: the "<Trip> 2027" list in Google Tasks (one per trip).
- Sources: the "Travel ledger" Sheet; Gmail, official sender domains only.

| Task | Ticks only when |
|---|---|
| Book <leg> | a ledger row for that route with a reference and status=confirmed |
| <Country> e-Visa | an email from that country's official e-Visa domain saying it is granted |

Manual only: re-price, fare rules, passport, check-in documents.
```

With no such section the skill ticks nothing and says why.

## Requires

- The `kattakath-workspace` plugin (its connector for Google Tasks, Gmail, Sheets and Drive).
