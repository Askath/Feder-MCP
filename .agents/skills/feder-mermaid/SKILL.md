---
name: feder-mermaid
description: Write or repair a Mermaid diagram in Feder Markdown for the side-by-side preview. Use when illustrating a workflow, decision, sequence or relationship in a note.
---

# Draw for the Feder preview

Use a fenced mermaid block with both fences on their own lines. Prefer top-to-bottom for a narrow pane and left-to-right for a short path. Give nodes short stable IDs and quote punctuation in labels. Use sequence diagrams for conversations. Explain the main conclusion in ordinary text alongside the diagram.

````markdown
```mermaid
flowchart TD
  A["Read saved revision"] --> B{"Changed?"}
  B -->|Yes| C["Reconcile edits"]
  C --> A
  B -->|No| D["Save progress"]
```
````

Avoid remote resources, scripts, click handlers and renderer configuration directives. Keep unrelated diagrams intact. For a requested edit, use `read_note` with both IDs, locate the exact fenced block and use `patch_note` with find, replacement, the pair and expectedRevision. Reread on conflict. For a new diagram without a target, return the Markdown unless the user requests a saved note. Verify stored source separately from rendered appearance. Only claim a visual check if the preview was inspected.
