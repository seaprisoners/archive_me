import express from 'express';
import { join } from 'node:path';
import { securityHeaders, noStore, requireSameOrigin, RateLimiter } from './security.js';

const PUBLIC_DIR = join(import.meta.dirname, 'public');
const LOTTIE_PLAYER = join(import.meta.dirname, '..', '..', 'node_modules', 'lottie-web', 'build', 'player', 'lottie_light.min.js');
const page = (name) => join(PUBLIC_DIR, name);

export class WebServer {
  #app;
  #server = null;
  #host;
  #port;

  constructor({ host, port, publicUrl, sessions, authRoutes, apiRoutes }) {
    this.#host = host;
    this.#port = port;

    const app = express();
    app.disable('x-powered-by');
    app.use(securityHeaders);

    const authLimiter = new RateLimiter({ limit: 20, windowMs: 60_000 });
    const apiLimiter = new RateLimiter({ limit: 300, windowMs: 60_000 });

    app.use('/auth', authLimiter.middleware(), noStore, authRoutes.router);
    app.use('/api', apiLimiter.middleware(), noStore, requireSameOrigin(publicUrl), apiRoutes.router);

    app.get('/', (req, res) => (sessions.read(req) ? res.redirect('/app') : res.sendFile(page('index.html'))));
    app.get('/app', (req, res) => (sessions.read(req) ? res.sendFile(page('app.html')) : res.redirect('/')));
    app.get('/privacy', (req, res) => res.sendFile(page('privacy.html')));
    app.get('/vendor/lottie.js', (req, res) => res.type('js').sendFile(LOTTIE_PLAYER));
    app.use(express.static(PUBLIC_DIR, { index: false, extensions: [] }));

    app.use((req, res) => res.status(404).type('text').send('Not found.'));
    app.use((error, req, res, _next) => {
      console.error('[web] request failed:', error.message);
      res.status(500).json({ error: 'Something went wrong.' });
    });

    this.#app = app;
  }

  start() {
    return new Promise((resolve, reject) => {
      const server = this.#app.listen(this.#port, this.#host);
      server.once('listening', () => {
        this.#server = server;
        resolve(server.address());
      });
      server.once('error', reject);
    });
  }

  async stop() {
    if (!this.#server) return;
    const closed = new Promise((resolve) => this.#server.close(resolve));
    this.#server.closeAllConnections();
    await closed;
    this.#server = null;
  }
}
