import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createServer } from 'node:http';
import { once } from 'node:events';

async function connect(t, env) {
  const client = new Client({ name: 'http-test', version: '1' });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ['mcp/server.mts'], env }),
  );
  t.after(() => client.close());
  const raw = (name, args = {}) => client.callTool({ name, arguments: args });
  return Object.assign(async (name, args) => (await raw(name, args)).structuredContent, { raw });
}
test('rejects invalid tokens and outages without switching to local storage', async (t) => {
  const server = createServer((req, res) => res.writeHead(403).end()).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const call = await connect(t, {
    FEDER_LIBRARY_URL: 'http://127.0.0.1:' + server.address().port,
    FEDER_TOKEN: 'rejected',
  });
  assert.equal((await call('list_projects')).error.code, 'AUTH_DENIED');
  server.close();
  assert.equal((await call('list_projects')).error.code, 'SERVER_UNAVAILABLE');
});

test(
  'desktop and MCP share notes, folders, images, search and revisions',
  { skip: !process.env.FEDER_CHECKOUT },
  async (t) => {
    const fixture = (await import(process.env.FEDER_CHECKOUT + '/backend/desktop-fixture.cjs'))
      .default;
    const cleanup = [];
    t.after(async () => {
      for (const close of cleanup.reverse()) await close();
    });
    const { url, token, client } = await fixture((fn) => cleanup.push(fn));
    const env = { FEDER_LIBRARY_URL: url, FEDER_TOKEN: token };
    const call = await connect(t, env);
    const [{ projectId }] = (await call('list_projects')).items;
    const note = await client.saveNote({
      projectId: 'default',
      title: 'Desktop',
      markdown: 'Original',
    });
    const ref = { projectId, noteId: /note_id: (n\w+)/.exec(note.markdown)[1] };
    assert.equal((await call('read_note', ref)).markdown, note.markdown);
    const edit = {
      ...ref,
      expectedRevision: note.revision,
      find: 'Original',
      replacement: 'Edited by MCP',
    };
    const saved = await call('patch_note', edit);
    assert.match(saved.markdown, /Edited by MCP/);
    assert.equal((await client.openNote('default', note.id)).markdown, saved.markdown);
    assert.equal((await call('patch_note', edit)).error.code, 'REVISION_CONFLICT');
    const other = await call('create_project', { name: 'Private' });
    const scoped = await connect(t, { ...env, FEDER_ALLOWED_PROJECTS: other.projectId });
    assert.equal(
      (
        await scoped('update_note', {
          ...ref,
          expectedRevision: saved.revision,
          markdown: 'denied',
        })
      ).error.code,
      'SCOPE_DENIED',
    );
    const ro = await connect(t, { ...env, FEDER_READ_ONLY: '1' });
    assert.equal(
      (await ro('create_note', { projectId, title: 'bad', markdown: '' })).error.code,
      'SCOPE_DENIED',
    );
    assert.equal((await client.openNote('default', note.id)).markdown, saved.markdown);
    const created = await call('create_note', {
      projectId,
      title: 'Plan',
      markdown: 'Parakeet',
      workflow: 'implementation_plan',
    });
    assert.ok(created.tags.includes('status:draft'));
    assert.ok((await call('list_tags', { projectId })).items.includes('status:draft'));
    assert.equal(
      (await call('search_notes', { projectId, query: 'parake' })).items[0].noteId,
      created.noteId,
    );
    assert.equal(
      (await call('search_library', { projectIds: [projectId], tag: 'status:draft' })).notes[0]
        .noteId,
      created.noteId,
    );
    assert.equal((await call('list_notes', { projectId, limit: 1 })).items.length, 1);
    const [template] = (await call('list_templates', { projectId })).items;
    assert.ok((await call('read_template', { projectId, noteId: template.noteId })).markdown);
    const folder = await call('create_folder', { projectId, name: 'Plans' });
    assert.equal((await call('list_folders', { projectId })).items[0].id, folder.id);
    const move = {
      ...ref,
      expectedRevision: saved.revision,
      fromFolderId: null,
      folderId: folder.id,
    };
    assert.equal((await call('move_note', move)).folderId, folder.id);
    assert.equal((await call('move_note', move)).error.code, 'REVISION_CONFLICT');
    const renamed = await call('rename_note', {
      ...ref,
      expectedRevision: saved.revision,
      title: 'New',
    });
    assert.equal(renamed.title, 'New');
    const updated = await call('update_note', {
      ...ref,
      expectedRevision: renamed.revision,
      markdown: 'Updated',
    });
    assert.match(updated.markdown, /Updated/);
    const data =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const attached = await call('attach_image', {
      ...ref,
      expectedRevision: updated.revision,
      alt: 'pixel',
      data,
    });
    assert.match(attached.markdown, /attachment\//);
    const imageId = /attachment\/([^)]*)/.exec(attached.markdown)[1];
    assert.equal((await call.raw('read_image', { ...ref, imageId })).content[0].data, data);
  },
);

test(
  'reset invalidates the old scope and a fresh client can write',
  { skip: !process.env.FEDER_CHECKOUT },
  async (t) => {
    const fixture = (await import(process.env.FEDER_CHECKOUT + '/backend/desktop-fixture.cjs'))
      .default;
    const cleanup = [];
    t.after(async () => {
      for (const close of cleanup.reverse()) await close();
    });
    const { url, token } = await fixture((fn) => cleanup.push(fn));
    const env = { FEDER_LIBRARY_URL: url, FEDER_TOKEN: token };
    const old = await connect(t, env);
    const [{ projectId }] = (await old('list_projects')).items;
    const api = async (method, args = []) =>
      (
        await (
          await fetch(url + '/library', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + token },
            body: JSON.stringify({ method, args }),
          })
        ).json()
      ).result;
    const { id } = await api('previewReset');
    assert.equal(await api('resetLibrary', [id, 'DELETE LIBRARY']), true);
    assert.ok((await old('create_note', { projectId, title: 'Stale', markdown: 'Stale' })).error);
    const fresh = await connect(t, env);
    const [p] = (await fresh('list_projects')).items;
    assert.notEqual(p.projectId, projectId);
    assert.ok(
      (await fresh('create_note', { projectId: p.projectId, title: 'Fresh', markdown: 'Fresh' }))
        .noteId,
    );
  },
);
