import { currentSession, login, callback, logout } from './auth.js';
import { HttpError, readObject, reply } from './http.js';
import { appearance, changeLoginAccess, getBackground, loginAccess, saveAppearance, saveBackground } from './settings.js';

/** @typedef {{ DB: D1Database, FILES: R2Bucket, ALLOWED_EMAILS?: string, GOOGLE_CLIENT_ID?: string, GOOGLE_CLIENT_SECRET?: string }} Env */
/** @typedef {{ id: string, parent_id: string|null, kind: 'folder'|'file', name: string, created_at: number, size: number|null, mime: string|null, status: 'pending'|'ready'|'deleting' }} Entry */

const columns = 'id, parent_id, kind, name, created_at, size, mime, status';
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const maxUpload = 95_000_000;
const capacity = 9_000_000_000;
const pageSize = 60;
const defaultLibrary = { id: null, name: 'Tệp của tôi' };
const safeImages = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']);

/** @param {string} text */
function searchable(text) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');
}

/** @param {unknown} value */
function nameOf(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'Vui lòng nhập tên.');
  const name = value.normalize('NFC').trim();
  if (!name || name.length > 255 || name === '.' || name === '..' || /[/\\\u0000-\u001f\u007f\p{Cs}]/u.test(name)) {
    throw new HttpError(400, 'Tên phải có từ 1 đến 255 ký tự và không chứa dấu gạch chéo.');
  }
  return name;
}

/** @param {unknown} value */
function parentOf(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !idPattern.test(value)) throw new HttpError(400, 'Thư mục không hợp lệ.');
  return value;
}

/** @param {Env} env @param {URL} url */
async function list(env, url) {
  const parent = parentOf(url.searchParams.get('parent'));
  const query = searchable((url.searchParams.get('q') ?? '').trim().slice(0, 255));
  const offset = Number(url.searchParams.get('offset') ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError(400, 'Trang không hợp lệ.');
  const kindFilter = url.searchParams.get('folders') === '1' ? " AND kind = 'folder'" : '';

  const entries = query
    ? env.DB.prepare(`SELECT ${columns}, (SELECT name FROM entries p WHERE p.id = e.parent_id) AS parent_name
        FROM entries e WHERE status = 'ready' AND is_library = 0${kindFilter} AND instr(search_name, ?) > 0
        ORDER BY kind DESC, search_name, id LIMIT ? OFFSET ?`).bind(query, pageSize + 1, offset)
    : env.DB.prepare(`SELECT ${columns} FROM entries WHERE status = 'ready' AND is_library = 0${kindFilter} AND parent_id IS ?
        ORDER BY kind DESC, search_name, id LIMIT ? OFFSET ?`).bind(parent, pageSize + 1, offset);
  const trail = env.DB.prepare(`WITH RECURSIVE tree(id, parent_id, name, is_library, depth) AS (
      SELECT id, parent_id, name, is_library, 0 FROM entries WHERE id = ? AND kind = 'folder'
      UNION ALL SELECT p.id, p.parent_id, p.name, p.is_library, t.depth + 1 FROM entries p JOIN tree t ON p.id = t.parent_id
    ) SELECT id, name, is_library FROM tree ORDER BY depth DESC`).bind(parent);
  const [listed, breadcrumbs] = await env.DB.batch([entries, trail]);
  const path = /** @type {{id: string, name: string, is_library: 0|1}[]} */ (breadcrumbs.results);
  if (parent && !path.length) throw new HttpError(404, 'Không tìm thấy thư mục.');
  const root = path[0];
  const library = root?.is_library === 1 ? { id: root.id, name: root.name } : defaultLibrary;
  return reply({
    entries: listed.results.slice(0, pageSize),
    library,
    trail: path.filter(folder => folder.is_library === 0).map(({ id, name }) => ({ id, name })),
    next: listed.results.length > pageSize ? offset + pageSize : null
  });
}

/** @param {Env} env */
async function listLibraries(env) {
  const { results } = await env.DB.prepare('SELECT id, name FROM entries WHERE is_library = 1 ORDER BY search_name, id').all();
  return reply({ libraries: [defaultLibrary, ...results] });
}

/** @param {Env} env @param {Request} request @param {string} [libraryId] */
async function saveLibrary(env, request, libraryId) {
  const { name: input } = await readObject(request);
  const name = nameOf(input);
  const searchName = searchable(name);
  if (searchName === searchable(defaultLibrary.name)) throw new HttpError(409, 'Tên thư viện đã tồn tại.');
  const id = libraryId ?? crypto.randomUUID();
  try {
    if (libraryId) {
      const updated = await env.DB.prepare('UPDATE entries SET name = ?, search_name = ? WHERE id = ? AND is_library = 1 RETURNING id')
        .bind(name, searchName, id).first();
      if (!updated) throw new HttpError(404, 'Không tìm thấy thư viện.');
    } else {
      await env.DB.prepare(`INSERT INTO entries (id, kind, name, search_name, created_at, is_library)
        VALUES (?, 'folder', ?, ?, ?, 1)`).bind(id, name, searchName, Date.now()).run();
    }
  } catch (error) {
    if (String(error).includes('libraries_unique_name')) throw new HttpError(409, 'Tên thư viện đã tồn tại.');
    throw error;
  }
  return reply({ id, name }, libraryId ? 200 : 201);
}

/** @param {Env} env @param {string} id */
async function deleteLibrary(env, id) {
  const tree = `WITH RECURSIVE subtree(id) AS (
    SELECT id FROM entries WHERE id = ? AND is_library = 1
    UNION ALL SELECT e.id FROM entries e JOIN subtree p ON e.parent_id = p.id
      WHERE e.kind = 'folder' AND e.status = 'ready'
  )`;
  const uploadsFinished = "NOT EXISTS (SELECT 1 FROM entries WHERE status = 'pending' AND parent_id IN (SELECT id FROM subtree))";
  const [files, folders] = await env.DB.batch([
    env.DB.prepare(`${tree} UPDATE entries SET status = 'deleting', parent_id = NULL
      WHERE kind = 'file' AND parent_id IN (SELECT id FROM subtree) AND ${uploadsFinished}`).bind(id),
    env.DB.prepare(`${tree} DELETE FROM entries
      WHERE id IN (SELECT id FROM subtree) AND ${uploadsFinished}`).bind(id)
  ]);
  if (!folders.meta.changes) {
    const library = await env.DB.prepare('SELECT id FROM entries WHERE id = ? AND is_library = 1').bind(id).first();
    if (!library) throw new HttpError(404, 'Không tìm thấy thư viện.');
    throw new HttpError(409, 'Thư viện đang có tệp tải lên. Hãy thử lại khi tải xong.');
  }
  if (files.meta.changes) await purgeDeletedFiles(env).catch(error => console.error('Storage cleanup', error));
  return reply({ ok: true });
}

/** @param {Env} env @param {Request} request */
async function makeFolder(env, request) {
  const data = await readObject(request);
  const name = nameOf(data.name);
  const parent = parentOf(data.parent);
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(`INSERT INTO entries (id, parent_id, kind, name, search_name, created_at)
      VALUES (?, ?, 'folder', ?, ?, ?)`).bind(id, parent, name, searchable(name), Date.now()).run();
  } catch (error) {
    if (String(error).includes('invalid_parent')) throw new HttpError(404, 'Không tìm thấy thư mục cha.');
    if (String(error).includes('UNIQUE constraint failed: index')) throw new HttpError(409, 'Tên thư mục đã tồn tại.');
    throw error;
  }
  return reply({ id }, 201);
}

/** @param {Env} env @param {Request} request @param {string} id @param {'folder'|'file'} kind */
async function editEntry(env, request, id, kind) {
  const data = await readObject(request);
  const rename = Object.hasOwn(data, 'name');
  const move = Object.hasOwn(data, 'parent');
  if (!rename && !move) throw new HttpError(400, 'Thiếu tên mới hoặc thư mục đích.');
  const name = rename ? nameOf(data.name) : null;
  const parent = move ? parentOf(data.parent) : null;
  if (move && data.parent !== null && !parent) throw new HttpError(400, 'Thư mục không hợp lệ.');

  try {
    const updated = await env.DB.prepare(`WITH RECURSIVE parent_chain(id) AS (
        SELECT id FROM entries WHERE id = ? AND kind = 'folder'
        UNION SELECT e.parent_id FROM entries e JOIN parent_chain p ON e.id = p.id
          WHERE e.parent_id IS NOT NULL
      )
      UPDATE entries SET
        name = coalesce(?, name),
        search_name = coalesce(?, search_name),
        parent_id = CASE WHEN ? THEN ? ELSE parent_id END
      WHERE id = ? AND kind = ? AND status = 'ready' AND is_library = 0
        AND (? IS NULL OR EXISTS (SELECT 1 FROM entries WHERE id = ? AND kind = 'folder'))
        AND id NOT IN (SELECT id FROM parent_chain)
      RETURNING id`).bind(kind === 'folder' ? parent : null, name, name === null ? null : searchable(name),
        move, parent, id, kind, parent, parent).first();
    if (updated) return reply({ id });
  } catch (error) {
    if (kind === 'folder' && String(error).includes('folders_unique_name')) {
      throw new HttpError(409, 'Tên thư mục đã tồn tại ở vị trí đích.');
    }
    throw error;
  }

  if (parent) {
    const status = await env.DB.prepare(`SELECT
      EXISTS (SELECT 1 FROM entries WHERE id = ? AND kind = ? AND status = 'ready' AND is_library = 0) AS source_exists,
      EXISTS (SELECT 1 FROM entries WHERE id = ? AND kind = 'folder') AS target_exists`)
      .bind(id, kind, parent).first();
    if (status?.source_exists) {
      if (!status.target_exists) throw new HttpError(404, 'Không tìm thấy thư mục đích.');
      if (kind === 'folder') throw new HttpError(409, 'Không thể chuyển thư mục vào chính nó hoặc thư mục con.');
    }
  }
  throw new HttpError(404, kind === 'folder' ? 'Không tìm thấy thư mục.' : 'Không tìm thấy tệp.');
}

/** @param {Env} env @param {Request} request @param {URL} url */
async function upload(env, request, url) {
  const name = nameOf(url.searchParams.get('name'));
  const parent = parentOf(url.searchParams.get('parent'));
  const length = request.headers.get('Content-Length');
  if (!length || !/^\d+$/.test(length)) throw new HttpError(411, 'Thiếu kích thước tệp.');
  const size = Number(length);
  if (size > maxUpload) throw new HttpError(413, 'Giới hạn tải lên là 95 MB mỗi tệp.');
  if (size > 0 && !request.body) throw new HttpError(400, 'Thiếu nội dung tệp.');
  const type = (request.headers.get('Content-Type') ?? '').split(';', 1)[0].trim().toLowerCase();
  const mime = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) && type.length <= 100 ? type : 'application/octet-stream';
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(`INSERT INTO entries (id, parent_id, kind, name, search_name, created_at, size, mime, status)
      VALUES (?, ?, 'file', ?, ?, ?, ?, ?, 'pending')`).bind(id, parent, name, searchable(name), Date.now(), size, mime).run();
  } catch (error) {
    if (String(error).includes('invalid_parent')) throw new HttpError(404, 'Không tìm thấy thư mục cha.');
    if (String(error).includes('storage_full')) throw new HttpError(409, 'Kho đã đạt giới hạn dung lượng.');
    throw error;
  }

  try {
    if (request.body && size > 0) {
      const stream = new FixedLengthStream(size);
      const transfer = new AbortController();
      const write = env.FILES.put(id, stream.readable).catch(error => {
        transfer.abort(error);
        throw error;
      });
      const [flow, stored] = await Promise.allSettled([
        request.body.pipeTo(stream.writable, { signal: transfer.signal }), write
      ]);
      if (flow.status === 'rejected') throw flow.reason;
      if (stored.status === 'rejected') throw stored.reason;
    } else {
      await env.FILES.put(id, new Uint8Array());
    }
  } catch (error) {
    try { await purgeFile(env, id, 'pending'); }
    catch (cleanupError) { console.error('Upload cleanup', cleanupError); }
    throw error;
  }
  await env.DB.prepare("UPDATE entries SET status = 'ready' WHERE id = ? AND status = 'pending'").bind(id).run();
  return reply({ id }, 201);
}

/** @param {Env} env @param {string} id @param {'pending'|'deleting'} status */
async function purgeFile(env, id, status) {
  await env.FILES.delete(id);
  await env.DB.prepare('DELETE FROM entries WHERE id = ? AND status = ?').bind(id, status).run();
}

/** @param {Env} env @param {string} id @param {URL} url */
async function download(env, id, url) {
  const entry = await env.DB.prepare(`SELECT ${columns} FROM entries
    WHERE id = ? AND kind = 'file' AND status = 'ready'`).bind(id).first();
  const file = /** @type {Entry|null} */ (entry);
  if (!file) throw new HttpError(404, 'Không tìm thấy tệp.');
  const inline = url.searchParams.get('inline') === '1' && file.mime !== null && safeImages.has(file.mime);
  const object = await env.FILES.get(id);
  if (!object) throw new HttpError(404, 'Không tìm thấy nội dung tệp.');
  const filename = encodeURIComponent(file.name)
    .replace(/['()*]/g, character => '%' + character.charCodeAt(0).toString(16));
  return new Response(object.body, { headers: {
    'Content-Type': inline && file.mime ? file.mime : 'application/octet-stream',
    'Content-Length': String(object.size),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${filename}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin'
  } });
}

/** @param {Env} env */
async function purgeDeletedFiles(env) {
  const size = 50;
  for (let batch = 0; batch < 10; batch++) {
    const { results } = await env.DB.prepare("SELECT id FROM entries WHERE status = 'deleting' LIMIT ?")
      .bind(size).all();
    const ids = results.map(row => row.id).filter(id => typeof id === 'string');
    if (!ids.length) return;
    await env.FILES.delete(ids);
    const placeholders = ids.map(() => '?').join(', ');
    await env.DB.prepare(`DELETE FROM entries WHERE status = 'deleting' AND id IN (${placeholders})`)
      .bind(...ids).run();
    if (results.length < size) return;
  }
}

/** @param {Env} env */
async function cleanup(env) {
  await purgeDeletedFiles(env).catch(error => console.error('Storage cleanup', error));
  const stale = await env.DB.prepare(`SELECT id FROM entries
    WHERE status = 'pending' AND created_at < ?
    ORDER BY created_at LIMIT 50`).bind(Date.now() - 86_400_000).all();
  for (const row of stale.results) {
    if (typeof row.id !== 'string') continue;
    try { await purgeFile(env, row.id, 'pending'); }
    catch (error) { console.error('Storage cleanup', error); }
  }
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(Date.now()).run();
}

/** @param {Request} request @param {Env} env @param {typeof fetch} [googleFetch] */
export async function handle(request, env, googleFetch = fetch) {
  const url = new URL(request.url);
  const { method } = request;
  try {
    if (method === 'GET' && url.pathname === '/auth/google') return await login(request, env);
    if (method === 'GET' && url.pathname === '/auth/callback') return await callback(request, env, googleFetch);
    if (method !== 'GET' && request.headers.get('Origin') !== url.origin) {
      throw new HttpError(403, 'Yêu cầu phải đến từ trang này.');
    }
    const session = await currentSession(request, env);
    if (method === 'GET' && url.pathname === '/api/session') {
      return reply({
        email: session?.email ?? null, admin: session?.admin ?? false,
        appearance: session ? await appearance(env) : null,
        configured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)
      });
    }
    if (method === 'POST' && url.pathname === '/auth/logout') return await logout(request, env);
    if (!session) throw new HttpError(401, 'Vui lòng đăng nhập bằng tài khoản Google được cấp quyền.');

    if (method === 'GET' && url.pathname === '/api/workspace-background') return await getBackground(env);
    if (url.pathname.startsWith('/api/settings/')) {
      if (!session.admin) throw new HttpError(403, 'Cài đặt này chỉ dành cho tài khoản quản trị.');
      if (url.pathname === '/api/settings/access') {
        if (method === 'GET') return await loginAccess(env);
        if (method === 'POST' || method === 'DELETE') return await changeLoginAccess(env, request, method === 'POST');
      }
      if (method === 'PATCH' && url.pathname === '/api/settings/appearance') return await saveAppearance(env, request);
      if (method === 'PUT' && url.pathname === '/api/settings/background') return await saveBackground(env, request);
    }

    if (method === 'GET' && url.pathname === '/api/entries') return await list(env, url);
    if (url.pathname === '/api/libraries') {
      if (method === 'GET') return await listLibraries(env);
      if (method === 'POST') return await saveLibrary(env, request);
    }
    const libraryId = url.pathname.match(/^\/api\/libraries\/([^/]+)$/)?.[1];
    if (libraryId && idPattern.test(libraryId)) {
      if (method === 'PATCH') return await saveLibrary(env, request, libraryId);
      if (method === 'DELETE') return await deleteLibrary(env, libraryId);
    }
    if (method === 'POST' && url.pathname === '/api/folders') return await makeFolder(env, request);
    const folderId = url.pathname.match(/^\/api\/folders\/([^/]+)$/)?.[1];
    if (method === 'PATCH' && folderId && idPattern.test(folderId)) {
      return await editEntry(env, request, folderId, 'folder');
    }
    if (method === 'POST' && url.pathname === '/api/files') return await upload(env, request, url);
    if (method === 'GET' && url.pathname === '/api/storage') {
      const bytes = await env.DB.prepare('SELECT bytes FROM storage_usage WHERE id = 1').first('bytes');
      return reply({ bytes: typeof bytes === 'number' ? bytes : 0, capacity, maxUpload });
    }
    const id = url.pathname.match(/^\/api\/files\/([^/]+)$/)?.[1];
    if (id && idPattern.test(id)) {
      if (method === 'GET') return await download(env, id, url);
      if (method === 'PATCH') return await editEntry(env, request, id, 'file');
      if (method === 'DELETE') {
        const row = await env.DB.prepare(`UPDATE entries SET status = 'deleting'
          WHERE id = ? AND kind = 'file' AND status IN ('ready', 'deleting') RETURNING id`).bind(id).first();
        if (!row) throw new HttpError(404, 'Không tìm thấy tệp.');
        await purgeFile(env, id, 'deleting');
        return reply({ ok: true });
      }
    }
    throw new HttpError(404, 'Không tìm thấy đường dẫn.');
  } catch (error) {
    if (error instanceof HttpError) return reply({ error: error.message }, error.status);
    console.error('Worker request failed', method, error);
    return reply({ error: 'Có lỗi xảy ra. Vui lòng thử lại.' }, 500);
  }
}

export default {
  fetch: (/** @type {Request} */ request, /** @type {Env} */ env) => handle(request, env),
  scheduled: (/** @type {ScheduledController} */ _, /** @type {Env} */ env) => cleanup(env)
};
