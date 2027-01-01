import { randomBytes, createHash } from 'node:crypto';
import { parseCookies } from './security.js';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export class SessionManager {
  #database;
  #secureCookies;

  constructor(database, { secureCookies }) {
    this.#database = database;
    this.#secureCookies = secureCookies;
  }

  cookieName(purpose) {
    const name = `archive_${purpose}`;
    if (this.#secureCookies) {
      return `__Host-${name}`;
    }
    return name;
  }

  start(req, res, user) {
    this.#forgetOldSession(req);
    const token = randomBytes(32).toString('base64url');
    this.#database.createSession(hashToken(token), user, Date.now() + SEVEN_DAYS_MS);
    res.cookie(this.cookieName('session'), token, this.cookieOptions(SEVEN_DAYS_MS));
  }

  read(req) {
    const token = this.#readToken(req);
    if (token === undefined || token === '') {
      return null;
    }
    return this.#database.getSession(hashToken(token));
  }

  end(req, res) {
    this.#forgetOldSession(req);
    res.clearCookie(this.cookieName('session'), this.cookieOptions());
  }

  requireLogin(req, res, next) {
    const session = this.read(req);
    if (session === null) {
      res.status(401).json({ error: 'Please log in.' });
      return;
    }
    req.user = session;
    next();
  }

  cookieOptions(maxAge) {
    const options = { httpOnly: true, sameSite: 'lax', secure: this.#secureCookies, path: '/' };
    if (maxAge !== undefined) {
      options.maxAge = maxAge;
    }
    return options;
  }

  #readToken(req) {
    return parseCookies(req.headers.cookie).get(this.cookieName('session'));
  }

  #forgetOldSession(req) {
    const token = this.#readToken(req);
    if (token !== undefined) {
      this.#database.deleteSession(hashToken(token));
    }
  }
}
