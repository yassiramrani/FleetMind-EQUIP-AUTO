import crypto from 'node:crypto';

const DEFAULT_SECRET = crypto.randomBytes(32).toString('hex');
const SESSION_SECRET = process.env.FLEETMIND_SESSION_SECRET || DEFAULT_SECRET;
export const SESSION_COOKIE = 'fm_session';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 8; // 8 hours (one workshop shift)

/**
 * Hash a password with Node built-in scrypt + per-user random 16-byte salt.
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

/**
 * Constant-time scrypt password verification.
 */
export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const expected = Buffer.from(hex, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/**
 * Create an HMAC-SHA256 signed stateless session token.
 */
export function signSession(payload) {
  const exp = Date.now() + SESSION_TTL_MS;
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

/**
 * Verify an HMAC-SHA256 signed session token using timingSafeEqual.
 */
export function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!data || typeof data.exp !== 'number' || Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * Parse Cookie header safely.
 */
export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

/**
 * Neutralize spreadsheet formula injection (CWE-1236) in exported/ingested CSV cells.
 */
export function safeCsvCell(value) {
  const str = String(value ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/**
 * Deterministic HMAC-based pseudonymization for vehicle IDs (Morocco Law 09-08 / CNDP aligned).
 */
const PSEUDO_KEY = process.env.FLEETMIND_PSEUDO_KEY || 'fleetmind-cndp-salt-2027';
export function pseudonymizeVehicleId(rawId) {
  const digest = crypto.createHmac('sha256', PSEUDO_KEY).update(String(rawId).trim()).digest('hex');
  return `VEH-${digest.slice(0, 6).toUpperCase()}`;
}

/**
 * Compute SHA-256 hash link for the tamper-evident append-only audit log.
 */
export function computeAuditHash(prevHash, entry) {
  const canonical = JSON.stringify({
    prevHash,
    time: entry.time,
    actor: entry.actor,
    role: entry.role,
    action: entry.action,
    target: entry.target,
    payload: entry.payload
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Set strict HTTP security headers on every response.
 */
export function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
}

/**
 * Simple sliding-window in-memory rate limiter keyed by IP + bucket.
 */
const buckets = new Map();
export function checkRateLimit(key, maxRequests = 120, windowMs = 60_000) {
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || now > entry.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

/**
 * RBAC permission map.
 */
const ROLE_PERMISSIONS = {
  workshop_lead: new Set(['read', 'optimize', 'override_safety', 'log_decision', 'export_plan']),
  ops_manager: new Set(['read', 'optimize', 'log_decision', 'export_plan', 'export_audit', 'retrain']),
  admin: new Set(['read', 'optimize', 'override_safety', 'log_decision', 'export_plan', 'export_audit', 'retrain', 'upload_csv', 'verify_audit'])
};

export function hasPermission(role, permission) {
  const perms = ROLE_PERMISSIONS[role];
  return Boolean(perms && perms.has(permission));
}
