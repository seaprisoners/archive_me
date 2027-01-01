import { el, avatarImage } from './dom.js';
import { Api } from './Api.js';
import { Charts } from './Charts.js';
import { isAnimation, playSticker, stickerPicture } from './stickers.js';
import { customEmojiPicture } from './emoji.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function hourLabels() {
  const labels = [];
  for (let hour = 0; hour < 24; hour++) {
    labels.push(`${String(hour).padStart(2, '0')}:00`);
  }
  return labels;
}

function card(title, body, options) {
  let className = 'analytics-card';
  let note = '';
  if (options !== undefined) {
    if (options.size) {
      className = `analytics-card analytics-card--${options.size}`;
    }
    if (options.note) {
      note = options.note;
    }
  }

  const section = el('section', { className: className }, [el('h3', { className: 'analytics-card__title', text: title })]);
  if (note !== '') {
    section.append(el('p', { className: 'analytics-card__note', text: note }));
  }
  section.append(body);
  return section;
}

function emojiIcon(emoji) {
  if (!emoji.isCustom) {
    return el('span', { className: 'bar-list__icon bar-list__icon--text', text: emoji.key });
  }
  return customEmojiPicture(emoji, 'bar-list__icon');
}

function emojiRow(emoji) {
  let label = '';
  if (emoji.isCustom) {
    label = `:${emoji.name}:`;
  }
  return { label: label, value: emoji.count, icon: emojiIcon(emoji) };
}

function stickerIcon(sticker, animations) {
  if (isAnimation(sticker) && window.lottie) {
    const box = el('div', { className: 'bar-list__icon', attrs: { 'aria-hidden': 'true' } });
    animations.push(playSticker(sticker, box, () => {}));
    return box;
  }
  const src = stickerPicture(sticker, 48);
  if (src === null) {
    return null;
  }
  return el('img', { className: 'bar-list__icon', attrs: { src: src, alt: '', loading: 'lazy' } });
}

function joinedAndLeft(change) {
  return `+${change.joined} / -${change.left}`;
}

function overviewCard(data) {
  let averageYear = '-';
  if (data.accountYears.average !== null) {
    averageYear = data.accountYears.average;
  }
  const tiles = Charts.tiles([
    { value: data.totalMessages.toLocaleString(), label: 'Messages' },
    { value: averageYear, label: 'Average account created' },
    { value: joinedAndLeft(data.members.week), label: 'Joined / left this week' },
    { value: joinedAndLeft(data.members.month), label: 'Joined / left this month' },
    { value: joinedAndLeft(data.members.year), label: 'Joined / left this year' },
  ]);
  return card('Overview', tiles, { size: 'wide' });
}

function peopleCard(authors) {
  const rows = [];
  for (const author of authors) {
    const picture = avatarImage(author.avatarUrl, 'bar-list__icon bar-list__icon--round');
    rows.push({ label: author.name, value: author.count, icon: picture });
  }
  return card('Message leaderboard', Charts.barList(rows));
}

function typesCard(types) {
  return card('Message types', Charts.parts([
    { label: 'Text', value: types.text, color: 'var(--chart-1)' },
    { label: 'Media', value: types.media, color: 'var(--chart-2)' },
    { label: 'Emoji / sticker', value: types.emoji, color: 'var(--chart-3)' },
  ]));
}

function weekdaysCard(sundayFirst, size) {
  const mondayFirst = [];
  for (let day = 1; day < 7; day++) {
    mondayFirst.push(sundayFirst[day]);
  }
  mondayFirst.push(sundayFirst[0]);
  return card('Busiest days', Charts.columns(mondayFirst, WEEKDAYS, 1), { size: size });
}

function monthsCard(months) {
  const points = [];
  for (const point of months) {
    points.push({ label: point.month, value: point.count });
  }
  return card('Messages over time', Charts.line(points), { size: 'wide' });
}

function channelsCard(channels) {
  const rows = [];
  for (const channel of channels) {
    rows.push({ label: `#${channel.name}`, value: channel.count, icon: null });
  }
  return card('Most active channels', Charts.barList(rows), { size: 'third' });
}

function emojiCard(title, emojis) {
  const rows = [];
  for (const emoji of emojis) {
    rows.push(emojiRow(emoji));
  }
  return card(title, Charts.barList(rows));
}

function stickersCard(stickers, animations) {
  const rows = [];
  for (const sticker of stickers) {
    rows.push({ label: sticker.name, value: sticker.count, icon: stickerIcon(sticker, animations) });
  }
  return card('Sticker leaderboard', Charts.barList(rows));
}

function accountYearsCard(years, size) {
  const counts = [];
  const labels = [];
  for (const row of years) {
    counts.push(row.count);
    labels.push(String(row.year));
  }
  const note = 'When the Discord accounts of people who posted here were made.';
  return card('Account created (year)', Charts.columns(counts, labels, 1), { size: size, note: note });
}

export class AnalyticsView {
  #root;
  #select;
  #content;
  #guild = null;
  #loadNumber = 0;
  #animations = [];

  constructor({ root, select, content }) {
    this.#root = root;
    this.#select = select;
    this.#content = content;
    select.addEventListener('change', () => {
      this.#load(select.value);
    });
  }

  open(guild, channels) {
    this.#guild = guild;
    this.#select.replaceChildren(el('option', { text: 'Entire server', attrs: { value: 'all' } }));
    for (const channel of channels) {
      this.#select.append(el('option', { text: `#${channel.name}`, attrs: { value: channel.id } }));
    }
    this.#root.hidden = false;
    this.#load('all');
  }

  close() {
    this.#loadNumber = this.#loadNumber + 1;
    this.#root.hidden = true;
    this.#stopAnimations();
    this.#content.replaceChildren();
  }

  #stopAnimations() {
    for (const animation of this.#animations) {
      animation.destroy();
    }
    this.#animations = [];
  }

  async #load(channelId) {
    this.#stopAnimations();
    const guild = this.#guild;
    this.#loadNumber = this.#loadNumber + 1;
    const loadNumber = this.#loadNumber;
    this.#content.replaceChildren(el('p', { className: 'messages__notice', text: 'Loading...' }));
    try {
      const query = `channel=${encodeURIComponent(channelId)}&tz=${new Date().getTimezoneOffset()}`;
      const data = await Api.get(`/api/guilds/${encodeURIComponent(guild.id)}/analytics?${query}`);
      // you already clicked on something else while this was loading
      if (loadNumber !== this.#loadNumber) {
        return;
      }
      this.#content.replaceChildren();
      for (const section of this.#cards(data, channelId === 'all')) {
        this.#content.append(section);
      }
    } catch (error) {
      if (loadNumber === this.#loadNumber) {
        this.#content.replaceChildren(el('p', { className: 'messages__notice', text: error.message }));
      }
    }
  }

  #cards(data, wholeServer) {
    let size = 'half';
    if (wholeServer) {
      size = 'third';
    }

    const cards = [
      overviewCard(data),
      peopleCard(data.topAuthors),
      emojiCard('Top reactions', data.topReactions),
      typesCard(data.messageTypes),
      card('Most active hours', Charts.columns(data.byHour, hourLabels(), 6), { note: 'In your time zone.' }),
      weekdaysCard(data.byWeekday, size),
    ];
    if (wholeServer) {
      cards.push(channelsCard(data.topChannels));
    }
    cards.push(accountYearsCard(data.accountYears.byYear, size));
    cards.push(monthsCard(data.byMonth));
    cards.push(emojiCard('Emoji leaderboard', data.topEmojis));
    cards.push(stickersCard(data.topStickers, this.#animations));
    return cards;
  }
}
