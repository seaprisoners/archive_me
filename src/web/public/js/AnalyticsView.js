import { el, avatarImage } from './dom.js';
import { Api } from './Api.js';
import { Charts } from './Charts.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LOTTIE_STICKER = 3;
const GIF_STICKER = 4;
const ONLY_DIGITS = /^\d+$/;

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
    if (options.wide) {
      className = 'analytics-card analytics-card--wide';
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
  if (!ONLY_DIGITS.test(emoji.key)) {
    return null;
  }
  let extension = 'webp';
  if (emoji.animated) {
    extension = 'gif';
  }
  const src = `https://cdn.discordapp.com/emojis/${emoji.key}.${extension}?size=48`;
  return el('img', { className: 'bar-list__icon', attrs: { src: src, alt: '', loading: 'lazy' } });
}

function emojiRow(emoji) {
  let label = '';
  if (emoji.isCustom) {
    label = `:${emoji.name}:`;
  }
  return { label: label, value: emoji.count, icon: emojiIcon(emoji) };
}

function stickerIcon(sticker) {
  if (sticker.format === LOTTIE_STICKER || !ONLY_DIGITS.test(sticker.id)) {
    return null;
  }
  let extension = 'png';
  if (sticker.format === GIF_STICKER) {
    extension = 'gif';
  }
  const src = `https://media.discordapp.net/stickers/${sticker.id}.${extension}?size=48`;
  return el('img', { className: 'bar-list__icon', attrs: { src: src, alt: '', loading: 'lazy' } });
}

function busiestDay(day) {
  if (day === null) {
    return Charts.empty();
  }
  const date = new Date(`${day.date}T12:00:00`);
  const label = date.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  return Charts.tiles([{ value: `${day.count.toLocaleString()} messages`, label: label }]);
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
  return card('Overview', tiles, { wide: true, note: 'Joins and leaves always count the whole server.' });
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

function weekdaysCard(sundayFirst) {
  const mondayFirst = [];
  for (let day = 1; day < 7; day++) {
    mondayFirst.push(sundayFirst[day]);
  }
  mondayFirst.push(sundayFirst[0]);
  return card('Busiest days', Charts.columns(mondayFirst, WEEKDAYS, 1));
}

function monthsCard(months) {
  const points = [];
  for (const point of months) {
    points.push({ label: point.month, value: point.count });
  }
  return card('Messages over time', Charts.line(points), { wide: true });
}

function channelsCard(channels) {
  const rows = [];
  for (const channel of channels) {
    rows.push({ label: `#${channel.name}`, value: channel.count, icon: null });
  }
  return card('Most active channels', Charts.barList(rows));
}

function emojiCard(title, emojis) {
  const rows = [];
  for (const emoji of emojis) {
    rows.push(emojiRow(emoji));
  }
  return card(title, Charts.barList(rows));
}

function stickersCard(stickers) {
  const rows = [];
  for (const sticker of stickers) {
    rows.push({ label: sticker.name, value: sticker.count, icon: stickerIcon(sticker) });
  }
  return card('Sticker leaderboard', Charts.barList(rows));
}

function accountYearsCard(years) {
  const counts = [];
  const labels = [];
  for (const row of years) {
    counts.push(row.count);
    labels.push(String(row.year));
  }
  const note = 'When the Discord accounts of people who posted here were made.';
  return card('Account created (year)', Charts.columns(counts, labels, 1), { note: note });
}

export class AnalyticsView {
  #root;
  #select;
  #content;
  #guild = null;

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
    this.#root.hidden = true;
    this.#content.replaceChildren();
  }

  async #load(channelId) {
    const guild = this.#guild;
    this.#content.replaceChildren(el('p', { className: 'messages__notice', text: 'Loading...' }));
    try {
      const query = `channel=${encodeURIComponent(channelId)}&tz=${new Date().getTimezoneOffset()}`;
      const data = await Api.get(`/api/guilds/${encodeURIComponent(guild.id)}/analytics?${query}`);
      if (guild !== this.#guild) {
        return;
      }
      this.#content.replaceChildren();
      for (const section of this.#cards(data, channelId === 'all')) {
        this.#content.append(section);
      }
    } catch (error) {
      this.#content.replaceChildren(el('p', { className: 'messages__notice', text: error.message }));
    }
  }

  #cards(data, wholeServer) {
    const cards = [
      overviewCard(data),
      peopleCard(data.topAuthors),
      typesCard(data.messageTypes),
      card('Most active hours', Charts.columns(data.byHour, hourLabels(), 6), { note: 'In your time zone.' }),
      weekdaysCard(data.byWeekday),
      monthsCard(data.byMonth),
    ];
    if (wholeServer) {
      cards.push(channelsCard(data.topChannels));
    }
    cards.push(emojiCard('Emoji leaderboard', data.topEmojis));
    cards.push(stickersCard(data.topStickers));
    cards.push(emojiCard('Top reactions', data.topReactions));
    cards.push(accountYearsCard(data.accountYears.byYear));
    cards.push(card('Busiest day ever', busiestDay(data.busiestDay)));
    return cards;
  }
}
