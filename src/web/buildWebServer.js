import { WebServer } from './WebServer.js';
import { SessionManager } from './SessionManager.js';
import { DiscordOAuth } from './DiscordOAuth.js';
import { AccessControl } from './AccessControl.js';
import { AttachmentLinks } from './AttachmentLinks.js';
import { MessagePresenter } from './MessagePresenter.js';
import { SearchEngine } from './SearchEngine.js';
import { LiveFeed } from './LiveFeed.js';
import { AuthRoutes } from './routes/AuthRoutes.js';
import { ApiRoutes } from './routes/ApiRoutes.js';
import { ModerationRoutes } from './routes/ModerationRoutes.js';
import { AnalyticsReport } from './AnalyticsReport.js';

export function buildWebServer({ config, database, client, live }) {
  const sessions = new SessionManager(database, { secureCookies: config.publicUrl.startsWith('https://') });
  const oauth = new DiscordOAuth({
    clientId: config.discordClientId,
    clientSecret: config.discordClientSecret,
    redirectUri: `${config.publicUrl}/auth/callback`,
  });

  const access = new AccessControl(client, database);
  const presenter = new MessagePresenter(database);
  const attachments = new AttachmentLinks(client, database);
  const liveFeed = new LiveFeed({ live, database, access, presenter, attachments, sessions });

  const authRoutes = new AuthRoutes({ oauth, sessions, publicUrl: config.publicUrl });
  const apiRoutes = new ApiRoutes({
    database,
    sessions,
    access,
    presenter,
    attachments,
    search: new SearchEngine(database),
    liveFeed,
    moderation: new ModerationRoutes({ database, access, presenter, attachments, live }),
    analytics: new AnalyticsReport(database),
  });

  return new WebServer({
    host: config.webHost,
    port: config.webPort,
    publicUrl: config.publicUrl,
    sessions,
    authRoutes,
    apiRoutes,
  });
}
