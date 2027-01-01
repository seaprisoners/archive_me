import { timingSafeEqual } from 'node:crypto';

const SNOWFLAKE = /^\d{17,20}$/;
const DISCORD_MEDIA = 'https://cdn.discordapp.com https://*.discordapp.net';
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const MAX_TRACKED_VISITORS = 10000;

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

export function isSnowflake(value) {
  return typeof value === 'string' && SNOWFLAKE.test(value);
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

// with ipv6 every device at home has its own address, but the first half is the same for all of them.
// we only look at that half, so nobody gets around the limit by switching addresses
export function homeConnection(address) {
  if (typeof address !== 'string' || !address.includes(':') || address.includes('.')) {
    return address;
  }

  const halves = address.split('::');
  const groups = halves[0].split(':');
  if (halves.length === 2) {
    const ending = halves[1].split(':');
    while (groups.length + ending.length < 8) {
      groups.push('0');
    }
    for (const group of ending) {
      groups.push(group);
    }
  }
  return groups.slice(0, 4).join(':');
}

export function parseCookies(header) {
  const cookies = new Map();
  if (typeof header !== 'string') {
    return cookies;
  }

  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) {
      continue;
    }
    const name = part.slice(0, index).trim();
    if (cookies.has(name)) {
      continue;
    }
    try {
      cookies.set(name, decodeURIComponent(part.slice(index + 1).trim()));
    } catch {
      continue;
    }
  }
  return cookies;
}

export function securityHeaders(publicUrl) {
  const headers = {
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };
  if (publicUrl.startsWith('https://')) {
    headers['Strict-Transport-Security'] = 'max-age=31536000';
  }

  return (req, res, next) => {
    res.set(headers);
    next();
  };
}

export function noStore(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

export function requireSameOrigin(publicUrl) {
  return (req, res, next) => {
    if (SAFE_METHODS.includes(req.method)) {
      next();
      return;
    }
    if (req.get('origin') !== publicUrl) {
      res.status(403).json({ error: 'Request blocked: it did not come from this website.' });
      return;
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

  isAllowed(key) {
    const now = Date.now();
    if (this.#hits.size > MAX_TRACKED_VISITORS) {
      this.#forgetExpired(now);
    }

    const entry = this.#hits.get(key);
    if (entry === undefined || entry.resetAt <= now) {
      this.#hits.set(key, { count: 1, resetAt: now + this.#windowMs });
      return true;
    }

    entry.count = entry.count + 1;
    return entry.count <= this.#limit;
  }

  secondsUntilReset(key) {
    const entry = this.#hits.get(key);
    if (entry === undefined) {
      return 0;
    }
    return Math.ceil((entry.resetAt - Date.now()) / 1000);
  }

  middleware() {
    return (req, res, next) => {
      const visitor = homeConnection(req.ip);
      if (this.isAllowed(visitor)) {
        next();
        return;
      }
      res.set('Retry-After', String(this.secondsUntilReset(visitor)));
      res.status(429).json({ error: 'Too many requests. Please slow down.' });
    };
  }

  #forgetExpired(now) {
    for (const [key, entry] of this.#hits) {
      if (entry.resetAt <= now) {
        this.#hits.delete(key);
      }
    }
  }
}
