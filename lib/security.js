const crypto = require('crypto');

const activeTokens = new Map();
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

let claimedPasscodeHash = null;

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
  return { ok: true };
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

function createSessionToken() {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  activeTokens.set(token, { expiresAt });
  return { token, expiresAt };
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

function verifySession(req) {
  const token = extractBearerToken(req);
  if (!token) return false;
  const entry = activeTokens.get(token);
  if (!entry) return false;
  if (Date.now() > entry.expiresAt) {
    activeTokens.delete(token);
    return false;
  }
  return true;
}

function revokeSession(req) {
  const token = extractBearerToken(req);
  if (token) activeTokens.delete(token);
}

function requireOwnerAuth(req, res, next) {
  if (!verifySession(req)) {
    return res.status(401).json({
      ok: false,
      error: 'Owner authentication required. Sign in with your owner passcode.',
    });
  }
  return next();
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
  // IPv6 private / link-local ranges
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
  // IPv4 private / loopback / metadata ranges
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
  verifyOwnerPasscode,
  createSessionToken,
  verifySession,
  revokeSession,
  requireOwnerAuth,
  validateExternalUrl,
  sanitizeText,
};
