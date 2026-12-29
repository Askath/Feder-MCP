import { parse } from 'yaml';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { delimiter, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openLibrary } from '../service/electron/storage/notes.cjs';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'feder-mcp-'));
  const desktop = openLibrary(root);
  t.after(() => {
    desktop.close();
    rmSync(root, { recursive: true, force: true });
  });
  const project = desktop.createProject('Work');
  async function connectClient(args = [root], env) {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['mcp/server.mts', ...args],
        env,
      }),
    );
    t.after(() => client.close());
    return client;
  }
  async function connect(...options) {
    const client = await connectClient(...options);
    return async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      const text = result.content[0].text;
      if (result.isError) throw Error(text);
      return JSON.parse(text);
    };
  }
  return { desktop, project, connect, connectClient };
}

test('stdio discovers the local library and respects an explicit override', async (t) => {
  const { connect } = setup(t);
  const home = mkdtempSync(join(tmpdir(), 'feder home '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = join(home, 'custom config');
  const env = { HOME: home, USERPROFILE: home, APPDATA: config, XDG_CONFIG_HOME: config };
  const base =
    process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : config;
  for (const profile of ['noteeditor', 'Feder', 'custom']) {
    const folder = join(base, profile);
    mkdirSync(folder, { recursive: true });
    const library = openLibrary(folder);
    library.createProject(profile);
    library.close();
    const call = await connect(profile === 'custom' ? [folder] : [], env);
    assert.ok((await call('list_projects')).some((p) => p.name === profile));
  }
});

test('discovery never creates a database or falls back from an invalid override', async (t) => {
  const { resolveLibraryFolder } = await import('./library-folder.mjs');
  const base = mkdtempSync(join(tmpdir(), 'feder-empty-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  assert.throws(() => resolveLibraryFolder(undefined, base), /notes.sqlite/);
  assert.deepEqual(readdirSync(base), []);
  const folder = join(base, 'Feder');
  mkdirSync(folder);
  openLibrary(folder).close();
  assert.throws(() => resolveLibraryFolder(join(base, 'missing'), base), /notes.sqlite/);
});

test('platform defaults follow the desktop application data directories', async () => {
  const { appDataPath } = await import('./library-folder.mjs');
  assert.equal(appDataPath('darwin', 'home', {}), join('home', 'Library', 'Application Support'));
  assert.equal(appDataPath('win32', 'home', {}), join('home', 'AppData', 'Roaming'));
  assert.equal(appDataPath('win32', 'home', { APPDATA: 'roaming' }), 'roaming');
  assert.equal(appDataPath('linux', 'home', {}), join('home', '.config'));
  assert.equal(appDataPath('linux', 'home', { XDG_CONFIG_HOME: 'config' }), 'config');
});

test('a plan survives concurrent desktop edits and an agent restart', async (t) => {
  const { desktop, project, connect } = setup(t);
  const call = await connect();
  const projects = await call('list_projects');
  const { projectId } = projects.find((p) => p.name === 'Work');
  const other = projects.find((p) => p.name !== 'Work');
  const template = (await call('list_templates', { projectId })).find(
    (t) => t.title === 'Implementation plan',
  );
  const readTemplate = () =>
    call('read_template', { projectId: template.projectId, noteId: template.noteId });
  const source = await readTemplate();
  const create = (markdown) => call('create_note', { projectId, title: 'Plan', markdown });
  const context = await create('---\ntags: [search]\n---\nSelection');
  const plan = await create(source.markdown + '\nSee ' + context.noteId);
  const ref = { projectId, noteId: plan.noteId };
  assert.equal((await call('list_notes', { projectId })).length, 2);
  assert.deepEqual(await call('list_tags', { projectId }), ['search']);
  assert.ok(
    (await call('search_notes', { projectId, query: 'Selection' })).some(
      (n) => n.noteId === context.noteId,
    ),
  );
  await assert.rejects(call('read_note', { noteId: plan.noteId }));
  await assert.rejects(call('read_note', { ...ref, projectId: other.projectId }));
  const local = desktop
    .listNotes(project.id)
    .find((n) => desktop.readNote(project.id, n.id).markdown === plan.markdown);
  const key = { projectId: project.id, noteId: local.id };
  desktop.saveNote({ ...key, title: 'Renamed', expectedRevision: plan.revision });
  desktop.saveNote({
    ...key,
    markdown: plan.markdown + '\nRequirement',
    expectedRevision: plan.revision + 1,
  });
  await assert.rejects(
    call('update_note', { ...ref, markdown: 'stale', expectedRevision: plan.revision }),
    /conflict/,
  );
  const resume = await connect();
  const current = await resume('read_note', ref);
  assert.equal(current.title, 'Renamed');
  const update = { ...ref, markdown: current.markdown + '\nDone' };
  await assert.rejects(resume('update_note', update));
  await assert.rejects(
    resume('update_note', {
      ...update,
      projectId: other.projectId,
      expectedRevision: current.revision,
    }),
  );
  const result = await resume('update_note', { ...update, expectedRevision: current.revision });
  assert.equal(result.revision, current.revision + 1);
  assert.equal(desktop.readVersion(project.id, local.id, current.revision), current.markdown);
  assert.match(desktop.openNote(project.id, local.id).markdown, /Requirement\nDone$/);
  assert.deepEqual(await readTemplate(), source);
  assert.deepEqual(await call('read_note', { projectId, noteId: context.noteId }), context);
});

test('creates a draft Implementation plan from a body without duplicate YAML', async (t) => {
  const { project, connect } = setup(t);
  const agent = await connect();
  const { projectId } = (await agent('list_projects')).find((p) => p.name === project.name);
  const create = (markdown) =>
    agent('create_note', { projectId, workflow: 'implementation_plan', title: 'Plan', markdown });
  await assert.rejects(create('---\ntags: [search]\n---\nBody'), /INVALID_WORKFLOW/);
  const plan = await create('## Requirements');
  assert.deepEqual(plan.tags, ['status:draft']);
  assert.match(plan.markdown, /^show_template_in_explorer: implementation_plan$/m);
  assert.match(plan.markdown, /## Requirements$/);
});

test('fill-out-template can resume a reviewed search plan by reference alone', async (t) => {
  const skill = readFileSync('.agents/skills/fill-out-template/SKILL.md', 'utf8');
  const metadata = parse(skill.split('---')[1]);
  assert.equal(metadata.name, 'fill-out-template');
  assert.ok(metadata.description);
  for (const state of ['draft', 'in-progress', 'paused', 'abandoned', 'done']) {
    assert.ok(skill.includes('status:' + state), state);
  }
  const { desktop, project, connect } = setup(t);
  const agent = await connect();
  const { projectId } = (await agent('list_projects')).find((p) => p.name === project.name);
  const templates = await agent('list_templates', { projectId });
  const template = async (title) => {
    const source = templates.find((n) => n.title === title);
    return agent('read_template', { projectId: source.projectId, noteId: source.noteId });
  };
  const plan = await template('Implementation plan');
  const exploration = await template('Codebase exploration');
  assert.match(exploration.markdown, /## Source/);
  const create = (title, markdown) => agent('create_note', { projectId, title, markdown });
  const bug = await create('Reproduction', 'Select the second hit, then narrow the query.');
  const title = 'Search loses selection after filtering';
  const rough = await create(
    title,
    `---\ntags: [search]\nowner: "Dev" # keep\n---\n${title}\n[Bug](feder://${projectId}/${bug.noteId})`,
  );
  const ref = { projectId, noteId: rough.noteId };
  const context = await agent('read_note', { projectId, noteId: bug.noteId });
  const research = await agent('create_note', {
    projectId,
    workflow: 'code_exploration',
    title: 'Codebase exploration — Search',
    markdown: '## Source\nopen-note-dialog.ts',
  });
  assert.deepEqual(research.tags, ['status:draft']);
  assert.match(research.markdown, /^show_template_in_explorer: code_exploration$/m);
  const researchRef = { projectId, noteId: research.noteId };
  const working = await agent('patch_note', {
    ...researchRef,
    expectedRevision: research.revision,
    find: 'tags: ["status:draft"]',
    replacement: 'tags: ["status:in-progress"]',
  });
  assert.deepEqual(working.tags, ['status:in-progress']);
  const findings = await agent('patch_note', {
    ...researchRef,
    expectedRevision: working.revision,
    edits: [
      { find: 'tags: ["status:in-progress"]', replacement: 'tags: ["status:done"]' },
      {
        find: 'open-note-dialog.ts',
        replacement: 'open-note-dialog.ts\nSelection uses requestedIndex.',
      },
    ],
  });
  assert.deepEqual(findings.tags, ['status:done']);
  assert.deepEqual(await template('Codebase exploration'), exploration);
  assert.equal(context.markdown, bug.markdown);
  const draft =
    rough.markdown.replace('tags: [search]', 'tags: [search, "status:draft"]') +
    `\n\n## Related notes\n[Exploration](feder://${projectId}/${findings.noteId})\n\n` +
    plan.markdown
      .slice(plan.markdown.indexOf('## Status'), plan.markdown.indexOf('## Outcome'))
      .replace(/^(?:State: draft|> .*)\r?\n/gm, '');
  const save = (call, note, markdown) =>
    call('update_note', { ...ref, expectedRevision: note.revision, markdown });
  const review = await save(agent, rough, draft);
  assert.deepEqual(review.tags, ['search', 'status:draft']);
  assert.doesNotMatch(review.markdown, /^State:/m);
  const edited = review.markdown.replace('Phase 2', 'Phase 2 — Preserve keyboard focus');
  const local = desktop.saveNote({
    projectId: project.id,
    noteId: desktop.resolveNote(project.id, ref.noteId),
    expectedRevision: review.revision,
    markdown: edited,
  });
  const approved = await agent('read_note', ref);
  assert.equal(approved.markdown, local.markdown);
  const active = await save(
    agent,
    approved,
    approved.markdown
      .replace('status:draft', 'status:in-progress')
      .replace(
        'Approval and agreed scope',
        `Approved revision ${approved.revision} — retain selection and focus`,
      ),
  );
  assert.deepEqual(active.tags, ['search', 'status:in-progress']);
  await save(
    agent,
    active,
    active.markdown
      .replace('status:in-progress', 'status:paused')
      .replace('- [ ] **Phase 1**', '- [x] **Phase 1** Selection test passed.'),
  );
  const fresh = await connect();
  const byTag = async (tag) =>
    (await fresh('search_library', { projectIds: [projectId], tag })).notes.map((n) => n.noteId);
  assert.deepEqual(await byTag('status:paused'), [ref.noteId]);
  assert.deepEqual(await byTag('status:in-progress'), []);
  const paused = await fresh('read_note', ref);
  assert.deepEqual(paused.tags, ['search', 'status:paused']);
  const next = paused.markdown.split('\n').find((line) => line.startsWith('- [ ] **Phase'));
  assert.match(next, /Phase 2 — Preserve keyboard focus/);
  const resumed = await save(
    fresh,
    paused,
    paused.markdown.replace('status:paused', 'status:in-progress'),
  );
  const done = await save(
    fresh,
    resumed,
    resumed.markdown
      .replace('status:in-progress', 'status:done')
      .replace(next, next.replace('[ ]', '[x]')) +
      '\n## Outcome\nSelection retained. Focus check passed. No deviations or remaining work.',
  );
  assert.deepEqual(done.tags, ['search', 'status:done']);
  assert.deepEqual(await byTag('status:paused'), []);
  assert.deepEqual((await byTag('status:done')).sort(), [ref.noteId, findings.noteId].sort());
  assert.ok(
    done.markdown.startsWith(
      rough.markdown.replace('tags: [search]', 'tags: [search, "status:done"]'),
    ),
  );
  assert.ok(
    done.markdown.includes(`Approved revision ${approved.revision} — retain selection and focus`),
  );
  assert.equal(done.noteId, rough.noteId);
  assert.match(done.markdown, /\[x\] \*\*Phase 2 — Preserve keyboard focus/);
  assert.equal(done.markdown.match(/Selection test passed/g)?.length, 1);
  assert.deepEqual(await fresh('read_note', ref), done);
  assert.deepEqual(await fresh('read_note', { projectId, noteId: findings.noteId }), findings);
  assert.deepEqual(await fresh('read_note', { projectId, noteId: bug.noteId }), bug);
  assert.deepEqual(await template('Implementation plan'), plan);
  assert.equal((await fresh('list_notes', { projectId })).length, 3);
});

test('migrates a legacy plan status and keeps approval and other tags in one revision', async (t) => {
  const { connect, project } = setup(t);
  const agent = await connect();
  const { projectId } = (await agent('list_projects')).find((p) => p.name === project.name);
  const approval = 'Approved revision 4 — keep selection';
  const note = await agent('create_note', {
    projectId,
    title: 'Legacy plan',
    markdown: '---\ntags: [ux, design] # preserve\n---\n## Status\nState: paused\n' + approval,
  });
  const migrated = await agent('patch_note', {
    projectId,
    noteId: note.noteId,
    expectedRevision: note.revision,
    edits: [
      { find: 'tags: [ux, design]', replacement: 'tags: [ux, design, "status:paused"]' },
      { find: '## Status\nState: paused\n', replacement: '## Status\n' },
    ],
  });
  assert.equal(migrated.revision, note.revision + 1);
  assert.deepEqual(migrated.tags, ['ux', 'design', 'status:paused']);
  assert.ok(migrated.markdown.includes('# preserve'));
  assert.ok(migrated.markdown.endsWith('## Status\n' + approval));
  const stopped = await agent('patch_note', {
    projectId,
    noteId: note.noteId,
    expectedRevision: migrated.revision,
    edits: [
      { find: '"status:paused"', replacement: '"status:abandoned"' },
      { find: approval, replacement: approval + '\n## Outcome\nDeveloper cancelled this task.' },
    ],
  });
  assert.deepEqual(stopped.tags, ['ux', 'design', 'status:abandoned']);
  assert.ok(stopped.markdown.includes(approval));
});

test('Feder skills cover the advertised MCP tools and keep discovery read-only', async (t) => {
  const { connectClient } = setup(t);
  const client = await connectClient();
  const advertised = new Set((await client.listTools()).tools.map((tool) => tool.name));
  const covered = new Set();
  const root = '.agents/skills';
  const names = readdirSync(root).filter(
    (name) => name.startsWith('feder-') || name === 'fill-out-template',
  );
  assert.equal(names.length, 10);
  const readOnly = ['feder-library', 'feder-find-note', 'feder-search'];
  const guide = readFileSync('README.md', 'utf8');
  for (const name of readOnly) assert.ok(names.includes(name), name);
  for (const name of names) {
    const file = [root, name, 'SKILL.md'].join('/');
    const skill = readFileSync(file, 'utf8');
    const meta = parse(skill.split('---')[1]);
    assert.equal(meta.name, name);
    assert.ok(meta.description?.length > 20);
    assert.ok(guide.includes(file), file);
    const tools = [
      ...skill.matchAll(/`((?:list|search|read|create|update|patch|rename|move|attach)_[a-z_]+)`/g),
    ].map((match) => match[1]);
    if (readOnly.includes(name)) {
      assert.ok(tools.includes('list_projects'));
      assert.ok(
        tools.every((tool) => /^(list|search|read)_/.test(tool)),
        file,
      );
    }
    for (const tool of tools) covered.add(tool);
  }
  assert.deepEqual(covered, advertised);
});

test('research by project, note ID, tag and content distinguishes identical titles', async (t) => {
  const { connect, desktop } = setup(t);
  desktop.createProject('Launch');
  const call = await connect();
  const projects = await call('list_projects');
  const notes = [];
  for (const { projectId, name } of projects) {
    notes.push(
      await call('create_note', {
        projectId,
        title: 'Decision',
        markdown: `---\ntags: [Release, "${name}"]\n---\nRollout policy for ${name}`,
      }),
    );
  }
  const results = [];
  for (const { projectId } of projects) {
    const tags = await call('list_tags', { projectId });
    assert.ok(tags.includes('Release'));
    const hits = await call('search_notes', { projectId, query: 'roll pol' });
    for (const hit of hits.filter((n) => n.tags.includes('Release'))) {
      results.push(await call('read_note', { projectId, noteId: hit.noteId }));
    }
  }
  assert.deepEqual(results, notes);
  const target = notes.at(-1);
  const matches = [];
  for (const { projectId } of projects) {
    const summaries = await call('list_notes', { projectId });
    matches.push(...summaries.filter((note) => note.noteId === target.noteId));
  }
  assert.equal(matches.length, 1);
  assert.equal(matches[0].projectId, target.projectId);
  await assert.rejects(call('read_note', { projectId: notes[0].projectId, noteId: target.noteId }));
});

test('library discovery finds the owning project without silently widening scope', async (t) => {
  const { connect } = setup(t);
  const call = await connect();
  const projects = await call('list_projects');
  const projectIds = projects.map((p) => p.projectId);
  const [first, second] = await Promise.all(
    projects.map(({ projectId }) =>
      call('create_note', {
        projectId,
        title: 'Shared',
        markdown: '---\ntags: [Release]\n---\nLaunch window',
      }),
    ),
  );
  assert.deepEqual(await call('list_projects', { containingNoteId: second.noteId }), [projects[1]]);
  const query = { projectIds, query: 'launch win', tag: 'release', limit: 1 };
  const page = await call('search_library', query);
  assert.equal(page.notes.length, 1);
  assert.equal(page.nextOffset, 1);
  const last = await call('search_library', {
    ...query,
    offset: page.nextOffset,
    snapshot: page.snapshot,
  });
  assert.equal(last.nextOffset, null);
  assert.deepEqual(
    new Set([page.notes[0].noteId, last.notes[0].noteId]),
    new Set([first.noteId, second.noteId]),
  );
  assert.equal(
    (await call('search_library', { ...query, projectIds: [first.projectId] })).notes[0].noteId,
    first.noteId,
  );
  await assert.rejects(call('search_library', { query: 'launch' }));
  await assert.rejects(
    call('search_library', { ...query, projectIds: [...projectIds, 'p000000000000'] }),
  );
});

test('organize, rename and patch a note with revision and folder checks', async (t) => {
  const { connect, desktop, project } = setup(t);
  const call = await connect();
  const { projectId } = await call('create_project', { name: 'Archive' });
  assert.equal(desktop.getProjects().lastProjectId, project.id);
  const folder = await call('create_folder', { projectId, name: 'Plans' });
  const child = await call('create_folder', { projectId, name: 'May', parentId: folder.id });
  assert.ok(
    (await call('list_folders', { projectId })).some(
      (f) => f.id === child.id && f.parentId === folder.id,
    ),
  );
  const note = await call('create_note', { projectId, title: 'Plan', markdown: 'one two one' });
  const ref = { projectId, noteId: note.noteId, expectedRevision: note.revision };
  await assert.rejects(call('patch_note', { ...ref, find: 'one', replacement: 'three' }), /unique/);
  await assert.rejects(
    call('patch_note', { ...ref, find: 'missing', replacement: 'three' }),
    /unique/,
  );
  const patched = await call('patch_note', { ...ref, find: 'two', replacement: '$& three' });
  assert.ok(patched.markdown.endsWith('one $& three one'));
  await assert.rejects(call('rename_note', { ...ref, title: 'Old' }), /conflict/);
  const renamed = await call('rename_note', {
    ...ref,
    expectedRevision: patched.revision,
    title: 'New',
  });
  assert.equal(renamed.title, 'New');
  assert.equal(renamed.markdown, patched.markdown);
  const move = {
    ...ref,
    expectedRevision: renamed.revision,
    fromFolderId: null,
    folderId: child.id,
  };
  await assert.rejects(call('move_note', { ...move, fromFolderId: folder.id }), /conflict/);
  await assert.rejects(
    call('move_note', { ...move, folderId: desktop.createFolder(project.id, 'Other', null).id }),
  );
  const moved = await call('move_note', move);
  assert.equal(moved.folderId, child.id);
  assert.equal(moved.revision, renamed.revision + 1);
  await assert.rejects(call('move_note', move), /conflict/);
  const root = await call('move_note', {
    ...move,
    expectedRevision: moved.revision,
    fromFolderId: child.id,
    folderId: null,
  });
  assert.equal(root.folderId, null);
});

test('images are revision checked and readable only from their owning note', async (t) => {
  const { connect, connectClient } = setup(t);
  const call = await connect();
  const { projectId } = (await call('list_projects'))[0];
  const create = () => call('create_note', { projectId, title: 'Sketch', markdown: 'Draft' });
  const note = await create();
  const other = await create();
  const args = {
    projectId,
    noteId: note.noteId,
    expectedRevision: note.revision,
    alt: 'Diagram',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  };
  await assert.rejects(call('attach_image', { ...args, data: 'aGVsbG8=' }));
  const saved = await call('attach_image', args);
  assert.equal(saved.revision, note.revision + 1);
  await assert.rejects(call('attach_image', args), /conflict/);
  const imageId = /attachment\/([a-f0-9-]+)/.exec(saved.markdown)[1];
  await assert.rejects(
    call('read_image', { projectId, noteId: other.noteId, imageId }),
    /not found/,
  );
  const client = await connectClient();
  const result = await client.callTool({
    name: 'read_image',
    arguments: { projectId, noteId: note.noteId, imageId },
  });
  assert.equal(result.content[0].data, args.data);
  assert.equal(result.content[0].mimeType, 'image/png');
});

test('scoped read-only connections cannot discover or modify unrelated projects', async (t) => {
  const { desktop, project, connectClient } = setup(t);
  const projectId = desktop.publicProjectId(project.id);
  const other = desktop.publicProjectId('default');
  const note = desktop.createNote('default', 'Private', 'Private text');
  const visible = desktop.createNote(project.id, 'Visible', 'Privacy guide');
  const client = await connectClient(undefined, {
    FEDER_ALLOWED_PROJECTS: projectId,
    FEDER_READ_ONLY: '1',
  });
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const hits = await call('search_notes', { projectId, query: 'PRIV' });
  assert.equal(hits.structuredContent.items.length, 1);
  assert.equal(hits.structuredContent.items[0].noteId, desktop.publicNoteId(visible.id));
  assert.equal(hits.structuredContent.items[0].excerpt, 'Privacy guide');
  const listed = await call('list_projects');
  assert.deepEqual(JSON.parse(listed.content[0].text), [{ projectId, name: project.name }]);
  assert.ok(
    (await call('read_note', { projectId: other, noteId: desktop.publicNoteId(note.id) })).isError,
  );
  assert.ok(
    (await call('create_note', { projectId, title: 'Forbidden', markdown: 'Body' })).isError,
  );
  assert.ok((await call('create_project', { name: 'Forbidden' })).isError);
  assert.deepEqual(JSON.parse((await call('list_templates', { projectId })).content[0].text), []);
});

test('tool annotations and structured results match the declared contract', async (t) => {
  const { connectClient } = setup(t);
  const client = await connectClient();
  const tools = (await client.listTools()).tools;
  assert.equal(tools.find((t) => t.name === 'read_note').annotations.readOnlyHint, true);
  assert.equal(tools.find((t) => t.name === 'update_note').annotations.destructiveHint, true);
  const result = await client.callTool({ name: 'list_projects', arguments: {} });
  assert.deepEqual(result.structuredContent.items, JSON.parse(result.content[0].text));
});

test('patches several passages atomically and rejects marker-only images', async (t) => {
  const { connect } = setup(t);
  const call = await connect();
  const { projectId } = (await call('list_projects'))[0];
  const note = await call('create_note', { projectId, title: 'Plan', markdown: 'first second' });
  const ref = { projectId, noteId: note.noteId, expectedRevision: note.revision };
  await assert.rejects(
    call('patch_note', {
      ...ref,
      edits: [
        { find: 'first', replacement: 'one' },
        { find: 'missing', replacement: 'two' },
      ],
    }),
    /unique/,
  );
  assert.deepEqual(await call('read_note', { projectId, noteId: note.noteId }), note);
  const patched = await call('patch_note', {
    ...ref,
    edits: [
      { find: 'first', replacement: 'one' },
      { find: 'second', replacement: 'two' },
    ],
  });
  assert.match(patched.markdown, /one two$/);
  assert.equal(patched.revision, note.revision + 1);
  const fake = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    Buffer.alloc(4),
    Buffer.from('IHDRIEND'),
    Buffer.alloc(4),
  ]);
  await assert.rejects(
    call('attach_image', {
      ...ref,
      expectedRevision: patched.revision,
      alt: 'broken',
      data: fake.toString('base64'),
    }),
    /image|PNG|JPEG/i,
  );
});

test('atomic patches reject any managed identity or malformed metadata rewrite', async (t) => {
  const { desktop, project, connectClient } = setup(t);
  const projectId = desktop.publicProjectId(project.id);
  const client = await connectClient();
  const call = (name, args) => client.callTool({ name, arguments: args });
  const created = await call('create_note', {
    projectId,
    title: 'Plan',
    markdown: '---\ntags: [safe]\n---\nfirst second',
  });
  const note = created.structuredContent;
  const ref = { projectId, noteId: note.noteId, expectedRevision: note.revision };
  for (const edits of [
    [
      { find: `note_id: ${note.noteId}`, replacement: 'note_id: n000000000000' },
      { find: 'first', replacement: 'one' },
    ],
    [
      { find: 'tags: [safe]', replacement: 'tags: [' },
      { find: 'first', replacement: 'one' },
    ],
  ]) {
    const result = await call('patch_note', { ...ref, edits });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, 'INVALID_PATCH');
    const current = await call('read_note', { projectId, noteId: note.noteId });
    assert.deepEqual(current.structuredContent, note);
  }
  const valid = await call('patch_note', {
    ...ref,
    edits: [{ find: 'tags: [safe]', replacement: 'tags: [done]' }],
  });
  assert.deepEqual(valid.structuredContent.tags, ['done']);
});

test('SQL pagination selects the requested storage page and crosses project boundaries', async (t) => {
  const { desktop, project, connect } = setup(t);
  const other = desktop.createProject('Other');
  const projectId = desktop.publicProjectId(project.id);
  const otherId = desktop.publicProjectId(other.id);
  for (const owner of [project.id, other.id]) {
    desktop.createNote(owner, 'Page title only', '---\ntags: [wanted]\n---\nplain body');
    desktop.createNote(owner, 'Body only', '---\ntags: [wanted]\n---\npage body');
    desktop.createNote(owner, 'Page both', '---\ntags: [wanted]\n---\npage body');
    desktop.createNote(owner, 'Excluded by tag page', 'page body');
  }
  const allFirst = [...desktop.publicNotes(project.id, 'page', 'wanted')];
  assert.equal(desktop.countPublicNotes(project.id, 'page', 'wanted'), 3);
  assert.deepEqual(
    [...desktop.publicNotes(project.id, 'page', 'wanted', { limit: 1, offset: 2 })],
    allFirst.slice(2, 3),
  );
  const allOther = [...desktop.publicNotes(other.id, 'page', 'wanted')];
  const call = await connect();
  const filters = { projectIds: [projectId, otherId], query: 'page', tag: 'wanted', limit: 2 };
  const first = await call('search_library', filters);
  const second = await call('search_library', {
    ...filters,
    offset: first.nextOffset,
    snapshot: first.snapshot,
  });
  const third = await call('search_library', {
    ...filters,
    offset: second.nextOffset,
    snapshot: second.snapshot,
  });
  assert.equal(first.nextOffset, 2);
  assert.equal(second.nextOffset, 4);
  assert.equal(third.nextOffset, null);
  assert.deepEqual([...first.notes, ...second.notes, ...third.notes], [...allFirst, ...allOther]);
  assert.deepEqual(
    await call('search_notes', { projectId, query: 'page', limit: 1, offset: 2 }),
    [...desktop.publicNotes(project.id, 'page')].slice(2, 3),
  );
});

test('bounded search includes context and rejects a stale paging snapshot', async (t) => {
  const { desktop, project, connect } = setup(t);
  const projectId = desktop.publicProjectId(project.id);
  for (let i = 0; i < 105; i++)
    desktop.createNote(project.id, `Note ${i}`, `Long note body ${i} unique topic`);
  const call = await connect();
  const notes = await call('list_notes', { projectId });
  assert.equal(notes.length, 100);
  assert.match(notes[0].excerpt, /unique topic/);
  const filter = { projectIds: [projectId], query: 'unique topic', limit: 1 };
  const first = await call('search_library', filter);
  assert.equal(first.notes.length, 1);
  assert.match(first.notes[0].excerpt, /unique topic/);
  const second = await call('search_library', {
    ...filter,
    offset: first.nextOffset,
    snapshot: first.snapshot,
  });
  assert.notEqual(second.notes[0].noteId, first.notes[0].noteId);
  desktop.createNote(project.id, 'New', 'unique topic');
  await assert.rejects(
    call('search_library', { ...filter, offset: first.nextOffset, snapshot: first.snapshot }),
    /PAGINATION_CHANGED/,
  );
});

test('scoped write access cannot leak project ownership, write across scope or read excluded templates', async (t) => {
  const { desktop, project, connectClient } = setup(t);
  const projectId = desktop.publicProjectId(project.id);
  const other = desktop.publicProjectId('default');
  const privateNote = desktop.createNote('default', 'Private', 'Private');
  const privateId = desktop.publicNoteId(privateNote.id);
  const client = await connectClient(undefined, { FEDER_ALLOWED_PROJECTS: projectId });
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const list = await call('list_projects', { containingNoteId: privateId });
  assert.deepEqual(list.structuredContent.items, []);
  const denied = await call('create_note', {
    projectId: other,
    title: 'Forbidden',
    markdown: 'body',
  });
  assert.equal(denied.isError, true);
  assert.equal(denied.structuredContent.error.code, 'SCOPE_DENIED');
  const mixed = await call('search_library', { projectIds: [projectId, other] });
  assert.equal(mixed.structuredContent.error.code, 'SCOPE_DENIED');
  const createProject = await call('create_project', { name: 'Forbidden' });
  assert.equal(createProject.structuredContent.error.code, 'SCOPE_DENIED');
  const ok = await call('create_note', { projectId, title: 'Allowed', markdown: 'body' });
  assert.equal(ok.isError ?? false, false);
  const stale = await call('update_note', {
    projectId,
    noteId: ok.structuredContent.noteId,
    expectedRevision: 999,
    markdown: 'stale',
  });
  assert.equal(stale.structuredContent.error.code, 'REVISION_CONFLICT');
  const wrongPair = await call('read_note', { projectId, noteId: privateId });
  assert.equal(wrongPair.structuredContent.error.code, 'NOTE_NOT_FOUND');
  const unrecognized = await call('create_note', {
    projectId,
    title: 'Unexpected',
    markdown: 'body',
    useAdmin: true,
  });
  assert.equal(unrecognized.isError, true);
  assert.equal(desktop.listNotes(project.id).length, 1);
});

test('search continuation requires the snapshot and unchanged scope or filters', async (t) => {
  const { desktop, project, connect } = setup(t);
  const projectId = desktop.publicProjectId(project.id);
  desktop.createNote(project.id, 'First', 'Topic');
  desktop.createNote(project.id, 'Second', 'Topic');
  const call = await connect();
  const filters = { projectIds: [projectId], limit: 1, query: 'Topic' };
  const page = await call('search_library', filters);
  await assert.rejects(
    call('search_library', { ...filters, offset: page.nextOffset }),
    /PAGINATION_CHANGED/,
  );
  await assert.rejects(
    call('search_library', {
      ...filters,
      query: 'changed',
      offset: page.nextOffset,
      snapshot: page.snapshot,
    }),
    /PAGINATION_CHANGED/,
  );
  assert.equal(
    (await call('search_library', { ...filters, offset: page.nextOffset, snapshot: page.snapshot }))
      .nextOffset,
    null,
  );
});

test('local-file attachments are opt-in, confined to roots and reject symlinks', async (t) => {
  const { desktop, project, connect } = setup(t);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'feder-attachment-root-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'feder-attachment-outside-')));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const allowedFile = join(root, 'allowed.png');
  const outsideFile = join(outside, 'outside.png');
  writeFileSync(allowedFile, Buffer.from(png, 'base64'));
  writeFileSync(outsideFile, Buffer.from(png, 'base64'));
  const projectId = desktop.publicProjectId(project.id);
  const unrestricted = await connect();
  const note = await unrestricted('create_note', {
    projectId,
    title: 'File import',
    markdown: 'Body',
  });
  const ref = { projectId, noteId: note.noteId, expectedRevision: note.revision, alt: 'Test' };
  await assert.rejects(
    unrestricted('attach_image', { ...ref, filePath: allowedFile }),
    /FILE_ACCESS_DENIED/,
  );
  const scoped = await connect(undefined, { FEDER_ATTACHMENT_ROOTS: [root].join(delimiter) });
  await assert.rejects(
    scoped('attach_image', { ...ref, filePath: outsideFile }),
    /FILE_ACCESS_DENIED/,
  );
  await assert.rejects(
    scoped('attach_image', { ...ref, filePath: allowedFile, data: png }),
    /INVALID_IMAGE_INPUT/,
  );
  if (process.platform !== 'win32') {
    const link = join(root, 'link.png');
    symlinkSync(outsideFile, link);
    await assert.rejects(scoped('attach_image', { ...ref, filePath: link }), /FILE_ACCESS_DENIED/);
    const internal = join(root, 'internal-link.png');
    symlinkSync(allowedFile, internal);
    await assert.rejects(
      scoped('attach_image', { ...ref, filePath: internal }),
      /FILE_ACCESS_DENIED/,
    );
  }
  const saved = await scoped('attach_image', { ...ref, filePath: allowedFile });
  assert.equal(saved.revision, note.revision + 1);
  assert.match(saved.markdown, /attachment\/[a-f0-9-]+/);
});

// Simulate different parent-directory mappings during realpath/open/lstat. The
// pathname appears confined before/after opening, but the FD is actually outside.
test(
  'Linux local import checks the actual opened descriptor against the allowlist',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { readAttachmentFile } = await import('./attachment-file.mts');
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'feder-attachment-race-')));
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'feder-attachment-private-')));
    t.after(() => {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    });
    const requested = join(root, 'image.png');
    const privatePath = join(outside, 'image.png');
    writeFileSync(requested, 'public');
    writeFileSync(privatePath, 'private');
    const open = fsPromises.open;
    const lstat = fsPromises.lstat;
    const mockedOpen = t.mock.method(fsPromises, 'open', (path, ...args) =>
      open(path === requested ? privatePath : path, ...args),
    );
    const mockedLstat = t.mock.method(fsPromises, 'lstat', (path, ...args) =>
      lstat(path === requested ? privatePath : path, ...args),
    );
    syncBuiltinESMExports();
    try {
      await assert.rejects(readAttachmentFile(requested, [root]), /FILE_ACCESS_DENIED/);
    } finally {
      mockedOpen.mock.restore();
      mockedLstat.mock.restore();
      syncBuiltinESMExports();
    }
  },
);

test('automatic SQLite discovery stops on a cloud switch, explicit folders still work', async (t) => {
  const { connect } = setup(t);
  const home = mkdtempSync(join(tmpdir(), 'feder-cloud-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    XDG_CONFIG_HOME: home,
  };
  const base = process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : home;
  const folder = join(base, 'Feder');
  mkdirSync(folder, { recursive: true });
  openLibrary(folder).close();
  const automatic = await connect([], env);
  const profile = join(folder, 'library-connection.json');
  writeFileSync(profile, JSON.stringify({ remote: true, url: 'https://example.org' }));
  const { resolveLibraryFolder } = await import('./library-folder.mjs');
  assert.throws(() => resolveLibraryFolder(undefined, base), /SQLite/);
  await assert.rejects(automatic('list_projects'), /LOCAL_LIBRARY_REQUIRED/);
  const explicit = await connect([folder], env);
  assert.ok((await explicit('list_projects')).length);
  writeFileSync(profile, '{');
  assert.throws(() => resolveLibraryFolder(undefined, base), /SQLite/);
  writeFileSync(profile, JSON.stringify({ remote: false }));
  assert.throws(() => resolveLibraryFolder(undefined, base), /SQLite/);
  await assert.rejects(automatic('list_projects'), /LOCAL_LIBRARY_REQUIRED/);
  writeFileSync(profile, JSON.stringify({ remote: false, url: '' }));
  assert.ok((await automatic('list_projects')).length);
  writeFileSync(join(folder, 'cloud-session.json'), JSON.stringify({ pid: process.pid }));
  assert.throws(() => resolveLibraryFolder(undefined, base), /SQLite/);
});

test('a live MCP client must reread restored notes before editing', async (t) => {
  const { desktop, project, connect } = setup(t);
  const call = await connect();
  const projectId = (await call('list_projects')).find((p) => p.name === project.name).projectId;
  const note = await call('create_note', { projectId, title: 'Review', markdown: 'Version one' });
  const ref = { projectId, noteId: note.noteId };
  const out = mkdtempSync(join(tmpdir(), 'feder-safe-copy-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const snapshot = await desktop.exportLibrary(out);
  const before = await call('update_note', {
    ...ref,
    expectedRevision: note.revision,
    markdown: note.markdown + ' edits',
  });
  assert.equal(await desktop.restoreLibrary(snapshot), true);
  await assert.rejects(
    call('update_note', { ...ref, expectedRevision: before.revision, markdown: before.markdown }),
    /REVISION_CONFLICT/,
  );
  const current = await call('read_note', ref);
  assert.ok(current.revision > before.revision);
  assert.equal(current.markdown, note.markdown);
});

test('scoped clients cannot follow the default project into a different restored library', async (t) => {
  const { desktop, connect } = setup(t);
  const folder = mkdtempSync(join(tmpdir(), 'feder-replacement-'));
  const replacement = openLibrary(folder);
  t.after(() => {
    replacement.close();
    rmSync(folder, { recursive: true, force: true });
  });
  replacement.createNote('default', 'Private', 'Private');
  const projectId = desktop.publicProjectId('default');
  const call = await connect(undefined, { FEDER_ALLOWED_PROJECTS: projectId });
  assert.ok((await call('list_notes', { projectId })).length);
  const backup = await replacement.exportLibrary(folder);
  await desktop.restoreLibrary(backup);
  await assert.rejects(call('list_notes', { projectId }), /PROJECT_NOT_FOUND/);
  await assert.rejects(
    call('create_note', { projectId, title: 'Forbidden', markdown: 'Forbidden' }),
    /PROJECT_NOT_FOUND/,
  );
  assert.equal(
    desktop.listNotes('default').some((n) => n.title === 'Forbidden'),
    false,
  );
});
