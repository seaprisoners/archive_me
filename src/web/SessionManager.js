import { randomBytes, createHash } from 'node:crypto';
import { parseCookies } from './security.js';

const COOKIE_NAME = 'archive_session';
const SESSION_LENGTH_MS = 7 * 24 * 60 * 60 * 1000;

const hashToken = (token) => createHash('sha256').update(token).digest('hex');

export class SessionManager {
  #database;
  #secureCookies;

  constructor(database, { secureCookies }) {
    this.#database = database;
    this.#secureCookies = secureCookies;
  }

  start(req, res, user) {
    this.#forgetOldSession(req);
    const token = randomBytes(32).toString('base64url');
    this.#database.createSession(hashToken(token), user, Date.now() + SESSION_LENGTH_MS);
    res.cookie(COOKIE_NAME, token, this.cookieOptions(SESSION_LENGTH_MS));
  }

  read(req) {
    const token = parseCookies(req.headers.cookie).get(COOKIE_NAME);
    return token ? this.#database.getSession(hashToken(token)) : null;
  }

  end(req, res) {
    this.#forgetOldSession(req);
    res.clearCookie(COOKIE_NAME, this.cookieOptions());
  }

  requireLogin = (req, res, next) => {
    const session = this.read(req);
    if (!session) return res.status(401).json({ error: 'Please log in.' });
    req.user = session;
    next();
  };

  cookieOptions(maxAge) {
    const options = { httpOnly: true, sameSite: 'lax', secure: this.#secureCookies, path: '/' };
    if (maxAge) options.maxAge = maxAge;
    return options;
  }

  #forgetOldSession(req) {
    const token = parseCookies(req.headers.cookie).get(COOKIE_NAME);
    if (token) this.#database.deleteSession(hashToken(token));
  }
}
