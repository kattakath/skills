# Editing: mail cleanup, events, Chat, Docs, Sheets and Slides

Every tool here was enabled on 2026-11-19 (policy: all tools, guarded). Each one asks
first: the Claude Code write guard (C11-C17) names the change, and an ask rule keeps the
prompt under bypass. On claude.ai web and phone neither runs, so the confirm table in
SKILL.md is the only guard: say what will change and get a yes.

## Who owns what

- **This skill** owns the account, the connector (Kattakath Workspace) and the guards.
  Never switch to another Google connector, or another Google skill, to make an edit.

## Route

| Intent | Call |
|---|---|
| Trash or spam a thread | `gmail_search_threads` → `gmail_trash_thread` / `gmail_mark_thread_spam` (C11); one message: `gmail_trash_message` / `gmail_mark_message_spam` |
| Trash a Drive file | claude.ai only: `drive_search_files` → `drive_trash_file` (C18). Trash, not delete: Drive empties it after 30 days. **In Claude Code it cannot complete:** Google answers `CONFIRMATION_REQUIRED` (a "Delete file?" card only claude.ai renders; the tool has no confirm argument, measured 2026-11-28). List the file ids for the user to trash by hand; no retry |
| Remove a label | `gmail_unlabel_thread` / `gmail_unlabel_message` (C12). Removing `INBOX` archives; `UNREAD` marks read |
| Add and remove labels at once | `gmail_update_message_labels` (C12) |
| Trash or spam via `labelOption` | `gmail_apply_sensitive_thread_label` / `gmail_apply_sensitive_message_label` (C11); Google prefers the trash/spam tools |
| New event / invite | `calendar_suggest_time` → `calendar_create_event` (C13). Attendees get mail unless `notificationLevel` is `NONE` |
| Move or edit an event | `calendar_get_event` → `calendar_update_event` (C13) |
| Cancel an event | `calendar_delete_event` (C13); say whether attendees are emailed |
| RSVP | `calendar_respond_to_event` (C13) |
| Post in Chat | `chat_search_conversations` → `chat_send_message` (C14). Outward: show the exact text first |
| Who is in a space | `chat_list_memberships` |
| Read state, mute | `chat_mark_as_read` / `chat_mark_as_unread`; `chat_get_notification_settings` → `chat_update_notification_settings` (C15) |
| Write cells | `sheets_get_values` → `sheets_update_values`, or `sheets_update_formulas` (C16) |
| Rows/columns, tabs, formats | `sheets_insert_dimension`; `sheets_update_spreadsheet` (batchUpdate requests) (C16) |
| Edit a deck | `slides_read_presentation` → `slides_update_presentation` (C16) |
| Edit a Doc | `docs_read_doc` for positions → `docs_update_doc` (C17). A Doc just made from Markdown: style its code blocks by `house-style` § 2a (`doc_style.py` builds the batch), not by hand |
| Revise a Doc made from Markdown | a new Doc, then create → verify → relink → retire: `house-style` § 2a (`doc_replace.py`) |

## Docs: suggest by default

Send `docs_update_doc` with `writeControl: {writeMode: "SUGGEST"}` so the owner accepts or
rejects each change. Edit directly only when the user asks for it; the prompt then says
"edits directly, not as suggestions". Pass `writeControl.requiredRevisionId` (the revision
from the read, or from the last `docs_update_doc` reply) so a Doc changed in between
rejects the write.

**One exception:** house-style's code-block styling of a Doc the session has just created
edits directly. Nobody else has seen that Doc yet, so a suggestion would only be extra clicks.
It still passes `requiredRevisionId`.

## Still refused

Sending mail (draft it; the user presses Send) and sharing a file. No tool exists for
either, and no workaround.
