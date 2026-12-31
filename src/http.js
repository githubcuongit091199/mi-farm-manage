export class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** @param {unknown} data @param {number} [status] */
export function reply(data, status = 200) {
  return Response.json(data, { status, headers: {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin'
  } });
}

/** @param {Request} request */
export async function readObject(request) {
  let input;
  try { input = await request.json(); }
  catch { throw new HttpError(400, 'Dữ liệu không hợp lệ.'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'Dữ liệu không hợp lệ.');
  }
  return /** @type {Record<string, unknown>} */ (input);
}
