import { GROUP_WINDOW_MS } from '../public/js/messageText.js';
import { emojiHtml, escapeHtml, formatText } from './BackupText.js';

const NO_SCRIPTS = "script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

function picture(file, className, name) {
  return `<img class="${className}" src="../${escapeHtml(file.path)}" alt="${escapeHtml(name)}" title="${escapeHtml(name)}" loading="lazy">`;
}

export class BackupPages {
  #time;
  #day;
  #dayAndTime;

  constructor(timeZone) {
    this.#time = new Intl.DateTimeFormat('en-US', { timeZone: timeZone, hour: 'numeric', minute: '2-digit' });
    this.#day = new Intl.DateTimeFormat('en-US', { timeZone: timeZone, year: 'numeric', month: 'long', day: 'numeric' });
    this.#dayAndTime = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit',
    });
  }

  #start(title, folder) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${NO_SCRIPTS}">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="${folder}style.css">
</head>
<body>
`;
  }

  #header(guild, icon, folder, lines) {
    let image = `<span class="header__icon">${escapeHtml(guild.name.slice(0, 1))}</span>`;
    if (icon !== null) {
      image = `<img class="header__icon" src="${folder}${escapeHtml(icon.path)}" alt="">`;
    }
    return `<header class="header">${image}<div><div class="header__name">${escapeHtml(guild.name)}</div>${lines}</div></header>\n`;
  }

  #footer(count) {
    let word = 'messages';
    if (count === 1) {
      word = 'message';
    }
    return `<footer class="footer">Exported ${count.toLocaleString('en-US')} ${word}</footer>\n</body>\n</html>\n`;
  }

  channelStart(guild, icon, title, note) {
    let lines = `<div class="header__channel">${escapeHtml(title)}</div>`;
    if (note !== null) {
      lines = lines + `<div class="faint">${escapeHtml(note)}</div>`;
    }
    lines = lines + '<a class="header__back" href="../index.html">All channels</a>';
    return this.#start(`${guild.name} | ${title}`, '../') + this.#header(guild, icon, '../', lines) + '<main class="chat">\n';
  }

  channelEnd(count) {
    return `</main>\n${this.#footer(count)}`;
  }

  deletedOn(ms) {
    return `Deleted on Discord on ${this.#dayAndTime.format(ms)}`;
  }

  message(message, previous, mentions, saved) {
    let html = '';
    const day = this.#day.format(message.createdAt);
    const newDay = previous === null || this.#day.format(previous.createdAt) !== day;
    if (newDay) {
      html = `<div class="day"><span>${day}</span></div>\n`;
    }
    let first = true;
    if (!newDay) {
      const closeInTime = message.createdAt - previous.createdAt < GROUP_WINDOW_MS;
      first = previous.author.id !== message.author.id || !closeInTime;
    }

    const messageId = `Message ID ${escapeHtml(message.id)}`;
    let className = 'message';
    let left = `<span class="message__short-time" title="${messageId}">${this.#time.format(message.createdAt)}</span>`;
    let header = '';
    if (first) {
      className = 'message message--first';
      left = '<span class="message__avatar"></span>';
      if (saved.avatar !== null) {
        left = `<img class="message__avatar" src="../${escapeHtml(saved.avatar.path)}" alt="" loading="lazy">`;
      }
      header = `<div><span class="message__author" title="User ID ${escapeHtml(message.author.id)}">${escapeHtml(message.author.name)}</span>`
        + ` <span class="message__time" title="${messageId}">${this.#dayAndTime.format(message.createdAt)}</span></div>`;
    }
    if (message.deletion !== null) {
      className = `${className} is-deleted`;
    }
    return html + `<div class="${className}" id="${escapeHtml(message.id)}">${left}<div class="message__body">${header}`
      + this.#text(message, mentions, saved) + this.#cards(message.cards, mentions, saved) + this.#media(saved) + this.#reactions(message.reactions, saved.emojis)
      + this.#notes(message) + '</div></div>\n';
  }

  #text(message, mentions, saved) {
    if (!message.content) {
      return '';
    }
    for (const file of saved.files) {
      if (file.saved !== null && file.sourceUrl && file.sourceUrl === message.content.trim()) {
        return '';
      }
    }
    let edited = '';
    if (message.editedAt !== null) {
      edited = ' <span class="message__edited">(edited)</span>';
    }
    return `<div class="message__text">${formatText(message.content, mentions, saved.emojis)}${edited}</div>`;
  }

  #cards(cards, mentions, saved) {
    const format = (text) => formatText(text, mentions, saved.emojis);
    let html = '';
    for (const card of cards) {
      let color = '';
      if (card.color !== null) {
        color = ` style="border-left-color: #${card.color.toString(16).padStart(6, '0')}"`;
      }
      html = html + `<div class="card"${color}>`;
      if (card.author !== null) {
        html = html + `<div class="card__name">${escapeHtml(card.author)}</div>`;
      }
      if (card.title !== null) {
        html = html + `<div class="card__name">${format(card.title)}</div>`;
      }
      if (card.text !== null) {
        html = html + `<div class="message__text">${format(card.text)}</div>`;
      }
      for (const field of card.fields) {
        html = html + `<div class="card__name">${format(field.name)}</div><div class="message__text">${format(field.value)}</div>`;
      }
      if (card.footer !== null) {
        html = html + `<div class="faint">${escapeHtml(card.footer)}</div>`;
      }
      html = html + '</div>';
    }
    return html;
  }

  #media(saved) {
    let html = '';
    for (const file of saved.files) {
      html = html + this.#file(file);
    }
    for (const sticker of saved.stickers) {
      if (sticker.saved === null) {
        html = html + `<div class="faint">Sticker: ${escapeHtml(sticker.name)}</div>`;
      } else {
        html = html + picture(sticker.saved, 'sticker', sticker.name);
      }
    }
    return html;
  }

  #file(file) {
    const name = escapeHtml(file.name);
    if (file.saved === null) {
      if (file.sourceUrl) {
        return '';
      }
      return `<div class="file"><a href="${escapeHtml(file.url)}" target="_blank" rel="noopener noreferrer">${name}</a>`
        + '<div class="faint">Not saved in this export</div></div>';
    }
    const path = `../${escapeHtml(file.saved.path)}`;
    if (file.saved.type.startsWith('image/') && file.saved.type !== 'image/svg+xml') {
      return `<a class="picture-link" href="${path}">${picture(file.saved, 'picture', file.name)}</a>`;
    }
    if (file.saved.type.startsWith('video/')) {
      let options = 'controls preload="metadata"';
      if (file.isGif) {
        options = 'autoplay loop muted playsinline';
      }
      return `<video class="picture" src="${path}" ${options}></video>`;
    }
    if (file.saved.type.startsWith('audio/')) {
      return `<div class="file">${name}<audio src="${path}" controls preload="none"></audio></div>`;
    }
    return `<div class="file"><a href="${path}">${name}</a></div>`;
  }

  #reactions(reactions, emojiFiles) {
    if (reactions.length === 0) {
      return '';
    }
    let html = '<div class="reactions">';
    for (const reaction of reactions) {
      let emoji = escapeHtml(reaction.key);
      if (reaction.isCustom) {
        emoji = emojiHtml(reaction.key, reaction.name, emojiFiles);
      }
      html = html + `<span class="reaction">${emoji} <span class="reaction__count">${escapeHtml(reaction.count)}</span></span>`;
    }
    return html + '</div>';
  }

  #notes(message) {
    let html = '';
    if (message.deletion !== null) {
      let note = this.deletedOn(message.deletion.deletedAt);
      if (message.deletion.reason) {
        note = `${note} | ${message.deletion.reason}`;
      }
      html = `<div class="note note--deleted">${escapeHtml(note)}</div>`;
    }
    if (message.pinnedAt) {
      let note = `Pinned on ${this.#dayAndTime.format(message.pinnedAt)}`;
      if (message.unpinnedAt) {
        note = `${note} | No longer pinned`;
      }
      html = html + `<div class="note">${note}</div>`;
    }
    return html;
  }

  index({ guild, icon, channels, createdAt }) {
    let list = '';
    let total = 0;
    for (const channel of channels) {
      total = total + channel.messageCount;
      let note = channel.messageCount.toLocaleString('en-US');
      if (channel.isDeleted) {
        note = `${note} | deleted on Discord`;
      }
      list = list + `<li><a href="channels/${escapeHtml(channel.file)}">${escapeHtml(channel.title)}</a> <span class="faint">${note}</span></li>\n`;
    }
    const lines = `<div class="faint">Snapshot from ${this.#dayAndTime.format(createdAt)}</div>`;
    return this.#start(guild.name, '') + this.#header(guild, icon, '', lines)
      + `<main>\n<ul class="channels">\n${list}</ul>\n</main>\n` + this.#footer(total);
  }
}
