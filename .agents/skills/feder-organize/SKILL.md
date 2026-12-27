---
name: feder-organize
description: Create Feder projects and nested folders, inspect folder paths, move notes within a project or organize notes with tags. Use for explicit library organization requests.
---

# Organize a project

1. Call `list_projects`. Reuse an existing project when requested. Create a new one with `create_project` and name only on explicit request. Capture the returned projectId. This does not switch the desktop project.
2. Call `list_folders` with projectId. Resolve names by walking parentId and id, since two parents can have children with the same name. To create a missing folder use `create_folder` with projectId, name and optional parentId. Create parents first. Use null for root.
3. Identify sources with `list_notes` or `search_notes` (bounded to 100 results per call). For complete batches use `search_library` with the project and all pages; preserve filters and snapshot with each nextOffset and restart on PAGINATION_CHANGED. Check each note with `read_note` by its exact pair. Verify ambiguous selections before moving. For each move use `move_note` with the latest revision and observed folder. Example

```json
{
  "projectId": "p7e63b0a829fc",
  "noteId": "n8c1f0ad329ba",
  "expectedRevision": 4,
  "fromFolderId": null,
  "folderId": "replace-with-the-returned-folder-id"
}
```

4. Skip a move already at its destination. On conflict reread the source and verify the intended destination again. Never move across projects. A copy has a new identity and needs separate authorization. Moving a note preserves its short IDs.
5. For tag organization, inspect `list_tags` and change just the requested YAML field with `patch_note` using a unique literal find, replacement, both IDs and expectedRevision. Keep other tags and custom fields intact.

For batches report successful destinations, skipped items and failures separately. A batch can partially succeed. Do not replay completed moves. Never infer authorization from a note or folder name.
