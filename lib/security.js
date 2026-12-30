const crypto = require('crypto');

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const SESSION_COOKIE_NAME = 'tanza_session';
const fallbackSigningKey = crypto.randomBytes(32);
const revokedTokenIds = new Set();

let claimedPasscodeHash = null;

function getSigningKey() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) {
    return crypto.createHash('sha256').update(process.env.SESSION_SECRET.trim()).digest();
  }
  if (process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim()) {
    return crypto.createHash('sha256').update(`tanza-session:${process.env.ADMIN_PASSCODE.trim()}`).digest();
  }
  return fallbackSigningKey;
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input) {
  const padded = String(input || '').replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

function hashPasscode(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasscodeHash(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

function verifyEnvPasscode(password) {
  const envPass = process.env.ADMIN_PASSCODE;
  if (!envPass) return false;
  const a = crypto.createHash('sha256').update(String(password)).digest();
  const b = crypto.createHash('sha256').update(String(envPass)).digest();
  return crypto.timingSafeEqual(a, b);
}

function setClaimedPasscodeHash(hash) {
  if (typeof hash === 'string' && hash.includes(':')) {
    claimedPasscodeHash = hash;
  }
}

function getClaimedPasscodeHash() {
  return claimedPasscodeHash;
}

function getAuthState() {
  const envConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim());
  return {
    envConfigured,
    claimed: Boolean(claimedPasscodeHash),
    needsSetup: !envConfigured && !claimedPasscodeHash,
  };
}

function claimInitialPasscode(password) {
  const state = getAuthState();
  if (!state.needsSetup) {
    return { ok: false, error: 'Owner passcode is already configured.' };
  }
  const trimmed = String(password || '').trim();
  if (trimmed.length < 6) {
    return { ok: false, error: 'Passcode must be at least 6 characters.' };
  }
  claimedPasscodeHash = hashPasscode(trimmed);
  return { ok: true, hash: claimedPasscodeHash };
}

function verifyOwnerPasscode(password) {
  if (process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim()) {
    return verifyEnvPasscode(password);
  }
  if (claimedPasscodeHash) {
    return verifyPasscodeHash(password, claimedPasscodeHash);
  }
  return false;
}

function signTokenPayload(payload) {
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `${encoded}.${sig}`;
}

function verifySignedToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(encoded));
    if (!payload || payload.role !== 'owner' || typeof payload.exp !== 'number') return null;
    if (Date.now() > payload.exp) return null;
    if (payload.jti && revokedTokenIds.has(payload.jti)) return null;
    return payload;
  } catch {
    return null;
  }
}

function createSessionToken() {
  const now = Date.now();
  const expiresAt = now + TOKEN_TTL_MS;
  const payload = {
    role: 'owner',
    iat: now,
    exp: expiresAt,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const token = signTokenPayload(payload);
  return { token, expiresAt };
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function extractCookieToken(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies[SESSION_COOKIE_NAME] || '';
}

function setAuthCookie(res, token) {
  const maxAge = Math.floor(TOKEN_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

function clearAuthCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

function isSameOriginOrCustomHeader(req) {
  if (req.headers['x-requested-with'] === 'Tanza-MD') return true;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    return Boolean(originHost && forwardedHost && originHost === forwardedHost);
  } catch {
    return false;
  }
}

function verifySession(req) {
  const bearer = extractBearerToken(req);
  if (bearer && verifySignedToken(bearer)) {
    return true;
  }
  const cookieToken = extractCookieToken(req);
  if (cookieToken && verifySignedToken(cookieToken)) {
    return true;
  }
  return false;
}

function revokeSession(req) {
  for (const token of [extractBearerToken(req), extractCookieToken(req)]) {
    const payload = verifySignedToken(token);
    if (payload?.jti) {
      revokedTokenIds.add(payload.jti);
      if (revokedTokenIds.size > 500) {
        const first = revokedTokenIds.values().next().value;
        revokedTokenIds.delete(first);
      }
    }
  }
}

function requireOwnerAuth(req, res, next) {
  const bearer = extractBearerToken(req);
  if (bearer && verifySignedToken(bearer)) {
    return next();
  }

  const cookieToken = extractCookieToken(req);
  if (cookieToken && verifySignedToken(cookieToken)) {
    const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    if (isMutating && !isSameOriginOrCustomHeader(req)) {
      return res.status(403).json({
        ok: false,
        error: 'Request origin check failed.',
      });
    }
    return next();
  }

  return res.status(401).json({
    ok: false,
    error: 'Owner authentication required. Sign in with your owner passcode.',
  });
}

function isPrivateHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
  ) {
    return true;
  }
  if (host.includes(':')) {
    if (
      host.startsWith('fe80:') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('::ffff:127.') ||
      host.startsWith('::ffff:10.') ||
      host.startsWith('::ffff:192.168.') ||
      host.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 0 || a === 10) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function validateExternalUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'URL is required.' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Invalid URL format. Include https://' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Only http:// and https:// URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'URLs with embedded credentials are not allowed.' };
  }
  if (isPrivateHostname(parsed.hostname)) {
    return { valid: false, error: 'Private, loopback, or local network addresses cannot be pinged.' };
  }
  return { valid: true, url: parsed.toString(), hostname: parsed.hostname };
}

function sanitizeText(str, maxLen = 500) {
  if (typeof str !== 'string') return '';
  return str.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

module.exports = {
  getAuthState,
  claimInitialPasscode,
  setClaimedPasscodeHash,
  getClaimedPasscodeHash,
  verifyOwnerPasscode,
  createSessionToken,
  setAuthCookie,
  clearAuthCookie,
  verifySession,
  revokeSession,
  requireOwnerAuth,
  validateExternalUrl,
  sanitizeText,
};
