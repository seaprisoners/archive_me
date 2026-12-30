# Self hosting

You need [Docker](https://docs.docker.com/get-started/get-docker/) and a Discord account. I run mine on a mini PC with Debian.

## Discord bot
In the [Developer Portal](https://discord.com/developers/applications), create a new application.

Under Bot, turn on Server Members Intent and Message Content Intent, and turn off Public Bot. Reset the token and copy it.

Under OAuth2, copy the client ID and the client secret, and add http://localhost:3000/auth/callback as a redirect.

Don't share the token or the secret with anyone.

## Setup
Put compose.yaml and .env.example into a folder and rename .env.example to .env. Generate a key:
```bash
docker run --rm ghcr.io/seaprisoners/archive_me node scripts/generate-key.js
```
Fill in the first four lines of .env:
```
ENCRYPTION_KEY=
DISCORD_TOKEN=
DISCORD_CLIENT_ID=
DISCORD_CLIENT_SECRET=
```
Save the key somewhere else too. If you lose it, the archive can't be read anymore.

Start it:
```bash
docker compose up -d
```
The website is on http://localhost:3000.

## Invite the bot
Replace YOUR_CLIENT_ID and open the link:
```
https://discord.com/oauth2/authorize?client_id=YOUR_CLIENT_ID&scope=bot+applications.commands&permissions=66560
```
Use /archive add to pick a channel. Please tell your members that you're archiving, they can opt out with /forget-me.

## Make it public
You need an https address that points to http://127.0.0.1:3000. I use Tailscale Funnel, Cloudflare Tunnel should work too.

Set PUBLIC_URL in .env to your address, without a slash at the end. Add the same address with /auth/callback as a redirect in the Developer Portal, then run `docker compose up -d` again.

If you get "Invalid OAuth2 redirect_uri", the two addresses don't match.

## Update
```bash
docker compose pull
docker compose up -d
```

## Backups
Made once a day, deleted after 7 days. To copy them out:
```bash
docker compose cp archive-me:/data/backups ./backups
```
To restore one, change the date:
```bash
docker compose stop
docker compose run --rm archive-me sh -c "rm -f /data/archive.db-wal /data/archive.db-shm"
docker compose run --rm archive-me cp /data/backups/archive-2026-01-31.db /data/archive.db
docker compose up -d
```

## Stop
```bash
docker compose down
```
