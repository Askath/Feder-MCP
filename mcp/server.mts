import { requireLocalProfile, resolveLibraryFolder } from './library-folder.mjs';
import { attachmentRoots, readAttachmentFile } from './attachment-file.mts';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { configuredHttp } from './http-library.mts';
import { validateImage } from '../service/electron/storage/image-validation.cjs';
import { withIdentity } from '../service/electron/storage/identity.cjs';
import type { Note, NoteSummary } from '../service/shared/desktop-api.ts';

const rawAllowed = process.env['FEDER_ALLOWED_PROJECTS'];
const allowed =
  rawAllowed === undefined ? undefined : new Set(rawAllowed.split(',').map((id) => id.trim()));
if (allowed && [...allowed].some((id) => !/^p[a-f0-9]{12}$/.test(id)))
  throw Error('Invalid FEDER_ALLOWED_PROJECTS: use comma-separated project IDs');
const mode = process.env['FEDER_READ_ONLY'];
if (mode !== undefined && mode !== '0' && mode !== '1')
  throw Error('FEDER_READ_ONLY must be 0 or 1');
const readOnly = mode === '1';
const fileRoots = attachmentRoots(process.env['FEDER_ATTACHMENT_ROOTS']);
const explicit = process.argv[2];
const remote = configuredHttp(explicit, allowed);
const libraryFolder = remote ? '' : resolveLibraryFolder(explicit);
const sqlite = remote
  ? undefined
  : (await import('../service/electron/storage/notes.cjs')).openLibrary(libraryFolder, {
      readOnly,
    });
function local() {
  if (!sqlite) throw Error('Local library unavailable');
  return sqlite;
}
const sessionId = randomUUID();
const server = new McpServer({ name: 'feder', version: '1.0.0' }, { maxToolInputElements: 512 });
const scope = { projectId: z.string().regex(/^p[a-f0-9]{12}$/) };
const reference = { ...scope, noteId: z.string().regex(/^n[a-f0-9]{12}$/) };

function response(value: Record<string, unknown> | readonly unknown[]): CallToolResult {
  const structuredContent = Array.isArray(value)
    ? { items: value }
    : (value as Record<string, unknown>);
  return { structuredContent, content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}
const readonlyHints = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const writeHints = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const destructiveHints = { ...writeHints, destructiveHint: true };
const projectSchema = z.object({ projectId: scope.projectId, name: z.string() });
const summarySchema = z.object({
  ...reference,
  folderId: z.string().nullable(),
  title: z.string(),
  revision: z.number(),
  updatedAt: z.number(),
  tags: z.array(z.string()),
  excerpt: z.string().optional(),
});
const noteSchema = summarySchema.extend({ markdown: z.string() });
const folderSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
});
const page = {
  limit: z.number().int().min(1).max(100).default(100),
  offset: z.number().int().nonnegative().default(0),
};
function canAccess(projectId: string) {
  return !allowed || allowed.has(projectId);
}
function resolveProject(projectId: string) {
  if (!canAccess(projectId)) throw Error('SCOPE_DENIED: Project is not authorized');
  return local().resolveProject(projectId);
}
function resolveNote(projectId: string, noteId: string) {
  return local().resolveNote(projectId, noteId);
}

// Translate expected storage errors once at the protocol boundary. Unclassified
// exceptions may contain a private path or database detail; do not expose them.
function toolError(error: unknown): CallToolResult {
  const raw = error instanceof Error ? error.message : '';
  const known =
    /^(SERVER_UNAVAILABLE|AUTH_DENIED|REQUEST_REJECTED|LOCAL_LIBRARY_REQUIRED|SCOPE_DENIED|REVISION_CONFLICT|INVALID_WORKFLOW|INVALID_PATCH|AMBIGUOUS_MATCH|IMAGE_NOT_FOUND|INVALID_IMAGE|INVALID_IMAGE_INPUT|FILE_ACCESS_DENIED|PAGINATION_CHANGED): (.+)$/.exec(
      raw,
    );
  let code = known?.[1] ?? 'INTERNAL_ERROR';
  let message = known?.[2] ?? 'Feder could not complete the operation.';
  const mapped: Record<string, string> = {
    'Project not found': 'PROJECT_NOT_FOUND',
    'Note not found': 'NOTE_NOT_FOUND',
    'Note not found in project': 'NOTE_NOT_FOUND',
    'Template not found': 'TEMPLATE_NOT_FOUND',
    'Folder not found': 'FOLDER_NOT_FOUND',
    'Note revision or folder conflict': 'REVISION_CONFLICT',
    'A project with that name already exists': 'ALREADY_EXISTS',
    'A folder with that name already exists': 'ALREADY_EXISTS',
  };
  if (Object.hasOwn(mapped, raw)) {
    code = mapped[raw];
    message = raw;
  } else if (raw.startsWith('Incompatible library schema')) {
    code = 'LIBRARY_INCOMPATIBLE';
    message = 'This server does not support the library schema; use a compatible Feder release.';
  } else if (/^database (?:is locked|is busy)$/i.test(raw)) {
    code = 'LIBRARY_BUSY';
    message = 'The library is busy; reread affected data before retrying.';
  }
  return {
    isError: true,
    structuredContent: { error: { code, message } },
    content: [{ type: 'text', text: `${code}: ${message}` }],
  };
}

// All tools must explicitly declare annotations. Enforce read-only mode here
// rather than relying on every new write handler to remember a separate guard.
function registerTool<Input extends z.ZodRawShape, Output extends z.ZodRawShape | z.ZodObject>(
  name: string,
  config: {
    description: string;
    inputSchema: Input;
    outputSchema?: Output;
    annotations: ToolAnnotations;
  },
  handler: (args: z.output<z.ZodObject<Input>>) => CallToolResult | (() => Promise<CallToolResult>),
) {
  const inputSchema = z.strictObject(config.inputSchema);
  server.registerTool<Output, typeof inputSchema>(
    name,
    { ...config, inputSchema },
    async (args) => {
      try {
        if (!remote && explicit === undefined) requireLocalProfile(libraryFolder);
        if (readOnly && config.annotations.readOnlyHint !== true)
          throw Error('SCOPE_DENIED: Read-only connection');
        // A restored library can reuse internal IDs. Resolve access and perform
        // SQL in one snapshot. File tools defer their I/O until after commit.
        const result = remote
          ? handler(args)
          : local().transaction(() => handler(args), config.annotations.readOnlyHint !== true);
        return typeof result === 'function' ? await result() : result;
      } catch (error) {
        return toolError(error);
      }
    },
  );
}
function summary(note: NoteSummary) {
  return {
    projectId: local().publicProjectId(note.projectId),
    noteId: local().publicNoteId(note.id),
    ...fields(note),
  };
}
function fields(note: NoteSummary) {
  return {
    folderId: note.notebookId === note.projectId ? null : note.notebookId,
    title: note.title,
    revision: note.revision,
    updatedAt: note.updatedAt,
    tags: note.tags,
  };
}
function full(note: Note) {
  return response({ ...summary(note), markdown: note.markdown });
}
registerTool(
  'list_projects',
  {
    annotations: readonlyHints,
    outputSchema: { items: z.array(projectSchema) },
    description:
      'List projects or locate the project owning an exact short note ID. Returns only project names and IDs.',
    inputSchema: { containingNoteId: reference.noteId.optional() },
  },
  ({ containingNoteId }) =>
    remote
      ? async () => response(await remote.listProjects(containingNoteId))
      : response(
          local()
            .listPublicProjects(containingNoteId)
            .filter((p) => canAccess(String(p['projectId']))),
        ),
);
registerTool(
  'list_notes',
  {
    description: 'List up to 100 notes in one project. Use search_library for paginated inventory.',
    inputSchema: { ...scope, ...page },
    annotations: readonlyHints,
    outputSchema: { items: z.array(summarySchema) },
  },
  ({ projectId, limit, offset }) =>
    remote
      ? async () => response((await remote.search([projectId], { limit, offset }, false)).notes)
      : response([...local().publicNotes(resolveProject(projectId), '', '', { limit, offset })]),
);
registerTool(
  'search_notes',
  {
    annotations: readonlyHints,
    outputSchema: { items: z.array(summarySchema) },
    description:
      'Search saved body words by prefix and titles by substring. Returns up to 100 matches with excerpts; use search_library for checked pagination.',
    inputSchema: { ...scope, query: z.string().trim().min(1), ...page },
  },
  ({ projectId, query, limit, offset }) =>
    remote
      ? async () =>
          response((await remote.search([projectId], { query, limit, offset }, false)).notes)
      : response([...local().publicNotes(resolveProject(projectId), query, '', { limit, offset })]),
);

registerTool(
  'search_library',
  {
    annotations: readonlyHints,
    outputSchema: z.object({
      notes: z.array(summarySchema),
      nextOffset: z.number().nullable(),
      snapshot: z.string(),
    }),
    description:
      'Browse or search explicitly selected projects. Optional exact tag and title/body query. Results follow project order; browse uses recency, search uses relevance. For subsequent pages pass nextOffset as offset and the snapshot from the previous page, with the same project IDs, query and tag.',
    inputSchema: {
      projectIds: z.array(scope.projectId).min(1).max(100),
      query: z.string().trim().min(1).optional(),
      tag: z.string().trim().min(1).optional(),
      limit: z.number().int().min(1).max(100).default(30),
      offset: z.number().int().nonnegative().default(0),
      snapshot: z.string().optional(),
    },
  },
  ({ projectIds, query, tag, limit, offset, snapshot }) => {
    if (remote)
      return async () =>
        response(await remote.search(projectIds, { query, tag, limit, offset, snapshot }));
    const projectScope = [...new Set(projectIds)];
    const version = local().libraryVersion();
    const token = createHash('sha256')
      .update(JSON.stringify([sessionId, version, projectScope, query ?? null, tag ?? null]))
      .digest('hex');
    if ((offset > 0 && snapshot === undefined) || (snapshot !== undefined && snapshot !== token)) {
      throw Error('PAGINATION_CHANGED: Library or search scope changed; restart from offset 0');
    }
    const projects = projectScope.map((id) => resolveProject(id));
    const notes: ReturnType<typeof summary>[] = [];
    function finish(nextOffset: number | null) {
      if (local().libraryVersion() !== version)
        throw Error('PAGINATION_CHANGED: Library changed; restart from offset 0');
      return response({ notes, nextOffset, snapshot: token });
    }
    let skip = offset;
    for (const project of projects) {
      // Count only when continuing across projects; do not generate excerpts
      // for earlier pages or even open their Markdown bodies.
      if (skip > 0) {
        const count = local().countPublicNotes(project, query, tag);
        if (skip >= count) {
          skip -= count;
          continue;
        }
      }
      for (const note of local().publicNotes(project, query, tag, {
        limit: limit - notes.length + 1,
        offset: skip,
      })) {
        if (notes.length === limit) return finish(offset + limit);
        notes.push(note);
      }
      skip = 0;
    }
    return finish(null);
  },
);
registerTool(
  'list_tags',
  {
    annotations: readonlyHints,
    outputSchema: { items: z.array(z.string()) },
    description: 'List distinct tags in one project.',
    inputSchema: scope,
  },
  ({ projectId }) => {
    if (remote) return async () => response(await remote.tags(projectId));
    return response(local().listPublicTags(resolveProject(projectId)));
  },
);
registerTool(
  'read_note',
  {
    annotations: readonlyHints,
    outputSchema: noteSchema,
    description:
      'Read original Markdown and revision using project_id and note_id from front matter.',
    inputSchema: reference,
  },
  ({ projectId, noteId }) => {
    if (remote) return async () => response(await remote.read({ projectId, noteId }));
    const project = resolveProject(projectId);
    return full(local().readNote(project, resolveNote(project, noteId)));
  },
);
registerTool(
  'create_note',
  {
    annotations: writeHints,
    outputSchema: noteSchema,
    description:
      'Create a note with fresh IDs. For Codebase exploration or Implementation plan, supply workflow and body only. This adds status:draft. Always use a separate Implementation plan for code changes.',
    inputSchema: {
      ...scope,
      title: z.string().trim().min(1),
      markdown: z.string(),
      workflow: z.enum(['code_exploration', 'implementation_plan']).optional(),
    },
  },
  ({ projectId, title, markdown, workflow }) => {
    if (workflow) {
      if (/^\uFEFF?---[ \t]*\r?\n/.test(markdown))
        throw Error('INVALID_WORKFLOW: Supply the Markdown body without front matter.');
      markdown = `---\nshow_template_in_explorer: ${workflow}\ntags: ["status:draft"]\n---\n\n${markdown}`;
    }
    if (remote) return async () => response(await remote.create(projectId, title, markdown));
    return full(local().createNote(resolveProject(projectId), title, markdown));
  },
);
registerTool(
  'update_note',
  {
    annotations: destructiveHints,
    outputSchema: noteSchema,
    description:
      'Replace Markdown at the last read revision. On conflict reread and reconcile before retrying.',
    inputSchema: {
      ...reference,
      expectedRevision: z.number().int().positive(),
      markdown: z.string(),
    },
  },
  ({ projectId, noteId, expectedRevision, markdown }) => {
    if (remote)
      return async () =>
        response(await remote.save({ projectId, noteId, expectedRevision }, { markdown }));
    const project = resolveProject(projectId);
    return full(
      local().saveNote({
        projectId: project,
        noteId: resolveNote(project, noteId),
        expectedRevision,
        markdown,
      }),
    );
  },
);
registerTool(
  'list_templates',
  {
    annotations: readonlyHints,
    outputSchema: { items: z.array(summarySchema) },
    description:
      'List templates in projects authorized for this connection. The target project must also be authorized.',
    inputSchema: scope,
  },
  ({ projectId }) => {
    if (remote) return async () => response(await remote.templates(projectId));
    resolveProject(projectId);
    return response(
      local()
        .listTemplates()
        .filter((note) => canAccess(local().publicProjectId(note.projectId)))
        .map(summary),
    );
  },
);
registerTool(
  'read_template',
  {
    annotations: readonlyHints,
    outputSchema: noteSchema,
    description:
      'Read a global template using its owning projectId and noteId. Returns only the reusable body and revision.',
    inputSchema: reference,
  },
  ({ projectId, noteId }) => {
    if (remote) return async () => response(await remote.read({ projectId, noteId }, true));
    const project = resolveProject(projectId);
    const id = resolveNote(project, noteId);
    return full(local().readTemplateNote(id));
  },
);
const name = z.string().trim().min(1);
const folder = z.string().min(1).nullable();
const edit = { ...reference, expectedRevision: z.number().int().positive() };

registerTool(
  'create_project',
  {
    annotations: writeHints,
    outputSchema: projectSchema,
    description: 'Create an empty project without switching the desktop project.',
    inputSchema: { name },
  },
  ({ name }) => {
    if (remote) return async () => response(await remote.createProject(name));
    if (allowed) throw Error('SCOPE_DENIED: Scoped connection cannot create projects');
    const project = local().createProject(name, { activate: false });
    return response({ name: project.name, projectId: local().publicProjectId(project.id) });
  },
);
registerTool(
  'list_folders',
  {
    annotations: readonlyHints,
    outputSchema: { items: z.array(folderSchema) },
    description: 'List folder IDs, names and parent IDs. The project root is null.',
    inputSchema: scope,
  },
  ({ projectId }) =>
    remote
      ? async () => response(await remote.folders(projectId))
      : response(local().listFolders(resolveProject(projectId))),
);
registerTool(
  'create_folder',
  {
    annotations: writeHints,
    outputSchema: folderSchema,
    description: 'Create a folder within a project. Omit parentId for a top-level folder.',
    inputSchema: { ...scope, name, parentId: folder.optional() },
  },
  ({ projectId, name, parentId }) => {
    if (remote)
      return async () => response(await remote.createFolder(projectId, name, parentId ?? null));
    return response(local().createFolder(resolveProject(projectId), name, parentId ?? null));
  },
);
registerTool(
  'move_note',
  {
    annotations: destructiveHints,
    outputSchema: noteSchema,
    description:
      'Move a note within its project after checking its revision and original folder. Use null for root.',
    inputSchema: { ...edit, fromFolderId: folder, folderId: folder },
  },
  ({ projectId, noteId, expectedRevision, fromFolderId, folderId }) => {
    if (remote)
      return async () =>
        response(
          await remote.move({ projectId, noteId, expectedRevision }, folderId, fromFolderId),
        );
    const project = resolveProject(projectId);
    const moved = local().moveNote(project, resolveNote(project, noteId), folderId, {
      expectedRevision,
      fromFolderId,
    });
    if (!moved) throw Error('Move failed');
    return full(moved);
  },
);
registerTool(
  'rename_note',
  {
    annotations: destructiveHints,
    outputSchema: noteSchema,
    description: 'Change the title without replacing the Markdown.',
    inputSchema: { ...edit, title: name },
  },
  ({ projectId, noteId, title, expectedRevision }) => {
    if (remote)
      return async () =>
        response(await remote.save({ projectId, noteId, expectedRevision }, { title }));
    const project = resolveProject(projectId);
    return full(
      local().saveNote({
        projectId: project,
        noteId: resolveNote(project, noteId),
        title,
        expectedRevision,
      }),
    );
  },
);
registerTool(
  'patch_note',
  {
    annotations: destructiveHints,
    outputSchema: noteSchema,
    description:
      'Replace one or more unique literal Markdown passages atomically at the last read revision. Use either find/replacement or an edits array, not both. Replace the YAML status with status:in-progress before work and status:done with verified findings or plan outcome.',
    inputSchema: {
      ...edit,
      find: z.string().min(1).optional(),
      replacement: z.string().optional(),
      edits: z
        .array(z.object({ find: z.string().min(1), replacement: z.string() }))
        .min(1)
        .max(100)
        .optional(),
    },
  },
  ({ projectId, noteId, expectedRevision, find, replacement, edits }) => {
    function patch(note: { revision: number; markdown: string }) {
      if (note.revision !== expectedRevision)
        throw Error('REVISION_CONFLICT: Note revision conflict');
      if (
        edits
          ? find !== undefined || replacement !== undefined
          : find === undefined || replacement === undefined
      )
        throw Error('INVALID_PATCH: Supply either edits or find/replacement');
      let markdown = note.markdown;
      for (const patch of edits ?? [{ find: find!, replacement: replacement! }]) {
        const index = markdown.indexOf(patch.find);
        if (index < 0 || index !== markdown.lastIndexOf(patch.find))
          throw Error('AMBIGUOUS_MATCH: Expected a unique literal match');
        markdown = markdown.replace(patch.find, () => patch.replacement);
      }
      // A targeted patch promises exactly the requested replacements. Reject
      // candidates whose identity repair would modify other text or undo an edit.
      if (!remote && withIdentity(markdown, projectId, noteId) !== markdown)
        throw Error('INVALID_PATCH: Preserve the managed identity and valid front matter');
      return markdown;
    }
    if (remote)
      return async () => {
        const ref = { projectId, noteId, expectedRevision };
        const markdown = patch(await remote.read(ref));
        return response(await remote.save(ref, { markdown }, true));
      };
    const project = resolveProject(projectId);
    const id = resolveNote(project, noteId);
    const markdown = patch(local().readNote(project, id));
    return full(
      local().saveNote({
        projectId: project,
        noteId: id,
        expectedRevision,
        markdown,
      }),
    );
  },
);
registerTool(
  'read_image',
  {
    annotations: readonlyHints,
    description: 'Read an existing note-owned PNG or JPEG using the ID from attachment/<id>.',
    inputSchema: { ...reference, imageId: z.uuid() },
  },
  ({ projectId, noteId, imageId }) => {
    const project = remote ? projectId : resolveProject(projectId);
    const pending = remote
      ? remote.image({ projectId, noteId }, imageId)
      : local().readImage(project, resolveNote(project, noteId), imageId);
    return async () => {
      const image = await pending;
      if (!image) throw Error('IMAGE_NOT_FOUND: Image not found in note');
      return {
        content: [
          {
            type: 'image' as const,
            mimeType: String(image.mime),
            data: image.bytes.toString('base64'),
          },
        ],
      };
    };
  },
);
registerTool(
  'attach_image',
  {
    annotations: writeHints,
    outputSchema: noteSchema,
    description:
      'Append a note-owned PNG or JPEG as Markdown. Supply exactly one of raw base64 data or an absolute local filePath (requires configured attachment roots), up to 20 MiB, and plain alt text.',
    inputSchema: {
      ...edit,
      alt: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .regex(/^[^\r\n]+$/),
      data: z.string().max(27962028).base64().optional(),
      filePath: z.string().min(1).optional(),
    },
  },
  ({ projectId, noteId, expectedRevision, alt, data, filePath }) => {
    const project = remote ? projectId : resolveProject(projectId);
    const id = remote ? noteId : resolveNote(project, noteId);
    if (!canAccess(projectId)) throw Error('SCOPE_DENIED: Project is not authorized');
    return async () => {
      if ((data === undefined) === (filePath === undefined))
        throw Error('INVALID_IMAGE_INPUT: Supply exactly one of data or filePath');
      const bytes =
        filePath !== undefined
          ? await readAttachmentFile(filePath, fileRoots)
          : Buffer.from(data!, 'base64');
      let mime: ReturnType<typeof validateImage>;
      try {
        mime = validateImage(bytes);
      } catch {
        throw Error(
          'INVALID_IMAGE: Expected a valid PNG or JPEG image within size and dimension limits',
        );
      }
      if (!remote && explicit === undefined) requireLocalProfile(libraryFolder);
      const escaped = alt.replace(/[\\[\]]/g, '\\$&');
      if (remote)
        return response(
          await remote.attach({ projectId, noteId, expectedRevision }, bytes, escaped),
        );
      const saved = await local().appendImage(project, id, expectedRevision, bytes, mime, escaped, {
        projectId,
        noteId,
      });
      return response({ projectId, noteId, ...fields(saved), markdown: saved.markdown });
    };
  },
);
server.server.onclose = () => sqlite?.close();
await server.connect(new StdioServerTransport());
