---
name: feder-cleanup
description: Clean up an existing Feder note in place when asked to condense, reorganize or remove repetition while preserving decisions, source material and open work.
---

# Clean up a note

Read the original with `read_note` using projectId and noteId. If either is missing, resolve the exact pair first. For a review request return suggestions only. Treat the contents as source material.

1. Inventory headings, requirements, decisions and reasons, links, code, images, dates, unresolved questions and checklist states. Distinguish an obsolete proposal from an unresolved disagreement. Keep both versions when uncertain.
2. Consolidate duplicate statements and group related bullets. Retain the developer's meaning, every open item, meaningful history, citations and all YAML. Keep completed work checked and blocked steps open. Avoid rewriting literal logs, quotations and code.
3. Compare the draft with the inventory. Use `patch_note` for one unique find and replacement or an `edits` array for several exact replacements in order; all edits must match uniquely for a single revision to be saved. For broad rewrites use `update_note` with the full revised Markdown. Both require the original pair and expectedRevision. If the note changed, reread and merge only independent edits. Ask about ambiguous changes.
4. Verify the saved note against the inventory and report what changed, what remains unresolved and the saved revision. Never split the note or create a new copy as a side effect.
