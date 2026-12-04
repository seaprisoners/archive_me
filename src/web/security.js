import { timingSafeEqual } from 'node:crypto';

const SNOWFLAKE = /^\d{17,20}$/;
const DISCORD_MEDIA = 'https://cdn.discordapp.com https://*.discordapp.net';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  `img-src 'self' data: ${DISCORD_MEDIA}`,
  `media-src ${DISCORD_MEDIA}`,
  "connect-src 'self' https://cdn.discordapp.com",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const isSnowflake = (value) => typeof value === 'string' && SNOWFLAKE.test(value);

export function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

export function parseCookies(header = '') {
  const cookies = new Map();
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    try {
      cookies.set(name, decodeURIComponent(part.slice(index + 1).trim()));
    } catch {
      continue;
    }
  }
  return cookies;
}

export function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  next();
}

export function noStore(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

export function requireSameOrigin(publicUrl) {
  const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (req.get('origin') !== publicUrl) {
      return res.status(403).json({ error: 'Request blocked: it did not come from this website.' });
    }
    next();
  };
}

export class RateLimiter {
  #limit;
  #windowMs;
  #hits = new Map();

  constructor({ limit, windowMs }) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  middleware() {
    return (req, res, next) => {
      const now = Date.now();
      if (this.#hits.size > 10_000) this.#forgetExpired(now);

      const entry = this.#hits.get(req.ip);
      if (!entry || entry.resetAt <= now) {
        this.#hits.set(req.ip, { count: 1, resetAt: now + this.#windowMs });
        return next();
      }

      entry.count += 1;
      if (entry.count > this.#limit) {
        res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
        return res.status(429).json({ error: 'Too many requests. Please slow down.' });
      }
      next();
    };
  }

  #forgetExpired(now) {
    for (const [key, entry] of this.#hits) {
      if (entry.resetAt <= now) this.#hits.delete(key);
    }
  }
}
