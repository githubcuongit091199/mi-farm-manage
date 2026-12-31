import { reply } from './http.js';

/** @typedef {import('./worker.js').Env} Env */
export const ownerEmail = 'ng.qcuong091199@gmail.com';
const week = 7 * 86_400;
const sessionKey = 'kho_session';
const oauthKey = 'kho_oauth';

/** @param {Env} env */
export function configuredEmails(env) {
  return (env.ALLOWED_EMAILS ?? '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
}

/** @param {Uint8Array} bytes */
function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function randomToken() {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

/** @param {string} value */
async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

/** @param {Request} request @param {string} name */
function cookie(request, name) {
  const secure = new URL(request.url).protocol === 'https:';
  const prefix = (secure ? '__Host-' : '') + name + '=';
  return request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(prefix))?.slice(prefix.length) ?? '';
}

/** @param {Request} request @param {string} name @param {string} value @param {number} age */
function setCookie(request, name, value, age) {
  const secure = new URL(request.url).protocol === 'https:';
  return `${secure ? '__Host-' : ''}${name}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** @param {string} location @param {string[]} cookies */
function redirect(location, cookies) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 303, headers });
}

/** @param {Request} request @param {Env} env */
export async function login(request, env) {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return redirect('/?auth=setup', []);
  const verifier = randomToken();
  const state = randomToken();
  const challenge = btoa(String.fromCharCode(...await digest(verifier)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: new URL('/auth/callback', request.url).href,
    response_type: 'code',
    scope: 'openid email',
    prompt: 'select_account',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256'
  }).toString();
  return redirect(url.href, [setCookie(request, oauthKey, `${state}.${verifier}`, 600)]);
}

/** @param {Request} request @param {Env} env @param {typeof fetch} googleFetch */
export async function callback(request, env, googleFetch) {
  const clear = setCookie(request, oauthKey, '', 0);
  const [state, verifier] = cookie(request, oauthKey).split('.');
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  if (!state || !verifier || url.searchParams.get('state') !== state || !code) {
    return redirect('/?auth=retry', [clear]);
  }
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return redirect('/?auth=setup', [clear]);

  try {
    const exchange = await googleFetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: new URL('/auth/callback', url).href,
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier
      })
    });
    const token = /** @type {{access_token?: unknown}|null} */ (exchange.ok ? await exchange.json() : null);
    if (typeof token?.access_token !== 'string' || !token.access_token) return redirect('/?auth=retry', [clear]);
    const profile = await googleFetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${token.access_token}` }
    });
    const identity = /** @type {{email?: unknown, email_verified?: unknown}|null} */ (profile.ok ? await profile.json() : null);
    const email = typeof identity?.email === 'string' ? identity.email.trim().toLowerCase() : '';
    if (!email || identity?.email_verified !== true) {
      return redirect('/?auth=denied', [clear]);
    }
    const session = randomToken();
    const hash = hex(await digest(session));
    const create = env.DB.prepare(`INSERT INTO sessions (hash, email, expires_at)
      SELECT ?, ?, ? WHERE ? OR coalesce((SELECT allowed FROM login_access WHERE email = ?), ?)
      RETURNING hash`).bind(hash, email, Date.now() + week * 1000, email === ownerEmail, email, configuredEmails(env).includes(email));
    const created = await create.first();
    if (!created) return redirect('/?auth=denied', [clear]);
    const previous = cookie(request, sessionKey);
    if (previous) await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(hex(await digest(previous))).run();
    return redirect('/', [clear, setCookie(request, sessionKey, session, week)]);
  } catch {
    return redirect('/?auth=retry', [clear]);
  }
}

/** @param {Request} request @param {Env} env */
export async function currentSession(request, env) {
  const token = cookie(request, sessionKey);
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const session = await env.DB.prepare(`SELECT s.email, a.allowed FROM sessions s
    LEFT JOIN login_access a ON a.email = s.email WHERE s.hash = ? AND s.expires_at > ?`)
    .bind(hex(await digest(token)), Date.now()).first();
  if (typeof session?.email !== 'string') return null;
  const admin = session.email === ownerEmail;
  const allowed = session.allowed === 1 || (session.allowed == null && configuredEmails(env).includes(session.email));
  return admin || allowed ? { email: session.email, admin } : null;
}

/** @param {Request} request @param {Env} env */
export async function logout(request, env) {
  const token = cookie(request, sessionKey);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(hex(await digest(token))).run();
  const response = reply({ ok: true });
  response.headers.set('Set-Cookie', setCookie(request, sessionKey, '', 0));
  return response;
}
