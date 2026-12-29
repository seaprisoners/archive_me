# Run Archive Me yourself

You need [Docker](https://docs.docker.com/get-started/get-docker/) and a Discord account. The image works on normal PCs and servers (amd64) and on a Raspberry Pi with a 64-bit system (arm64).

## Just look at the demo
No Discord bot needed, everything in it is made up.
```bash
docker run --rm -p 127.0.0.1:3001:3001 ghcr.io/seaprisoners/archive_me node src/demo.js
```
Open http://localhost:3001. Press Ctrl+C to stop it.

## 1. Make a bot on Discord
1. Open the [Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Under **Bot**, turn on **Server Members Intent** and **Message Content Intent**.
3. Still under **Bot**, turn **Public Bot** off, so only you can invite it.
4. Click **Reset Token** and copy the token.
5. Under **OAuth2**, copy the **Client ID**, then click **Reset Secret** and copy the **Client Secret**.
6. Under **OAuth2 > Redirects**, add `http://localhost:3000/auth/callback` and save.

The token and the client secret are passwords. Never share them.

## 2. Get two files
Make a new folder and put `compose.yaml` and `.env.example` from this repo in it. Rename `.env.example` to `.env`.

## 3. Fill in `.env`
Make your encryption key:
```bash
docker run --rm ghcr.io/seaprisoners/archive_me node scripts/generate-key.js
```
Then fill in these four lines and leave the rest as it is:
```
ENCRYPTION_KEY=the key you just made
DISCORD_TOKEN=your bot token
DISCORD_CLIENT_ID=your client ID
DISCORD_CLIENT_SECRET=your client secret
```
**Save the encryption key in a password manager.** If you lose it, nobody can ever read your archive again, and your backups won't help.

## 4. Start it
```bash
docker compose up -d
docker compose logs
```
You should see `Logged in as ...`. Now open http://localhost:3000.

## 5. Invite the bot
Put your Client ID into this link and open it:
```
https://discord.com/oauth2/authorize?client_id=YOUR_CLIENT_ID&scope=bot+applications.commands&permissions=66688
```
It asks for View Channels, Read Message History and View Audit Log (to see who deleted a message). It cannot send, delete or kick.

Nothing is saved until you choose a channel. In your server, type `/archive add` and pick one. `/help` shows everything else.

Please tell your members that messages are saved, and that `/forget-me` deletes everything about them.

## Let others open the website
By default only your own computer can open it. Don't open port 3000 to the internet. Put something with https in front of it, for example Tailscale Funnel, Caddy or Cloudflare Tunnel, and send it to `http://127.0.0.1:3000`. Then:
1. Set `PUBLIC_URL` in `.env` to your address, for example `https://archive.example.com`.
2. Add `https://archive.example.com/auth/callback` under Redirects in the Developer Portal.
3. Run `docker compose up -d` again.

## Backups
A copy is saved every day and the newest 7 are kept. They are on the same disk as the archive, so copy them somewhere else now and then:
```bash
docker compose cp archive-me:/data/backups ./backups
```

To go back to a backup, put the right file name in the third line:
```bash
docker compose stop
docker compose run --rm archive-me sh -c "rm -f /data/archive.db-wal /data/archive.db-shm"
docker compose run --rm archive-me cp /data/backups/archive-2026-01-31.db /data/archive.db
docker compose up -d
```

## Update
Copy your backups first, then:
```bash
docker compose pull
docker compose up -d
```

## Stop or remove
`docker compose down` stops it and keeps your archive. `docker compose down -v` also **deletes the whole archive and its backups**.

Never run two copies with the same bot token at the same time.
