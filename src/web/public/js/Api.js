export class Api {
  static async request(method, path, body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (response.status === 401) {
      window.location.href = '/';
      throw new Error('Not logged in.');
    }
    if (response.status === 204) return null;

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error ?? `Request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  static get(path) {
    return Api.request('GET', path);
  }

  static post(path, body) {
    return Api.request('POST', path, body);
  }
}
