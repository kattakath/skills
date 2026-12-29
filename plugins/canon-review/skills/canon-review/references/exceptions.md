# canon-review: known-good exceptions

Each entry here is a pattern the operator has ruled **intended**. A commit that matches one is
not an AWAY on the named handle; judge the rest of the commit as usual. SKILL.md step 2 has the
review read this file next to `motto.md`.

Add an entry only on the operator's decision, with its date. Write each one as a rule a
different person's fleet could use too, never as a fact about a person: no address, no name.

| Pattern | Not an AWAY on | Why it's intended | Ruled |
|---|---|---|---|
| A security-reporting contact (an email address or advisory link) in a repo's `SECURITY.md` | `no data` | A reporting channel has to be public to work; publishing it is the point of the file | 2026-11-28 |
| A scheduled caller of a workflow that needs the CI App (repo-kit's template `arm-dependabot.yml`, `update-flake-lock.yml`) guarded by `if: ${{ vars.CI_BOT_CLIENT_ID != '' }}`, so a repo without the App's variable SKIPS the job instead of failing it | `exceptions only` | Without the guard, a freshly made repo with no App yet goes red on its first schedule, an alarm no one can act on. repo-shape's caller-guard check requires the `if:`, and a repo that sets the variable runs the job as usual. The rationale is in each template's header (repo-kit `template/.github/workflows/`) | 2026-12-29 |
| A work-profile archive that holds **ciphertext only** and lands in the operator's personal storage because no employer store exists for it, recorded in the source as a written, dated exception (nix-config `modules/home/claude-state-archive.nix`, operator's decision of 2026-12-04) | `no data` | The no-data rule sends work facts to the employer's own stores; with none to send this to, an encrypted copy in personal storage beats no backup, and the ciphertext exposes no work fact. It stops being intended once an employer store exists: then point the work profile there | 2026-12-29 |
