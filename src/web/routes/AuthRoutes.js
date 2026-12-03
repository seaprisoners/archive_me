import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { parseCookies, safeEqual, requireSameOrigin } from '../security.js';

const STATE_COOKIE = 'oauth_state';
const STATE_LIFETIME_MS = 10 * 60 * 1000;

export class AuthRoutes {
  #oauth;
  #sessions;
  #publicUrl;

  constructor({ oauth, sessions, publicUrl }) {
    this.#oauth = oauth;
    this.#sessions = sessions;
    this.#publicUrl = publicUrl;
  }

  get router() {
    const router = Router();
    router.get('/login', (req, res) => this.#login(req, res));
    router.get('/callback', (req, res) => this.#callback(req, res));
    router.post('/logout', requireSameOrigin(this.#publicUrl), (req, res) => this.#logout(req, res));
    return router;
  }

  #login(req, res) {
    const state = randomBytes(16).toString('base64url');
    res.cookie(STATE_COOKIE, state, { ...this.#sessions.cookieOptions(STATE_LIFETIME_MS), path: '/auth' });
    res.redirect(this.#oauth.authorizeUrl(state));
  }

  async #callback(req, res) {
    const { code, state } = req.query;
    const expectedState = parseCookies(req.headers.cookie)[STATE_COOKIE];
    res.clearCookie(STATE_COOKIE, { ...this.#sessions.cookieOptions(), path: '/auth' });

    const stateIsValid = typeof state === 'string' && expectedState && safeEqual(state, expectedState);
    if (typeof code !== 'string' || !stateIsValid) {
      return res.redirect('/?error=login');
    }

    try {
      const user = await this.#oauth.fetchUser(code);
      this.#sessions.end(req, res);
      this.#sessions.start(res, user);
      res.redirect('/app');
    } catch (error) {
      console.error('[web] login failed:', error.message);
      res.redirect('/?error=login');
    }
  }

  #logout(req, res) {
    this.#sessions.end(req, res);
    res.redirect(303, '/');
  }
}
