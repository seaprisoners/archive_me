# Archive Me

<p align="center">
  <img src="docs/first-page.gif" alt="My drawing of a girl with a beret reading a book, next to the words: I could never forget you" width="800">
</p>

An archive for your Discord server: a bot that saves your channels, and a website where you can read them again. If someone deletes everything, your messages aren't lost.

## What it does
- Saves old and new messages, with pictures, pins, reactions and stickers
- Looks like Discord, and you only see channels you can also see there
- Search and statistics
- Deleted messages stay visible for the server owner
- Download everything as a ZIP

## Privacy
- Messages are encrypted in the database
- Channels are archived manually
- With `/forget-me`, everyone can delete their data and won't be saved again
- Backups are deleted after 7 days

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

## Run it yourself
Archive Me is made for you to host on your own, with the Docker image provided here. That way, your messages stay with you. The steps are in [SELF_HOSTING.md](SELF_HOSTING.md).

## License
The code is under the MIT license. The drawings are mine, please don't use them for anything else.
