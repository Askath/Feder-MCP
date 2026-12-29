import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';

const project = z.object({
  id: z.string(),
  publicId: z.string().regex(/^p[a-f0-9]{12}$/),
  name: z.string(),
});
const folder = z.object({ id: z.string(), parentId: z.string().nullable(), name: z.string() });
const note = z.object({
  id: z.string(),
  projectId: z.string(),
  notebookId: z.string(),
  title: z.string(),
  revision: z.number(),
  updatedAt: z.number(),
  tags: z.array(z.string()),
});
const summary = note.extend({
  publicId: z.string().regex(/^n[a-f0-9]{12}$/),
  archived: z.boolean().optional(),
  isTemplate: z.boolean(),
  excerpt: z.string(),
});
const full = note.extend({ markdown: z.string() });
type Project = z.infer<typeof project>;
type Ref = { projectId: string; noteId: string };
type Edit = Ref & { expectedRevision: number };
type Page = { limit: number; offset: number; query?: string; tag?: string; snapshot?: string };
const fold = (s: string) => s.normalize('NFC').toLowerCase();
function fields(n: z.infer<typeof note>) {
  return {
    folderId: n.projectId === n.notebookId ? null : n.notebookId,
    title: n.title,
    revision: n.revision,
    updatedAt: n.updatedAt,
    tags: n.tags,
  };
}
function item(n: z.infer<typeof summary>, p: Project) {
  return { projectId: p.publicId, noteId: n.publicId, ...fields(n), excerpt: n.excerpt };
}
function result(n: z.infer<typeof full>, ref: Ref) {
  return { projectId: ref.projectId, noteId: ref.noteId, ...fields(n), markdown: n.markdown };
}

export function configuredHttp(explicit: string | undefined, allowed: Set<string> | undefined) {
  const { FEDER_LIBRARY_URL: url, FEDER_TOKEN: secret, FEDER_TOKEN_FILE: file } = process.env;
  if (url === undefined && secret === undefined && file === undefined) return;
  if (explicit !== undefined || !url || (secret !== undefined) === (file !== undefined))
    throw Error('Use a server URL and one token source without a SQLite folder');
  let origin: URL;
  try {
    origin = new URL(url);
  } catch {
    throw Error('Invalid Feder server URL');
  }
  if (
    origin.username ||
    origin.password ||
    origin.href !== origin.origin + '/' ||
    !(
      origin.protocol === 'https:' ||
      (origin.protocol === 'http:' && origin.hostname === '127.0.0.1')
    )
  )
    throw Error('Use an HTTPS origin or loopback HTTP');
  const token = (file !== undefined ? readFileSync(file, 'utf8') : secret!).trim();
  if (!token || /\s/.test(token)) throw Error('Invalid Feder token');
  return new HttpLibrary(origin.origin, token, allowed);
}

class HttpLibrary {
  private readonly session = randomUUID();
  constructor(origin: string, token: string, allowed: Set<string> | undefined) {
    this.origin = origin;
    this.token = token;
    this.allowed = allowed;
  }
  private generation?: string;
  private readonly origin: string;
  private readonly token: string;
  private readonly allowed: Set<string> | undefined;
  private async call<T>(schema: z.ZodType<T>, method: string, ...args: unknown[]): Promise<T> {
    const unavailable = () =>
      Error(
        'SERVER_UNAVAILABLE: Check the Feder server and network. Check the destination before retrying a write.',
      );
    let res: Response;
    try {
      res = await fetch(this.origin + '/library', {
        method: 'POST',
        redirect: 'error',
        headers: {
          ...(this.generation ? { 'x-feder-generation': this.generation } : {}),
          authorization: 'Bearer ' + this.token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ method, args }),
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw unavailable();
    }
    if (res.status === 401 || res.status === 403)
      throw Error('AUTH_DENIED: Check the server token and project permissions.');
    if (res.status === 409) throw Error('REVISION_CONFLICT: Reread the note before retrying.');
    if (res.status === 400)
      throw Error(
        'REQUEST_REJECTED: Check the project, note and input, and verify server compatibility.',
      );
    if (!res.ok) throw unavailable();
    try {
      const body = await res.json();
      if (method === 'publicProjects')
        this.generation = z.string().uuid().optional().parse(body.generation);
      return schema.parse(body.result);
    } catch {
      throw Error('SERVER_UNAVAILABLE: Invalid response from Feder. Verify server compatibility.');
    }
  }
  private async projects() {
    return (await this.call(z.array(project), 'publicProjects')).filter(
      (p) => !this.allowed || this.allowed.has(p.publicId),
    );
  }
  private async resolve(id: string, catalog?: Project[]) {
    if (this.allowed && !this.allowed.has(id))
      throw Error('SCOPE_DENIED: Project is not authorized');
    const p = (catalog ?? (await this.projects())).find((p) => p.publicId === id);
    if (!p) throw Error('Project not found');
    return p;
  }
  private async explorer(p: Project) {
    const data = await this.call(
      z.object({ notes: z.array(summary), folders: z.array(folder) }),
      'publicExplorer',
      p.id,
    );
    return { ...data, notes: data.notes.filter((n) => !n.archived && n.projectId === p.id) };
  }
  private async lookup(ref: Ref) {
    const p = await this.resolve(ref.projectId);
    const n = (await this.explorer(p)).notes.find((n) => n.publicId === ref.noteId);
    if (!n) throw Error('Note not found');
    return { p, n };
  }
  async listProjects(containing?: string) {
    const rows = [];
    for (const p of await this.projects()) {
      if (!containing || (await this.explorer(p)).notes.some((n) => n.publicId === containing))
        rows.push({ projectId: p.publicId, name: p.name });
    }
    return rows;
  }
  async createProject(name: string) {
    if (this.allowed) throw Error('SCOPE_DENIED: Scoped connection cannot create projects');
    await this.projects();
    const created = await this.call(z.object({ id: z.string() }), 'createProject', name);
    const p = (await this.projects()).find((p) => p.id === created.id);
    if (!p) throw Error('Project not found');
    return { projectId: p.publicId, name: p.name };
  }
  async folders(id: string) {
    return (await this.explorer(await this.resolve(id))).folders;
  }
  async createFolder(id: string, name: string, parent: string | null) {
    return this.call(folder, 'createFolder', (await this.resolve(id)).id, name, parent);
  }
  async tags(id: string) {
    return [
      ...new Set((await this.explorer(await this.resolve(id))).notes.flatMap((n) => n.tags)),
    ].sort();
  }
  async templates(id: string) {
    await this.resolve(id);
    const rows = [];
    for (const p of await this.projects())
      for (const n of (await this.explorer(p)).notes) if (n.isTemplate) rows.push(item(n, p));
    return rows.sort((a, b) => a.title.localeCompare(b.title));
  }
  async read(ref: Ref, template = false) {
    const { p, n } = await this.lookup(ref);
    if (template) {
      if (!n.isTemplate) throw Error('Template not found');
      const markdown = await this.call(z.string(), 'readTemplate', n.id);
      return { ...item(n, p), markdown };
    }
    return result(await this.call(full, 'openNote', p.id, n.id), ref);
  }
  async search(ids: string[], page: Page, checked = true) {
    const { query = '', tag = '', limit, offset, snapshot } = page;
    const projects = [...new Set(ids)];
    const version = () => this.call(z.string(), 'libraryVersion');
    const before = await version();
    const key = createHash('sha256')
      .update(JSON.stringify([this.session, before, projects, query, tag]))
      .digest('hex');
    if (checked && ((offset && !snapshot) || (snapshot !== undefined && snapshot !== key)))
      throw Error('PAGINATION_CHANGED: Restart from offset 0');
    const notes = [];
    let skip = offset;
    const catalog = await this.projects();
    const scope = await Promise.all(projects.map((id) => this.resolve(id, catalog)));
    outer: for (const p of scope) {
      const { notes: rows } = await this.explorer(p);
      const hits = query
        ? await this.call(z.array(z.object({ noteId: z.string() })), 'searchNoteBodies', {
            projectId: p.id,
            query,
          })
        : [];
      const ranks = new Map(hits.map((h, i) => [h.noteId, i + 1]));
      const rank = (n: (typeof rows)[number]) =>
        fold(n.title).includes(fold(query)) ? 0 : (ranks.get(n.id) ?? Infinity);
      for (const n of rows
        .filter(
          (n) => Number.isFinite(rank(n)) && (!tag || n.tags.some((t) => fold(t) === fold(tag))),
        )
        .sort((a, b) => rank(a) - rank(b))) {
        if (skip) {
          skip--;
          continue;
        }
        notes.push(item(n, p));
        if (notes.length > limit) break outer;
      }
    }
    if ((await version()) !== before)
      throw Error('PAGINATION_CHANGED: Library changed; restart from offset 0');
    return {
      notes: notes.slice(0, limit),
      nextOffset: notes.length > limit ? offset + limit : null,
      snapshot: key,
    };
  }
  async create(id: string, title: string, markdown: string) {
    const p = await this.resolve(id);
    const saved = await this.call(full, 'saveNote', { projectId: p.id, title, markdown });
    const n = (await this.explorer(p)).notes.find((n) => n.id === saved.id);
    if (!n) throw Error('Note not found');
    return result(saved, { projectId: id, noteId: n.publicId });
  }
  async save(ref: Edit, change: { markdown: string } | { title: string }, exact = false) {
    const { p, n } = await this.lookup(ref);
    return result(
      await this.call(full, exact ? 'patchNote' : 'saveNote', {
        projectId: p.id,
        noteId: n.id,
        expectedRevision: ref.expectedRevision,
        ...change,
      }),
      ref,
    );
  }
  async move(ref: Edit, folderId: string | null, from: string | null) {
    const { p, n } = await this.lookup(ref);
    return result(
      await this.call(full, 'moveNote', p.id, n.id, folderId, ref.expectedRevision, from),
      ref,
    );
  }
  async image(ref: Ref, id: string) {
    const { p, n } = await this.lookup(ref);
    const img = await this.call(
      z.object({ mime: z.enum(['image/png', 'image/jpeg']), bytes: z.string() }).nullable(),
      'readImage',
      p.id,
      n.id,
      id,
    );
    if (!img) throw Error('IMAGE_NOT_FOUND: Image not found in note');
    return { mime: img.mime, bytes: Buffer.from(img.bytes, 'base64') };
  }
  async attach(ref: Edit, data: Buffer, alt: string) {
    const { p, n } = await this.lookup(ref);
    return result(
      await this.call(
        full,
        'appendImage',
        p.id,
        n.id,
        data.toString('base64'),
        ref.expectedRevision,
        alt,
      ),
      ref,
    );
  }
}
