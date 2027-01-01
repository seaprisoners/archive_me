import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { parseCookies, safeEqual, requireSameOrigin } from '../security.js';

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
    // discord sends this back after the login. if it's different, the login wasn't started here
    const state = randomBytes(16).toString('base64url');
    res.cookie(this.#sessions.cookieName('state'), state, this.#sessions.cookieOptions(STATE_LIFETIME_MS));
    res.redirect(this.#oauth.authorizeUrl(state));
  }

  async #callback(req, res) {
    const code = req.query.code;
    const state = req.query.state;
    const stateCookie = this.#sessions.cookieName('state');
    const expectedState = parseCookies(req.headers.cookie).get(stateCookie);
    res.clearCookie(stateCookie, this.#sessions.cookieOptions());

    let stateIsValid = false;
    if (typeof state === 'string' && typeof expectedState === 'string' && expectedState !== '') {
      stateIsValid = safeEqual(state, expectedState);
    }
    if (typeof code !== 'string' || !stateIsValid) {
      res.redirect('/?error=login');
      return;
    }

    try {
      const user = await this.#oauth.fetchUser(code);
      this.#sessions.start(req, res, user);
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
