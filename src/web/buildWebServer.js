import { WebServer } from './WebServer.js';
import { SessionManager } from './SessionManager.js';
import { MessagePresenter } from './MessagePresenter.js';
import { SearchEngine } from './SearchEngine.js';
import { LiveFeed } from './LiveFeed.js';
import { AuthRoutes } from './routes/AuthRoutes.js';
import { ApiRoutes } from './routes/ApiRoutes.js';
import { ModerationRoutes } from './routes/ModerationRoutes.js';
import { BackupRoutes } from './routes/BackupRoutes.js';
import { ServerBackup } from './backup/ServerBackup.js';
import { AnalyticsReport } from './AnalyticsReport.js';
import { StickerAnimations } from './StickerAnimations.js';

export function buildWebServer({
  config, database, live, access, attachments, oauth, landingPage, sessionLengthMs, appName,
}) {
  const secureCookies = config.publicUrl.startsWith('https://');
  const sessions = new SessionManager(database, { secureCookies, lengthMs: sessionLengthMs, appName });
  const presenter = new MessagePresenter(database);
  const liveFeed = new LiveFeed({ live, database, access, presenter, attachments, sessions });

  const authRoutes = new AuthRoutes({ oauth, sessions, publicUrl: config.publicUrl });
  const moderation = new ModerationRoutes({ database, access, presenter, attachments, live });
  const backup = new BackupRoutes({ database, access, backup: new ServerBackup({ database, presenter, attachments }) });
  const apiRoutes = new ApiRoutes({
    database,
    sessions,
    access,
    presenter,
    attachments,
    search: new SearchEngine(database),
    liveFeed,
    moderation,
    analytics: new AnalyticsReport(database),
    backup,
    stickers: new StickerAnimations(),
  });

  return new WebServer({
    host: config.webHost,
    port: config.webPort,
    trustedProxy: config.trustedProxy,
    publicUrl: config.publicUrl,
    sessions,
    authRoutes,
    apiRoutes,
    landingPage,
  });
}
