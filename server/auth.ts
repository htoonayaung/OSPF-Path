import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from './db.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getJwtSecret(): string {
  return process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16
    ? process.env.JWT_SECRET.trim()
    : EPHEMERAL_SECRET;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export interface JwtClaims {
  sub: number;
  username: string;
  role: UserRole;
  exp: number;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8');
}

export function signJwt(payload: Omit<JwtClaims, 'exp'>, ttlSeconds = 8 * 3600): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(
    JSON.stringify({
      ...payload,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    })
  );
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', getJwtSecret()).update(`${header}.${body}`).digest()
  );
  return `${header}.${body}.${signature}`;
}

export function verifyJwt(token: string): JwtClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', getJwtSecret()).update(`${header}.${body}`).digest()
  );
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const claims = JSON.parse(base64UrlDecode(body)) as JwtClaims;
    if (!claims.exp || claims.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

export interface AuthenticatedRequest extends Request {
  user?: JwtClaims;
}

const ROLE_WEIGHT: Record<UserRole, number> = {
  viewer: 1,
  operator: 2,
  admin: 3,
};

export function requireRole(minRole: UserRole) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ detail: 'Authentication required' });
      return;
    }
    const token = authHeader.slice(7).trim();
    const claims = verifyJwt(token);
    if (!claims) {
      res.status(401).json({ detail: 'Invalid or expired session token' });
      return;
    }
    if ((ROLE_WEIGHT[claims.role] ?? 0) < ROLE_WEIGHT[minRole]) {
      res.status(403).json({ detail: `Role '${minRole}' or higher is required for this action` });
      return;
    }
    req.user = claims;
    next();
  };
}

interface AttemptBucket {
  failures: number[];
}

const loginAttempts = new Map<string, AttemptBucket>();

function getRateLimitConfig(): { maxAttempts: number; windowMs: number } {
  const maxParsed = Number.parseInt(process.env.LOGIN_RATE_LIMIT_MAX || '5', 10);
  const winParsed = Number.parseInt(process.env.LOGIN_RATE_LIMIT_WINDOW_SECONDS || '300', 10);
  return {
    maxAttempts: Number.isFinite(maxParsed) && maxParsed > 0 ? maxParsed : 5,
    windowMs: (Number.isFinite(winParsed) && winParsed > 0 ? winParsed : 300) * 1000,
  };
}

export function checkLoginRateLimit(key: string): { allowed: boolean; retryAfterSeconds: number; remaining: number } {
  const { maxAttempts, windowMs } = getRateLimitConfig();
  const now = Date.now();
  const bucket = loginAttempts.get(key);
  if (!bucket) {
    return { allowed: true, retryAfterSeconds: 0, remaining: maxAttempts };
  }
  bucket.failures = bucket.failures.filter((ts) => now - ts < windowMs);
  if (bucket.failures.length === 0) {
    loginAttempts.delete(key);
    return { allowed: true, retryAfterSeconds: 0, remaining: maxAttempts };
  }
  if (bucket.failures.length >= maxAttempts) {
    const oldest = bucket.failures[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds, remaining: 0 };
  }
  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(0, maxAttempts - bucket.failures.length),
  };
}

export function recordFailedLogin(key: string): void {
  const { windowMs } = getRateLimitConfig();
  const now = Date.now();
  const bucket = loginAttempts.get(key) ?? { failures: [] };
  bucket.failures = bucket.failures.filter((ts) => now - ts < windowMs);
  bucket.failures.push(now);
  loginAttempts.set(key, bucket);
}

export function clearLoginAttempts(key: string): void {
  loginAttempts.delete(key);
}

