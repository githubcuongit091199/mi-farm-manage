import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';

const origin = 'http://localhost';
const owner = 'ng.qcuong091199@gmail.com';
const legacyFolder = '10000000-0000-0000-0000-000000000001';
const worker = new Miniflare(convertV4MiniflareOptions({
  modules: [
    { type: 'ESModule', path: 'test-entry.js', contents: `
      import { handle } from './src/worker.js';
      async function google(url, options) {
        if (url.endsWith('/token')) {
          const code = options.body.get('code');
          return Response.json(code === 'no-token' ? null : { access_token: code });
        }
        const code = options.headers.Authorization.slice(7);
        if (code === 'no-profile') return Response.json(null);
        return Response.json({
          email: code === 'other' ? 'not-allowed@example.com' : '${owner}',
          email_verified: code !== 'unverified'
        });
      }
      export default { fetch: (request, env) => handle(request, env, google) };
    ` },
    ...['worker.js', 'auth.js', 'http.js', 'settings.js'].map(name => ({ type: 'ESModule', path: 'src/' + name }))
  ],
  compatibilityDate: '2025-12-24',
  bindings: { GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test' },
  d1Databases: { DB: 'test-db' },
  r2Buckets: { FILES: 'test-files' }
}));

before(async () => {
  const db = await worker.getD1Database('DB');
  const directory = new URL('../migrations/', import.meta.url);
  for (const name of (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()) {
    const sql = await readFile(new URL(name, directory), 'utf8');
    await db.batch(unstable_splitSqlQuery(sql).map(statement => db.prepare(statement)));
    if (name === '0001_initial.sql') {
      await db.prepare("INSERT INTO entries (id, kind, name, search_name, created_at) VALUES (?, 'folder', 'Tài liệu cũ', 'tai lieu cu', 0)")
        .bind(legacyFolder).run();
    }
  }
});
after(async () => worker.dispose());

function request(path, { method = 'GET', cookie, body, headers, sameOrigin = true } = {}) {
  const requestHeaders = new Headers(headers);
  if (cookie) requestHeaders.set('Cookie', cookie);
  if (method !== 'GET' && sameOrigin) requestHeaders.set('Origin', origin);
  return worker.dispatchFetch(origin + path, { method, headers: requestHeaders, body, redirect: 'manual' });
}

async function authenticate(code, wrongState = false) {
  const start = await request('/auth/google');
  assert.equal(start.status, 303);
  const redirect = new URL(start.headers.get('Location'));
  assert.equal(redirect.searchParams.get('code_challenge_method'), 'S256');
  const oauth = start.headers.getSetCookie()[0].split(';')[0];
  const query = new URLSearchParams({ code, state: wrongState ? 'wrong' : redirect.searchParams.get('state') });
  return request('/auth/callback?' + query, { cookie: oauth });
}

test('requires a valid Google callback and a verified allowlisted email', async () => {
  assert.equal((await request('/api/entries')).status, 401);
  assert.equal((await request('/api/files/10000000-0000-0000-0000-000000000000')).status, 401);
  assert.equal((await request('/api/session', { cookie: 'kho_session=invalid' }).then(r => r.json())).email, null);
  assert.equal((await authenticate('ok', true)).headers.get('Location'), '/?auth=retry');
  assert.equal((await authenticate('no-token')).headers.get('Location'), '/?auth=retry');
  for (const code of ['no-profile', 'unverified', 'other']) {
    const response = await authenticate(code);
    assert.equal(response.headers.get('Location'), '/?auth=denied');
    assert.equal(response.headers.getSetCookie().length, 1);
  }
});

test('serves the workspace background only to signed-in users', async () => {
  const path = '/api/workspace-background';
  const bucket = await worker.getR2Bucket('FILES');
  const session = await authenticate('ok');
  const cookie = session.headers.getSetCookie().find(value => value.startsWith('kho_session=')).split(';')[0];
  assert.equal((await request(path, { cookie })).status, 404);
  const bytes = new Uint8Array([82, 73, 70, 70]);
  await bucket.put('settings/workspace-background.webp', bytes);
  assert.equal((await request(path)).status, 401);
  const response = await request(path, { cookie });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'image/webp');
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
});

test('lets only the owner change login access, photo and color', async () => {
  const login = await authenticate('ok');
  assert.equal(login.headers.get('Location'), '/');
  const authCookie = response => response.headers.getSetCookie().find(value => value.startsWith('kho_session=')).split(';')[0];
  const cookie = authCookie(login);
  const access = '/api/settings/access';
  const theme = '/api/settings/appearance';
  const photo = '/api/settings/background';
  const memberEmail = 'not-allowed@example.com';
  const json = (path, method, data, auth = cookie) => request(path, {
    method, cookie: auth, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  const storedTheme = () => request('/api/session', { cookie }).then(r => r.json()).then(data => data.appearance);
  assert.equal((await request(access)).status, 401);
  assert.deepEqual(await storedTheme(), { color: '#315b51', showPhoto: true, palette: null });
  assert.equal((await json(access, 'POST', null)).status, 400);
  assert.equal((await json(access, 'POST', { email: 'invalid' })).status, 400);
  assert.equal((await json(access, 'DELETE', { email: owner })).status, 409);
  const added = await json(access, 'POST', { email: ' NOT-ALLOWED@EXAMPLE.COM ' });
  assert.deepEqual(await added.json(), { owner, emails: [memberEmail] });
  const member = await authenticate('other');
  assert.equal(member.headers.get('Location'), '/');
  const memberCookie = authCookie(member);
  assert.equal((await request(access, { cookie: memberCookie })).status, 403);
  assert.equal((await json(theme, 'PATCH', { color: '#fffaaa', showPhoto: false }, memberCookie)).status, 403);
  assert.equal((await request(photo, { method: 'PUT', cookie: memberCookie })).status, 403);
  assert.equal((await json(theme, 'PATCH', { color: null, showPhoto: true })).status, 400);
  assert.equal((await json(theme, 'PATCH', { color: '#D8E9E6' })).status, 400);
  assert.equal((await json(theme, 'PATCH', { color: '#D8E9E6', showPhoto: false })).status, 200);
  assert.deepEqual(await storedTheme(), { color: '#d8e9e6', showPhoto: false, palette: null });
  const palette = { text: '#FFF0DB', panel: '#263143', button: '#554873', accent: '#AACCF4', border: '#98A7BA', opacity: 55 };
  const validTheme = { color: '#d8e9e6', showPhoto: false, palette };
  assert.equal((await json(theme, 'PATCH', validTheme, memberCookie)).status, 403);
  assert.equal((await json(theme, 'PATCH', validTheme)).status, 200);
  const expectedPalette = { ...palette, text: '#fff0db', accent: '#aaccf4', border: '#98a7ba' };
  assert.deepEqual((await storedTheme()).palette, expectedPalette);
  for (const invalid of [{ ...palette, text: '' }, { ...palette, panel: null }, { ...palette, opacity: 100 }, []]) {
    assert.equal((await json(theme, 'PATCH', { ...validTheme, palette: invalid })).status, 400);
  }
  assert.equal((await json(theme, 'PATCH', { color: '#ABCDEF', showPhoto: true })).status, 200);
  assert.deepEqual((await storedTheme()).palette, expectedPalette);
  assert.equal((await json(theme, 'PATCH', { color: '#ABCDEF', showPhoto: true, palette: null })).status, 200);
  assert.deepEqual(await storedTheme(), { color: '#abcdef', showPhoto: true, palette: null });

  assert.equal((await request(photo, { method: 'PUT', cookie })).status, 400);
  const rejected = await request(photo, { method: 'PUT', cookie, body: '<svg/>', headers: { 'Content-Length': '6' } });
  assert.equal(rejected.status, 400);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  assert.equal((await request(photo, { method: 'PUT', cookie, body: jpeg, headers: { 'Content-Length': '4' } })).status, 200);
  const background = await request('/api/workspace-background', { cookie: memberCookie });
  assert.equal(background.headers.get('Content-Type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await background.arrayBuffer()), jpeg);

  const removed = await json(access, 'DELETE', { email: memberEmail });
  assert.deepEqual(await removed.json(), { owner, emails: [] });
  assert.equal((await request('/api/entries', { cookie: memberCookie })).status, 401);
  assert.equal((await authenticate('other')).headers.get('Location'), '/?auth=denied');
  assert.equal((await request('/api/session', { cookie }).then(r => r.json())).admin, true);
});

test('manages files in nested folders and protects upload, edit, download, and deletion', async () => {
  const loggedIn = await authenticate('ok');
  assert.equal(loggedIn.headers.get('Location'), '/');
  const cookie = loggedIn.headers.getSetCookie().find(value => value.startsWith('kho_session=')).split(';')[0];
  assert.equal((await request('/api/session', { cookie }).then(r => r.json())).email, owner);

  const folder = (data, sameOrigin = true) => request('/api/folders', {
    method: 'POST', cookie, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), sameOrigin
  });
  assert.equal((await folder({ name: 'A' }, false)).status, 403);
  assert.equal((await folder(null)).status, 400);
  assert.equal((await folder({ name: null })).status, 400);
  assert.equal((await folder({ name: 'A', parent: '10000000-0000-0000-0000-000000000000' })).status, 404);
  const first = await folder({ name: 'A', parent: null });
  assert.equal(first.status, 201);
  const a = (await first.json()).id;
  assert.equal((await folder({ name: 'A' })).status, 409);
  const b = (await folder({ name: 'B', parent: a }).then(r => r.json())).id;
  const c = (await folder({ name: 'C', parent: b }).then(r => r.json())).id;
  const nested = await request('/api/entries?parent=' + c, { cookie }).then(r => r.json());
  assert.deepEqual(nested.trail.map(item => item.name), ['A', 'B', 'C']);
  assert.deepEqual(nested.entries, []);

  const path = '/api/files?' + new URLSearchParams({ name: 'Ảnh Đẹp.png', parent: c });
  const source = new Uint8Array([137, 80, 78, 71]);
  const uploaded = await request(path, { method: 'POST', cookie, body: source, headers: { 'Content-Type': 'image/png', 'Content-Length': '4' } });
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const filePath = '/api/files/' + (await uploaded.json()).id;
  const search = await request('/api/entries?q=anh+dep', { cookie }).then(r => r.json());
  assert.equal(search.entries[0].name, 'Ảnh Đẹp.png');
  assert.equal(search.entries[0].parent_name, 'C');
  assert.equal((await request(filePath)).status, 401);
  const download = await request(filePath, { cookie });
  assert.match(download.headers.get('Content-Disposition'), /^attachment/);
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), source);
  const preview = await request(filePath + '?inline=1', { cookie });
  assert.equal(preview.headers.get('Content-Type'), 'image/png');
  assert.match(preview.headers.get('Content-Disposition'), /^inline/);
  assert.equal((await request('/api/storage', { cookie }).then(r => r.json())).bytes, 4);

  const patch = (data, options = {}) => request(filePath, {
    method: 'PATCH', cookie, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data), ...options
  });
  assert.equal((await patch({ name: 'Mới.png' }, { cookie: undefined })).status, 401);
  assert.equal((await patch({ name: 'Mới.png' }, { sameOrigin: false })).status, 403);
  for (const invalid of [null, [], {}, { name: null }, { name: ' ' }, { parent: '' }, { parent: false }]) {
    assert.equal((await patch(invalid)).status, 400);
  }
  const missingParent = '10000000-0000-0000-0000-000000000000';
  assert.equal((await patch({ name: 'Chưa đổi.png', parent: missingParent })).status, 404);
  assert.equal((await patch({ parent: search.entries[0].id })).status, 404);
  const folderEdit = await request('/api/files/' + c, {
    method: 'PATCH', cookie, body: JSON.stringify({ name: 'Không đổi thư mục' })
  });
  assert.equal(folderEdit.status, 404);
  assert.equal((await request('/api/entries?parent=' + c, { cookie }).then(r => r.json())).entries[0].name, 'Ảnh Đẹp.png');
  assert.equal((await request('/api/entries?parent=' + c + '&folders=1', { cookie }).then(r => r.json())).entries.length, 0);
  assert.deepEqual((await request('/api/entries?parent=' + b + '&folders=1', { cookie })
    .then(r => r.json())).entries.map(entry => entry.id), [c]);

  const renamed = await patch({ name: 'Đã đổi.png' });
  assert.equal(renamed.status, 200, await renamed.clone().text());
  assert.deepEqual((await request('/api/entries?q=anh+dep', { cookie }).then(r => r.json())).entries, []);
  const renamedSearch = await request('/api/entries?q=da+doi', { cookie }).then(r => r.json());
  assert.equal(renamedSearch.entries[0].parent_id, c);
  assert.equal((await patch({ parent: b })).status, 200);
  assert.deepEqual((await request('/api/entries?parent=' + c, { cookie }).then(r => r.json())).entries, []);
  const movedSearch = await request('/api/entries?q=da+doi', { cookie }).then(r => r.json());
  assert.equal(movedSearch.entries[0].parent_id, b);
  assert.equal(movedSearch.entries[0].parent_name, 'B');
  assert.equal((await patch({ parent: null })).status, 200);
  assert.equal((await request('/api/entries?q=da+doi', { cookie }).then(r => r.json())).entries[0].parent_id, null);
  const editedDownload = await request(filePath, { cookie });
  assert.equal(decodeURIComponent(editedDownload.headers.get('Content-Disposition').split("''")[1]), 'Đã đổi.png');
  assert.deepEqual(new Uint8Array(await editedDownload.arrayBuffer()), source);
  assert.equal((await request('/api/storage', { cookie }).then(r => r.json())).bytes, 4);

  const db = await worker.getD1Database('DB');
  await db.prepare('UPDATE storage_usage SET bytes = 9000000000 WHERE id = 1').run();
  const tooMuch = await request(path, { method: 'POST', cookie, body: source, headers: { 'Content-Length': '4' } });
  assert.equal(tooMuch.status, 409);
  await db.prepare('UPDATE storage_usage SET bytes = 4 WHERE id = 1').run();

  assert.equal((await request(filePath, { method: 'DELETE', cookie })).status, 200);
  assert.equal((await request(filePath, { cookie })).status, 404);
  assert.equal((await patch({ name: 'Đã xóa.png' })).status, 404);
  assert.equal((await request('/api/storage', { cookie }).then(r => r.json())).bytes, 0);
  assert.equal((await request('/auth/logout', { method: 'POST', cookie })).status, 200);
  assert.equal((await request('/api/entries', { cookie })).status, 401);
});

test('renames and moves folders without detaching children or allowing concurrent cycles', async () => {
  const session = await authenticate('ok');
  const cookie = session.headers.getSetCookie().find(value => value.startsWith('kho_session=')).split(';')[0];
  const json = (path, method, data, options = {}) => request(path, {
    method, cookie, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), ...options
  });
  const create = async (name, parent = null) => {
    const response = await json('/api/folders', 'POST', { name, parent });
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).id;
  };
  const edit = (id, changes, options) => json('/api/folders/' + id, 'PATCH', changes, options);
  const source = await create('Nguồn');
  const child = await create('Bên trong', source);
  const grandchild = await create('Sâu hơn', child);
  const destination = await create('Đích');
  await create('Trùng', destination);
  await create('Tên gốc trùng');

  const bytes = new Uint8Array([1, 2, 3]);
  const upload = await request('/api/files?' + new URLSearchParams({ name: 'Giữ nguyên.bin', parent: grandchild }), {
    method: 'POST', cookie, headers: { 'Content-Length': '3' }, body: bytes
  });
  assert.equal(upload.status, 201);
  const fileId = (await upload.json()).id;
  assert.equal((await edit(source, { name: 'Đổi' }, { cookie: undefined })).status, 401);
  assert.equal((await edit(source, { name: 'Đổi' }, { sameOrigin: false })).status, 403);
  assert.equal((await edit(source, { name: null })).status, 400);
  assert.equal((await edit(source, { parent: '' })).status, 400);
  assert.equal((await edit(source, { parent: fileId })).status, 404);
  assert.equal((await edit(fileId, { name: 'Đổi từ endpoint thư mục' })).status, 404);
  assert.equal((await edit(source, { parent: source })).status, 409);
  assert.equal((await edit(source, { parent: grandchild })).status, 409);
  assert.equal((await edit(source, { name: 'Tên gốc trùng' })).status, 409);
  assert.equal((await edit(source, { name: 'Trùng', parent: destination })).status, 409);

  const change = await edit(source, { name: 'Đã sắp xếp', parent: destination });
  assert.equal(change.status, 200, await change.clone().text());
  const search = await request('/api/entries?q=da+sap+xep', { cookie }).then(response => response.json());
  assert.equal(search.entries[0].id, source);
  assert.equal(search.entries[0].parent_id, destination);
  const nested = await request('/api/entries?parent=' + grandchild, { cookie }).then(response => response.json());
  assert.deepEqual(nested.trail.map(folder => folder.name), ['Đích', 'Đã sắp xếp', 'Bên trong', 'Sâu hơn']);
  assert.equal(nested.entries[0].id, fileId);
  const download = await request('/api/files/' + fileId, { cookie });
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), bytes);
  assert.equal((await request('/api/storage', { cookie }).then(response => response.json())).bytes, 3);
  assert.equal((await edit(source, { parent: null })).status, 200);

  const competing = await Promise.all([edit(source, { parent: destination }), edit(destination, { parent: source })]);
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
});

test('keeps the default library and supports isolated roots and moves across libraries', async () => {
  const login = await authenticate('ok');
  const cookie = login.headers.getSetCookie().find(value => value.startsWith('kho_session=')).split(';')[0];
  const create = (path, data) => request(path, {
    method: 'POST', cookie, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  const browse = params => request('/api/entries?' + new URLSearchParams(params), { cookie }).then(r => r.json());

  assert.equal((await request('/api/libraries')).status, 401);
  const initial = await request('/api/libraries', { cookie }).then(r => r.json());
  assert.deepEqual(initial.libraries, [{ id: null, name: 'Tệp của tôi' }]);
  assert.equal((await create('/api/libraries', null)).status, 400);
  assert.equal((await create('/api/libraries', { name: null })).status, 400);
  assert.equal((await create('/api/libraries', { name: 'Tệp của tôi' })).status, 409);
  const a = await create('/api/libraries', { name: 'Dự án' });
  assert.equal(a.status, 201, await a.clone().text());
  const library = await a.json();
  assert.equal((await create('/api/libraries', { name: 'Dự án' })).status, 409);
  assert.deepEqual((await request('/api/libraries', { cookie }).then(r => r.json())).libraries, [
    { id: null, name: 'Tệp của tôi' }, library
  ]);
  const root = await browse({});
  assert.ok(root.entries.some(entry => entry.id === legacyFolder));
  assert.ok(!root.entries.some(entry => entry.id === library.id));
  assert.deepEqual((await browse({ q: 'du an' })).entries, []);
  assert.deepEqual((await browse({ parent: library.id })).library, library);
  assert.deepEqual((await browse({ parent: library.id })).trail, []);
  const nested = await create('/api/folders', { name: 'Hợp đồng', parent: library.id });
  assert.equal(nested.status, 201);
  const folder = await nested.json();
  assert.deepEqual((await browse({ parent: folder.id })).trail, [{ id: folder.id, name: 'Hợp đồng' }]);
  const move = (id, parent) => request('/api/folders/' + id, { method: 'PATCH', cookie, body: JSON.stringify({ parent }) });
  assert.equal((await move(library.id, legacyFolder)).status, 404);
  assert.equal((await move(legacyFolder, library.id)).status, 200);
  assert.ok((await browse({ parent: library.id })).entries.some(entry => entry.id === legacyFolder));
  assert.ok(!(await browse({})).entries.some(entry => entry.id === legacyFolder));
  assert.equal((await move(legacyFolder, null)).status, 200);
});

test('renames a library and deletes its subtree and objects after uploads finish', async () => {
  const login = await authenticate('ok');
  const cookie = login.headers.getSetCookie().find(value => value.startsWith('kho_session=')).split(';')[0];
  const change = (path, method, data, options = {}) => request(path, {
    method, cookie, headers: { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data), ...options
  });
  const usage = () => request('/api/storage', { cookie }).then(r => r.json()).then(data => data.bytes);
  const initialBytes = await usage();
  const { id } = await change('/api/libraries', 'POST', { name: 'Bản nháp' }).then(r => r.json());
  const path = '/api/libraries/' + id;
  const { id: subfolder } = await change('/api/folders', 'POST', { name: 'Bên trong', parent: id }).then(r => r.json());
  const uploaded = await request('/api/files?' + new URLSearchParams({ name: 'Tài liệu thư viện.bin', parent: subfolder }), {
    method: 'POST', cookie, headers: { 'Content-Length': '2' }, body: new Uint8Array([10, 20])
  });
  assert.equal(uploaded.status, 201);
  const file = (await uploaded.json()).id;

  assert.equal((await change(path, 'PATCH', { name: null })).status, 400);
  assert.equal((await change(path, 'PATCH', { name: 'Dự án' })).status, 409);
  assert.equal((await change(path, 'PATCH', { name: 'TỆP CỦA TÔI' })).status, 409);
  const renamed = await change(path, 'PATCH', { name: 'Đã đổi thư viện' });
  assert.equal(renamed.status, 200);
  assert.deepEqual(await renamed.json(), { id, name: 'Đã đổi thư viện' });
  const nested = await request('/api/entries?parent=' + subfolder, { cookie }).then(r => r.json());
  assert.equal(nested.library.name, 'Đã đổi thư viện');
  assert.equal(nested.entries[0].id, file);

  assert.equal((await change(path, 'DELETE', undefined, { cookie: undefined })).status, 401);
  assert.equal((await change(path, 'DELETE', undefined, { sameOrigin: false })).status, 403);
  assert.equal((await change('/api/libraries/' + legacyFolder, 'DELETE')).status, 404);
  const pending = '10000000-0000-0000-0000-000000000002';
  const db = await worker.getD1Database('DB');
  await db.prepare(`INSERT INTO entries (id, parent_id, kind, name, search_name, created_at, size, mime, status)
    VALUES (?, ?, 'file', 'pending.bin', 'pending.bin', 0, 1, 'application/octet-stream', 'pending')`)
    .bind(pending, subfolder).run();
  assert.equal((await change(path, 'DELETE')).status, 409);
  assert.equal((await request('/api/files/' + file, { cookie })).status, 200);
  assert.equal(await usage(), initialBytes + 3);

  const bucket = await worker.getR2Bucket('FILES');
  await bucket.put(pending, new Uint8Array([30]));
  await db.prepare("UPDATE entries SET status = 'ready' WHERE id = ?").bind(pending).run();
  const deleted = await change(path, 'DELETE');
  assert.equal(deleted.status, 200, await deleted.clone().text());
  assert.equal((await change(path, 'DELETE')).status, 404);
  assert.equal((await request('/api/entries?parent=' + subfolder, { cookie })).status, 404);
  assert.equal((await request('/api/files/' + file, { cookie })).status, 404);
  assert.equal(await bucket.head(file), null);
  assert.equal(await bucket.head(pending), null);
  assert.equal(await usage(), initialBytes);
});
