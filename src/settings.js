import { configuredEmails, ownerEmail } from './auth.js';
import { HttpError, readObject, reply } from './http.js';

/** @typedef {import('./worker.js').Env} Env */
const backgroundKey = 'settings/workspace-background.webp';
const maxPhotoBytes = 5_000_000;
const colorPattern = /^#[0-9a-f]{6}$/i;

/** @param {Env} env */
export async function appearance(env) {
  const row = await env.DB.prepare('SELECT background_color, show_photo FROM workspace_settings WHERE id = 1').first();
  const color = row?.background_color;
  return {
    color: typeof color === 'string' && colorPattern.test(color) ? color : '#315b51',
    showPhoto: row?.show_photo !== 0
  };
}

/** @param {Env} env @param {Request} request */
export async function saveAppearance(env, request) {
  const { color, showPhoto } = await readObject(request);
  if (typeof color !== 'string' || !colorPattern.test(color) || typeof showPhoto !== 'boolean') {
    throw new HttpError(400, 'Màu nền hoặc chế độ ảnh không hợp lệ.');
  }
  const normalized = color.toLowerCase();
  await env.DB.prepare(`INSERT INTO workspace_settings VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET background_color = excluded.background_color, show_photo = excluded.show_photo`)
    .bind(normalized, showPhoto ? 1 : 0).run();
  return reply({ color: normalized, showPhoto });
}

/** @param {Env} env */
export async function loginAccess(env) {
  const emails = new Set(configuredEmails(env));
  const { results } = await env.DB.prepare('SELECT email, allowed FROM login_access').all();
  for (const row of results) {
    if (typeof row.email !== 'string') continue;
    if (row.allowed === 1) emails.add(row.email);
    else emails.delete(row.email);
  }
  emails.delete(ownerEmail);
  return reply({ owner: ownerEmail, emails: [...emails].sort() });
}

/** @param {Env} env @param {Request} request @param {boolean} allowed */
export async function changeLoginAccess(env, request, allowed) {
  const { email: input } = await readObject(request);
  const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) {
    throw new HttpError(400, 'Vui lòng nhập địa chỉ email hợp lệ.');
  }
  if (email === ownerEmail) throw new HttpError(409, 'Quyền của tài khoản quản trị không thể thay đổi.');
  const statements = [env.DB.prepare(`INSERT INTO login_access VALUES (?, ?)
    ON CONFLICT(email) DO UPDATE SET allowed = excluded.allowed`).bind(email, allowed ? 1 : 0)];
  if (!allowed) statements.push(env.DB.prepare('DELETE FROM sessions WHERE email = ?').bind(email));
  await env.DB.batch(statements);
  return loginAccess(env);
}

/** @param {Uint8Array} bytes */
function imageType(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png';
  if (String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/** @param {Env} env @param {Request} request */
export async function saveBackground(env, request) {
  const size = Number(request.headers.get('Content-Length'));
  if (!Number.isSafeInteger(size) || size < 1) throw new HttpError(400, 'Thiếu ảnh nền.');
  if (size > maxPhotoBytes) throw new HttpError(413, 'Ảnh nền tối đa 5 MB.');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length !== size) throw new HttpError(400, 'Ảnh nền chưa được tải đầy đủ.');
  const contentType = imageType(bytes);
  if (!contentType) throw new HttpError(400, 'Hãy chọn ảnh JPG, PNG hoặc WebP.');
  await env.FILES.put(backgroundKey, bytes, { httpMetadata: { contentType } });
  return reply({ ok: true });
}

/** @param {Env} env */
export async function getBackground(env) {
  const background = await env.FILES.get(backgroundKey);
  if (!background) throw new HttpError(404, 'Không tìm thấy ảnh nền.');
  const type = background.httpMetadata?.contentType;
  return new Response(background.body, { headers: {
    'Content-Type': type === 'image/jpeg' || type === 'image/png' ? type : 'image/webp',
    'Content-Length': String(background.size),
    'Cache-Control': 'private, no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff'
  } });
}
