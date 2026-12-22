/**
 * Access rules and JSON plumbing for the loopback bridge. Only the PoolDeck / Helm web apps, local dev servers, and
 * local non-browser clients may call it; any other web page in the user's browser must be refused.
 */
import { stripBom } from './localState.mjs';

const MAX_BODY_BYTES = 128 * 1024;
const MAX_DRAIN_BYTES = 8 * 1024 * 1024;
const ALLOWED_WEB_ORIGINS = new Set(['https://pooldeck.fulcrumstudios.dev', 'https://helm.fulcrumstudios.dev']);
const LOOPBACK_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;
const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1)(:\d+)?$/i;

export const httpError = (status, message, extra) => Object.assign(new Error(message), { status, extra });

const isAllowedOrigin = (origin) => ALLOWED_WEB_ORIGINS.has(origin) || LOOPBACK_ORIGIN_RE.test(origin);

/** Why a request must be refused, or `null` when it may proceed. */
export function getAccessDenial(headers) {
  // A foreign Host means DNS rebinding: a web page reaching this server through its own domain name.
  if (!LOOPBACK_HOST_RE.test(headers.host ?? '')) return 'Host not allowed by PoolDeck local bridge.';
  if (headers.origin) return isAllowedOrigin(headers.origin) ? null : 'Origin not allowed by PoolDeck local bridge.';
  // Browsers send no Origin for plain cross-site GETs (images, scripts, links) but always label them.
  const site = headers['sec-fetch-site'];
  return site && site !== 'none' && site !== 'same-origin' ? 'Cross-site requests are not allowed by PoolDeck local bridge.' : null;
}

const corsHeaders = (origin) => (origin && isAllowedOrigin(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {});

/** `body` may be a string that is already serialized JSON. */
export function writeJson(res, status, body, origin) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders(origin) });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

export function writePreflight(res, origin) {
  res.writeHead(204, {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type',
    'Access-Control-Max-Age': '600',
    ...corsHeaders(origin),
  });
  res.end();
}

/** Resolves the request's JSON object (`{}` when empty); rejects with a 400 or 413 `httpError`. */
export function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('error', reject);
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
      // Drain what a normal client over-sends so it can still read the 413; cut off anything endless.
      else if (size > MAX_DRAIN_BYTES) req.destroy(new Error('Request body kept growing past the limit.'));
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return reject(httpError(413, 'Request payload too large (max 128 KB).'));
      const text = stripBom(Buffer.concat(chunks).toString('utf8')).trim();
      let body;
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        return reject(httpError(400, 'Invalid JSON request body.'));
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reject(httpError(400, 'Request body must be a JSON object.'));
      resolve(body);
    });
  });
}
