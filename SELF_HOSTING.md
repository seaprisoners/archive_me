# Run Archive Me yourself

You need [Docker](https://docs.docker.com/get-started/get-docker/) and a Discord account.

## 1. Make a bot
1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Click **Bot**. Turn on **Server Members Intent** and **Message Content Intent**. Turn off **Public Bot**.
3. Click **Reset Token** and copy the token.
4. Click **OAuth2**. Copy the **Client ID**. Click **Reset Secret** and copy the **Client Secret**.
5. Under **Redirects**, add `http://localhost:3000/auth/callback` and save.

Never show anyone the token or the client secret.

## 2. Fill in your settings
Download `compose.yaml` and `.env.example` from this page into a new folder. Rename `.env.example` to `.env`.

Open a terminal in that folder and make a key:
```bash
docker run --rm ghcr.io/seaprisoners/archive_me node scripts/generate-key.js
```
Open `.env` and fill in the first four lines:
```
ENCRYPTION_KEY=your key
DISCORD_TOKEN=your token
DISCORD_CLIENT_ID=your client ID
DISCORD_CLIENT_SECRET=your client secret
```
**Save the key somewhere safe.** Without it, nobody can read your archive anymore.

## 3. Start it
```bash
docker compose up -d
```
Open http://localhost:3000.

## 4. Add the bot to your server
Put your client ID into this link and open it:
```
https://discord.com/oauth2/authorize?client_id=YOUR_CLIENT_ID&scope=bot+applications.commands&permissions=66560
```
Then type `/archive add` in your server and pick a channel. Nothing is saved before that.

Tell your members that messages get saved. With `/forget-me` they can delete their own data.

## Open it for others
At first, only you can open the website, on your own computer. To share it, you need an https address, for example with Tailscale Funnel or Cloudflare Tunnel. Point it to `http://127.0.0.1:3000`.

1. Write your address into `.env`, for example `PUBLIC_URL=https://archive.example.com`.
2. In the Developer Portal, add the same address with `/auth/callback` at the end under **Redirects**.
3. Run `docker compose up -d` again.

## Update
```bash
docker compose pull
docker compose up -d
```

## Backups
There's a new backup every day, and each one is deleted after 7 days. This copies them into your folder:
```bash
docker compose cp archive-me:/data/backups ./backups
```
To go back to one, use its file name here:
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
Your archive stays. Don't add `-v`, because that deletes everything.
