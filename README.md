# Archive Me

<p align="center">
  <img src="docs/first-page.gif" alt="My drawing of a girl with a beret reading a book, next to the words: I could never forget you" width="800">
</p>

A self-hosted archive for Discord servers.

## What it does
- Archives all messages, including attachment links, embeds, pins, reactions and stickers
- Interface mimics Discord's
- Discord OAuth2 login to verify channel permissions
- Search and analytics
- Full backup export

## Designed for you to self host
Archive Me is made for you to host on your own, with the Docker image provided here. That way, your messages stay with you. The steps are in [SELF_HOSTING.md](SELF_HOSTING.md).

## Privacy
- Messages encrypted with AES-256-GCM
- Only selected channels are archived
- Opt out with `/forget-me`
- Backups deleted after 7 days

## Commands
| Command | What it does |
|---|---|
| `/archive add` | Start saving a channel |
| `/archive remove` | Stop saving a channel |
| `/archive list` | Show which channels are saved |
| `/archive settings` | Choose if text, attachments and stickers are saved |
| `/forget-me` | Delete everything saved about you |
| `/help` | List all commands |

## How it works
![How messages get from Discord into the database, and from there to the website](architecture.svg)

Made with Node.js, discord.js, Express and SQLite. The website is plain HTML, CSS and JavaScript, without a framework.

## License
The code is under the MIT license. The drawings are mine, please don't use them for anything else.
