# MCP server and agent skills

## Connect to a PostgreSQL library

Feder-MCP uses the same HTTP API as the desktop app. Use a server that supports
`publicProjects` and `publicExplorer`. Give the agent a separate bearer token
in the API's `FEDER_GRANTS` with only the required internal project IDs.
Store the matching token in a private file readable only by your account.

From the [Feder-MCP](https://github.com/Askath/Feder-MCP) checkout, use Node.js
24.12+ and pnpm to install dependencies and shared validation code. For a local API, run

```sh
pnpm install --frozen-lockfile
pnpm run install:service
codex mcp add feder --env FEDER_LIBRARY_URL=http://127.0.0.1:3131 \
  --env FEDER_TOKEN_FILE="$HOME/.config/feder-mcp/token" \
  -- "$(command -v node)" "$PWD/mcp/server.mts"
```

Use HTTPS outside loopback. Restart the agent and check `list_projects`.
The URL stays fixed when the desktop connection changes. Authentication and
connection failures never switch to SQLite. Do not pass a library folder.

For extra tool restrictions, set `FEDER_READ_ONLY=1` or set `FEDER_ALLOWED_PROJECTS`
to comma-separated public project IDs copied from Feder. These options cannot
expand the API token's permissions. Only connect trusted clients.

## Legacy SQLite setup

The following local library instructions apply to older desktop versions only.
After a one-time import, edits to SQLite do not reach PostgreSQL.

**Connect only trusted clients.** By default the server can read and write every project in the selected library. Restrict its tool access with `FEDER_ALLOWED_PROJECTS` (comma-separated public project IDs) and/or `FEDER_READ_ONLY=1`. For example:

```sh
codex mcp add feder --env FEDER_ALLOWED_PROJECTS=p7e63b0a829fc --env FEDER_READ_ONLY=1 -- "$(command -v node)" "/path/to/Feder-MCP/mcp/server.mts"
```

For JSON clients set these values in the server's `env` object. Scoped clients cannot create new projects or access templates owned by excluded projects. Read-only mode opens the database read-only and requires the current desktop app to have initialized the schema. These controls restrict MCP tools, not arbitrary software running as your OS user. Use matching desktop and server versions; old pre-versioned clients cannot enforce compatibility.

**The destination is local SQLite.** MCP never follows a switch to Cloud. Automatic discovery pauses while the selected desktop profile uses Cloud. Return to Local or explicitly append the absolute local folder containing `notes.sqlite` after `server.mts` and restart the server. An explicit folder keeps targeting that local copy even while Cloud is active. The two libraries can contain identical IDs and different text.

## Compatibility and upgrades

[Feder-MCP](https://github.com/Askath/Feder-MCP) runs independently with Git,
Node.js 24.12+ or 26 and pnpm. It supports Feder desktop libraries at schema
version 1, tested with Feder revision `42fa420`. For older libraries, back up
the entire library folder and launch the matching desktop app first. Do not
open a newer schema with this server. During installation, the service installer
extracts the storage implementation and shared types from a pinned Feder
revision into the generated `service/` directory. No desktop checkout, desktop
dependencies or installation hooks are needed. Keep this directory disposable.

```sh
git clone https://github.com/Askath/Feder-MCP.git
cd Feder-MCP
pnpm install --frozen-lockfile
pnpm run install:service
pnpm test
```

For upgrades, stop existing server processes, run `git pull --ff-only` in
Feder-MCP, check the compatibility section and repeat the three pnpm commands.
Tests use isolated libraries. Restart the harness afterwards.

### Migrating from the desktop checkout

Before updating the desktop checkout, save your MCP configuration and copy any
customized skill directories outside it. Install Feder-MCP separately. Replace
only the old server argument ending in `Feder/mcp/server.mts` with the absolute
path to `Feder-MCP/mcp/server.mts`. Preserve the Node executable, library path,
project allowlist, read-only setting and attachment roots. Diff customized skills
against the new versions and merge your changes manually. Never overwrite local
customizations with a bulk copy. Restart the client, call `list_projects`, then
`read_note` with an existing project and note ID. Verify references still resolve
before retiring old files. No database or attachment moves are required.

## Set up both with one prompt

Open the repository where you want to use Feder in **Codex** or another local
agent that supports stdio MCP servers and `SKILL.md` files. Run the agent on
the computer that holds your library. Launch Feder once to initialize your library.
The server finds it automatically on the same user account.

Paste this prompt into the agent. You can provide the source path when it asks.

```text
Set up the Feder MCP server and all Feder agent skills for this repository.

1. Ask for the path to the Feder-MCP source folder and my preferred
   Feder project if you don't have them.
   If I need the source, download the matching source archive from
   https://github.com/Askath/Feder-MCP and extract it outside this repository.
2. Check for Node.js 24.12+ or 26, Git, pnpm and mcp/server.mts. Confirm Feder has run once.
   Run pnpm install --frozen-lockfile and pnpm run install:service in Feder-MCP. Never create
   a new database or copy my notes into the working repository.
3. Inspect this agent's existing MCP settings. Register a local stdio
   server named feder with the absolute Node executable and the absolute
   path to mcp/server.mts as its only argument. In Codex use
   codex mcp add feder -- "<absolute node path>" "<absolute server path>".
   For another harness use its native MCP settings. Let the server discover
   the database automatically. Preserve an existing library override.
   Only if discovery fails or I use a custom profile, ask for the folder
   shown by Feder's File → Open Database Folder and append that directory
   as a separate argument after the server path.
   Keep personal paths out of version control. Reuse matching settings.
4. Install the feder-* and fill-out-template directories from Feder-MCP's
   .agents/skills into this repository's .agents/skills for Codex or the
   equivalent skills directory for this harness. Include supporting files.
   Preserve unrelated settings and ask before replacing customized files.
5. Check the server registration and all ten SKILL.md files. If a restart
   is needed, tell me how to continue in a new session. Once connected,
   call list_projects, match my chosen project and record its short ID
   in AGENTS.md or the harness equivalent, preserving existing guidance.
   Offer to restrict the connection to that project with FEDER_ALLOWED_PROJECTS
   and use FEDER_READ_ONLY=1 for research-only use. Explain that global templates
   in other projects require explicit access to their owning project.
   Report what changed and any checks still pending. Do not edit notes.
```

If you need to restart, open the same repository in a fresh session and send
this verification prompt.

```text
Finish Feder setup. Verify that the Feder skills are available, call
list_projects and confirm which short project ID belongs in this repository's
agent instructions. Save that setting if missing. Use feder-library to
summarize the selected project's folders and tags without changing notes.
```

## Manual setup

Feder assigns a unique short note ID to every starter guide and template when
it creates your library. They share the default project ID. Both IDs are saved
in the Markdown header and stay the same when you reopen Feder.

Follow the installation steps above, then launch Feder once so its library exists.

For Codex CLI, replace the server path and run these commands. The server
registration is user-wide. Install the agent skills listed below
separately in each working repository.

```sh
codex mcp add feder -- "$(command -v node)" "/path/to/Feder-MCP/mcp/server.mts"
codex mcp get feder
```

For clients that use `mcpServers` JSON, add the following entry to the existing
configuration instead. The client starts the server. Replace the server path.

```json
{
  "mcpServers": {
    "feder": {
      "command": "node",
      "args": ["/path/to/Feder-MCP/mcp/server.mts"]
    }
  }
}
```

### Database discovery and optional override

The server looks for `notes.sqlite` in the desktop app's usual folder.

| Platform | Default folder                                |
| -------- | --------------------------------------------- |
| macOS    | `~/Library/Application Support/Feder`         |
| Windows  | `%APPDATA%\Feder`                             |
| Linux    | `$XDG_CONFIG_HOME/Feder` or `~/.config/Feder` |

If the current database is missing, the server checks the older `noteeditor`
folder alongside `Feder`. If neither database exists, startup stops.

For a custom profile, choose **File → Open Database Folder** in Feder.
Pass that folder as a second argument after the server path. An explicit
folder disables discovery. For example, use this Codex command in place of
the one above.

```sh
codex mcp add feder -- "$(command -v node)" "/path/to/Feder-MCP/mcp/server.mts" "/path/to/custom library"
```

For JSON clients, use `"args": ["/path/to/Feder-MCP/mcp/server.mts", "/path/to/custom library"]`.

## Choose a default project

Use `list_projects` to find your project's short ID. Replace the ID in this
example and add the instructions to your working repository's `AGENTS.md`.

> Use the Feder MCP server with projectId `p7e63b0a829fc`. For a Markdown
> reference, pass its project_id and note_id as projectId and noteId to
> read_note. Check the project before following links. Never select by title.
> Use list_notes, search_notes and list_tags to find context. Use list_templates
> with the target project, then read_template with the selected template's
> returned projectId and noteId. Copy its body into create_note in the target
> project. Leave the template and linked context unchanged.
> Reread the plan before resuming. Preserve YAML and the developer's wording.
> Send the full Markdown and the last read revision as expectedRevision to
> update_note. On conflict, reread and reconcile changes before retrying.

Feder checks the library and open note for changes about once per second while idle. New projects, folders and notes appear without reopening the app.
If you have unsaved edits, choose **Save a copy** to keep both versions, or
**Cancel** to keep editing locally. **Reopen saved version** discards your draft.
Run `pnpm test:mcp` to type-check the server and exercise the stdio workflow
against a temporary library.

## Feder agent skills

Connect the MCP server and set your default project ID
in the target repository's `AGENTS.md`. The Feder-MCP repository includes the skills under
`.agents/skills`. To install the set in another Codex repository, run the following
from that repository's root. Replace the source path and review any local
customizations before upgrading.

```sh
mkdir -p .agents/skills
cp -R /path/to/Feder-MCP/.agents/skills/feder-* /path/to/Feder-MCP/.agents/skills/fill-out-template .agents/skills/
```

For a single skill, copy its directory instead. Start a fresh session. Ask in
plain language or select a skill by name. Use the actual IDs from your library
in place of the examples below.

### Find information without changing notes

| Skill                                                                                                | Example                                                                          |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [feder-library](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/feder-library/SKILL.md)     | Show all my projects with IDs, folders, note counts and common tags.             |
| [feder-find-note](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/feder-find-note/SKILL.md) | Read note `n8c1f0ad329ba` in project `p7e63b0a829fc`.                            |
| [feder-search](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/feder-search/SKILL.md)       | Across all projects, compare decisions tagged release and cite the source notes. |

With only a note ID, ask `$feder-find-note Which project owns n8c1f0ad329ba? Look across the library.`
The server can find the owner with `list_projects` and `containingNoteId`.
A full note read still requires the exact project and note IDs. If a pair fails,
the agent should report the mismatch. Cross-project research uses `search_library`
with an explicit list of project IDs, optional query and tag, and pages of up to
100 summaries, including short excerpts. For later pages, pass the returned `snapshot` together with `nextOffset` as `offset`, preserving the same project list, query and tag. This is required to detect changes; restart pagination at offset zero on `PAGINATION_CHANGED`. `list_notes` and `search_notes` return up to 100 summaries per call; use `search_library` for complete inventories.

Read-only skills are instructions, not access control; configure `FEDER_READ_ONLY=1` to enforce it.

`patch_note` accepts either one `find`/`replacement` pair or an `edits` array, saved as a single revision only if every match succeeds and the result preserves the note's managed identity and valid front matter. Tool results include structured JSON as well as a compatible text representation; errors include a stable code and message.

`attach_image` accepts Base64 `data`, or an absolute `filePath` when explicitly enabled by `FEDER_ATTACHMENT_ROOTS` (a platform path-separated list of canonical allowed directories, `:` on macOS/Linux and `;` on Windows). Supply only one input. Out-of-root paths, symlinks, invalid images, files above 20 MiB and images above the decoded pixel limit are rejected. File import does not enable general file access. Configure only trusted directories: do not rely on the allowlist as an OS-level security sandbox against concurrent changes by other local software. On Linux, file imports also require `/proc/self/fd` to verify the path of the actual open descriptor.

### Write and organize notes

| Skill                                                                                                    | Example                                                                   |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [feder-note-taking](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/feder-note-taking/SKILL.md) | Save these meeting notes, tag them and attach the supplied diagram.       |
| [feder-organize](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/feder-organize/SKILL.md)       | Create a Research project and a Fieldwork folder with a May subfolder.    |
| [feder-templates](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/feder-templates/SKILL.md)     | Show available templates and create an agenda using the meeting template. |
| [fill-out-template](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/fill-out-template/SKILL.md) | Draft an implementation plan, wait for approval and track progress.       |
| [feder-cleanup](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/feder-cleanup/SKILL.md)         | Consolidate repeated findings while keeping all decisions and open tasks. |
| [feder-split-note](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/feder-split-note/SKILL.md)   | Turn this long reference into an overview with linked topic notes.        |
| [feder-mermaid](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/feder-mermaid/SKILL.md)         | Draw the approval flow for the split preview.                             |

These skills cover saved library content. Desktop settings, window controls,
library reset and unsaved editor buffers are outside the MCP interface.
Moving notes stays within one project. Individual writes check revisions.
A split creates several notes, so review any partial results before retrying.

### Plan and resume work with Feder

Save a rough note or insert **Implementation plan** with Cmd+T or Ctrl+T. Copy
the two IDs from its YAML. The skill parses the link below as text.
Replace both example IDs before sending it to the agent.

```text
$fill-out-template Draft [Search](feder://p7e63b0a829fc/n8c1f0ad329ba) for review.
```

For a new task, try `$fill-out-template Create a plan for keyboard search in this project's Feder library.`
Save the returned reference. Review and save your edits in Feder before approving
the work. In a later session, pass the same reference with “Resume” to continue
from the first unfinished phase.

The plan’s YAML carries one status tag alongside your other tags. For example,
`tags: [search, "status:draft"]` becomes `tags: [search, "status:active"]`
after explicit approval. A pause sets `status:paused`. Completed work uses
`status:completed`, and an explicit decision to stop uses `status:abandoned`.
Keep the approved scope, phase checkboxes, checks and next action in the body.
An existing status never grants permission to implement.

Find paused plans with `search_library` using a tag filter.

```json
{ "projectIds": ["p7e63b0a829fc"], "tag": "status:paused" }
```

Older plans with a standalone `State:` line under **Status** are still readable.
On the next authorized edit the skill moves that value into the task’s tags.
It asks before resolving conflicting states.

The [two-session walkthrough](https://github.com/Askath/Feder-MCP/blob/main/.agents/skills/fill-out-template/walkthrough.md)
shows the expected note changes. Existing libraries keep their customized
templates. The skill adds missing progress fields to the task itself.
