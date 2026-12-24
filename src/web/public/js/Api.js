export class Api {
  static async request(method, path, body) {
    const options = {
      method: method,
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }

    const response = await fetch(path, options);

    if (response.status === 401) {
      window.location.href = '/';
      throw new Error('Not logged in.');
    }
    if (response.status === 204) {
      return null;
    }

    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }

    if (!response.ok) {
      let message = `Request failed (${response.status}).`;
      if (typeof data.error === 'string') {
        message = data.error;
      }
      const error = new Error(message);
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
