# Search loses selection after filtering

This exercise uses an isolated project and a test checkout. Substitute the IDs
returned by your library. The links encode a project and a note for the agent.

## Session one

Save a bug report with the reproduction steps “Select the second hit, then narrow the query.”
Create a rough task containing just these lines, preserving any YAML Feder adds.

```markdown
Search loses selection after filtering

- Keep the selected result when it still matches.
- [Bug report](feder://p7e63b0a829fc/n5170a32a436f)
```

Ask the agent to draft the plan.

```text
$fill-out-template Draft [Search](feder://p7e63b0a829fc/n8c1f0ad329ba).
Explore the unfamiliar picker code first. Wait for review.
```

Expect a separate **Codebase exploration** note linked from the task. For
example, after inspecting Feder's open-note dialog, the exploration could record
the checked-out commit and the following observations.

- `src/app/features/layout/dialog/open-note-dialog/open-note-dialog.ts` derives
  the active index from the requested index and result count.
- Enter chooses the ID at that index. Check what happens when the same result
  moves to another index.
- [Search plan](feder://p7e63b0a829fc/n8c1f0ad329ba)

The draft should retain the original text, link to the findings and ask what to
do if the selected result disappears. Choosing the first remaining hit keeps
Enter useful. Clearing selection prevents accidental opens. Record the choice
and reason before approval. An example draft excerpt follows.

```markdown
## Related notes

- [Codebase exploration](feder://p7e63b0a829fc/n7c64a356e825)

## Implementation Phases

1. Add filtering cases to open-note-dialog.spec.ts. Check that they reproduce the selection loss.
2. Keep the active note ID in open-note-dialog.ts. Run the picker tests and verify Enter opens the retained hit.

## Status

State: draft

- [ ] **Phase 1** — Reproduce selection loss.
- [ ] **Phase 2** — Retain selection and verify keyboard behavior.
```

Edit phase 2 in Feder to add “Keep focus in the search field.” Save.
Tell the agent “Use the first hit when selection disappears so Enter still works.
I approve the edited plan. Pause after the first check.” Verify the agent rereads
the plan, records the approved scope and uses the updated phase. If the edit
changes scope, confirm the revised plan before work begins.

Expect **paused**, a checked first phase if reproduction succeeded, the actual
command and result, and an unchecked second phase with the focus requirement.
If reproduction failed, keep phase 1 open and record the blocker instead.

## Session two

Start with only the task reference.

```text
$fill-out-template Resume [Search](feder://p7e63b0a829fc/n8c1f0ad329ba).
```

Verify that the agent skips completed work, preserves the focus requirement and
updates the same note. Check **Outcome** for the files changed, actual test
results, deviations and remaining work. Compare the bug report and templates
with their original revisions. They should be unchanged.

To exercise a conflict, save another edit in Feder between the agent's read and
write. The stale update must fail. Check that the agent rereads and keeps the
edit or asks about overlapping changes.
