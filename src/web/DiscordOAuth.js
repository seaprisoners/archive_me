import { isSnowflake } from './security.js';

const API = 'https://discord.com/api/v10';
const FORM_HEADERS = { 'Content-Type': 'application/x-www-form-urlencoded' };

export class DiscordOAuth {
  #clientId;
  #clientSecret;
  #redirectUri;

  constructor({ clientId, clientSecret, redirectUri }) {
    this.#clientId = clientId;
    this.#clientSecret = clientSecret;
    this.#redirectUri = redirectUri;
  }

  authorizeUrl(state) {
    const params = new URLSearchParams({
      client_id: this.#clientId,
      response_type: 'code',
      redirect_uri: this.#redirectUri,
      scope: 'identify',
      state,
    });
    return `https://discord.com/oauth2/authorize?${params}`;
  }

  async fetchUser(code) {
    const tokenResponse = await fetch(`${API}/oauth2/token`, {
      method: 'POST',
      headers: FORM_HEADERS,
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.#redirectUri,
        client_id: this.#clientId,
        client_secret: this.#clientSecret,
      }),
    });
    if (!tokenResponse.ok) throw new Error(`Discord token exchange failed (${tokenResponse.status})`);
    const { access_token: accessToken } = await tokenResponse.json();

    try {
      const userResponse = await fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!userResponse.ok) throw new Error(`Discord user lookup failed (${userResponse.status})`);
      const user = await userResponse.json();
      if (!isSnowflake(user.id)) throw new Error('Discord returned an invalid user ID');
      return { id: user.id, username: user.username, displayName: user.global_name ?? null, avatarHash: user.avatar ?? null };
    } finally {
      await this.#revoke(accessToken);
    }
  }

  async #revoke(accessToken) {
    await fetch(`${API}/oauth2/token/revoke`, {
      method: 'POST',
      headers: FORM_HEADERS,
      body: new URLSearchParams({
        token: accessToken,
        token_type_hint: 'access_token',
        client_id: this.#clientId,
        client_secret: this.#clientSecret,
      }),
    }).catch(() => {});
  }
}
