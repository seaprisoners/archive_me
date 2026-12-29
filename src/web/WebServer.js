import express from 'express';
import { join } from 'node:path';
import { securityHeaders, noStore, requireSameOrigin, RateLimiter } from './security.js';

const PUBLIC_DIR = join(import.meta.dirname, 'public');
const LOTTIE_PLAYER = join(import.meta.dirname, '..', '..', 'node_modules', 'lottie-web', 'build', 'player', 'lottie_light.min.js');
const ONE_MINUTE_MS = 60 * 1000;

function page(name) {
  return join(PUBLIC_DIR, name);
}

export class WebServer {
  #app;
  #server = null;
  #host;
  #port;

  constructor({ host, port, trustedProxy, publicUrl, sessions, authRoutes, apiRoutes, landingPage }) {
    this.#host = host;
    this.#port = port;

    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', 'loopback');
    if (trustedProxy !== undefined) {
      app.set('trust proxy', trustedProxy);
    }
    app.use(securityHeaders(publicUrl));

    const authLimiter = new RateLimiter({ limit: 20, windowMs: ONE_MINUTE_MS });
    const apiLimiter = new RateLimiter({ limit: 300, windowMs: ONE_MINUTE_MS });

    app.use('/auth', authLimiter.middleware(), noStore, authRoutes.router);
    app.use('/api', apiLimiter.middleware(), noStore, requireSameOrigin(publicUrl), apiRoutes.router);

    app.get('/', (req, res) => {
      if (sessions.read(req)) {
        res.redirect('/app');
      } else {
        res.sendFile(page(landingPage));
      }
    });
    app.get('/app', (req, res) => {
      if (sessions.read(req)) {
        res.sendFile(page('app.html'));
      } else {
        res.redirect('/');
      }
    });
    app.get('/privacy', (req, res) => {
      res.sendFile(page('privacy.html'));
    });
    app.get('/vendor/lottie.js', (req, res) => {
      res.type('js');
      res.sendFile(LOTTIE_PLAYER);
    });
    app.use('/css', express.static(join(PUBLIC_DIR, 'css'), { index: false }));
    app.use('/js', express.static(join(PUBLIC_DIR, 'js'), { index: false }));
    app.use('/cats', express.static(join(PUBLIC_DIR, 'cats'), { index: false }));
    app.use('/drawings', express.static(join(PUBLIC_DIR, 'drawings'), { index: false }));
    app.use('/fonts', express.static(join(PUBLIC_DIR, 'fonts'), { index: false }));

    app.use((req, res) => {
      res.status(404).type('text').send('Not found.');
    });
    app.use((error, req, res, next) => {
      if (res.headersSent) {
        next(error);
        return;
      }
      if (error.status >= 400 && error.status < 500) {
        res.status(error.status).json({ error: 'That request could not be read.' });
        return;
      }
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
    if (this.#server === null) {
      return;
    }
    const server = this.#server;
    this.#server = null;
    const closed = new Promise((resolve) => {
      server.close(resolve);
    });
    server.closeAllConnections();
    await closed;
  }
}
