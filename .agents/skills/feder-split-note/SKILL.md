---
name: feder-split-note
description: Split a long Feder note into a linked overview and separate topic notes on explicit request. Use when a large reference needs independent sections while retaining its original identity.
---

# Split a long note safely

Read the source with `read_note` using both IDs. Propose boundaries at headings or finished phases. Keep related code fences, lists and tables together. Leave an active task's approval, requirements, status and unfinished steps in the original. Never split a note just because it is long.

1. Confirm the requested split and destination. Use the source project. Keep the original YAML, decisions, references and a short description of each section in the overview. Leave sections with note-owned images in place unless the user requests attachment copies.
2. Check `list_notes` or `search_notes` for previous partial work. If those bounded results are insufficient, page through `search_library` in the source project, preserving filters and snapshot with each nextOffset and restarting on PAGINATION_CHANGED. Read candidates and verify their backlink and exact source section before reuse. Create missing topic notes with `create_note` using projectId, a descriptive title and the original section text with a backlink. Use `[Title](feder://projectId/noteId)` with actual IDs. Never copy the source identity or template marker.
3. Reread each new note and verify every moved section. For requested attachment copies use `read_image` on the original and `attach_image` with the child's IDs, revision as expectedRevision, alt and base64 data. Verify new paths before removing anything. If a copy fails, leave the original intact and list existing child references.
4. Reread the source. Stop and reconcile any changed sections. Only after all copies are verified, replace moved text with links using `update_note` with the source pair, expectedRevision and complete overview Markdown. Never overwrite a conflict. Report the overview and child pairs, revisions and any remaining steps. There is no multi-note transaction.
