import { el } from './dom.js';
import { Api } from './Api.js';
import { Charts } from './Charts.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const HOURS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);
const LOTTIE_STICKER = 3;

function card(title, body, { wide = false, note = '' } = {}) {
  return el('section', { className: wide ? 'analytics-card analytics-card--wide' : 'analytics-card' }, [
    el('h3', { className: 'analytics-card__title', text: title }),
    ...(note ? [el('p', { className: 'analytics-card__note', text: note })] : []),
    body,
  ]);
}

function avatar(url) {
  return el('img', { className: 'bar-list__icon bar-list__icon--round', attrs: { src: url, alt: '', loading: 'lazy' } });
}

function emojiIcon(emoji) {
  if (!emoji.isCustom) return el('span', { className: 'bar-list__icon bar-list__icon--text', text: emoji.key });
  const extension = emoji.animated ? 'gif' : 'webp';
  return el('img', { className: 'bar-list__icon', attrs: { src: `https://cdn.discordapp.com/emojis/${emoji.key}.${extension}?size=48`, alt: '', loading: 'lazy' } });
}

function busiestDay(day) {
  if (!day) return Charts.empty();
  const date = new Date(`${day.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  return Charts.tiles([{ value: `${day.count.toLocaleString()} messages`, label: date }]);
}

function emojiRow(emoji) {
  const label = emoji.isCustom ? `:${emoji.name}:` : '';
  return { label, value: emoji.count, icon: emojiIcon(emoji) };
}

function stickerIcon(sticker) {
  if (sticker.format === LOTTIE_STICKER || !/^\d+$/.test(sticker.id)) return null;
  const extension = sticker.format === 4 ? 'gif' : 'png';
  return el('img', { className: 'bar-list__icon', attrs: { src: `https://media.discordapp.net/stickers/${sticker.id}.${extension}?size=48`, alt: '', loading: 'lazy' } });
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
    select.addEventListener('change', () => this.#load(select.value));
  }

  open(guild, channels) {
    this.#guild = guild;
    const options = [el('option', { text: 'Entire server', attrs: { value: 'all' } })];
    for (const channel of channels) options.push(el('option', { text: `#${channel.name}`, attrs: { value: channel.id } }));
    this.#select.replaceChildren(...options);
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
      if (guild !== this.#guild) return;
      this.#content.replaceChildren(...this.#cards(data, channelId === 'all'));
    } catch (error) {
      this.#content.replaceChildren(el('p', { className: 'messages__notice', text: error.message }));
    }
  }

  #cards(data, wholeServer) {
    const sundayLast = [...data.byWeekday.slice(1), data.byWeekday[0]];
    const cards = [
      card('Overview', Charts.tiles([
        { value: data.totalMessages.toLocaleString(), label: 'Messages' },
        { value: data.accountYears.average ?? '-', label: 'Average account created' },
        { value: `+${data.members.week.joined} / -${data.members.week.left}`, label: 'Joined / left this week' },
        { value: `+${data.members.month.joined} / -${data.members.month.left}`, label: 'Joined / left this month' },
        { value: `+${data.members.year.joined} / -${data.members.year.left}`, label: 'Joined / left this year' },
      ]), { wide: true, note: 'Joins and leaves always count the whole server.' }),
      card('Message leaderboard', Charts.barList(data.topAuthors.map((author) => ({ label: author.name, value: author.count, icon: avatar(author.avatarUrl) })))),
      card('Message types', Charts.parts([
        { label: 'Text', value: data.messageTypes.text, color: 'var(--chart-1)' },
        { label: 'Media', value: data.messageTypes.media, color: 'var(--chart-2)' },
        { label: 'Emoji / sticker', value: data.messageTypes.emoji, color: 'var(--chart-3)' },
      ])),
      card('Most active hours', Charts.columns(data.byHour, HOURS, { everyNthLabel: 6 }), { note: 'In your time zone.' }),
      card('Busiest days', Charts.columns(sundayLast, WEEKDAYS)),
      card('Messages over time', Charts.line(data.byMonth.map((point) => ({ label: point.month, value: point.count }))), { wide: true }),
    ];

    if (wholeServer) {
      cards.push(card('Most active channels', Charts.barList(data.topChannels.map((channel) => ({ label: `#${channel.name}`, value: channel.count })))));
    }

    cards.push(
      card('Emoji leaderboard', Charts.barList(data.topEmojis.map(emojiRow))),
      card('Sticker leaderboard', Charts.barList(data.topStickers.map((sticker) => ({ label: sticker.name, value: sticker.count, icon: stickerIcon(sticker) })))),
      card('Top reactions', Charts.barList(data.topReactions.map(emojiRow))),
      card('Account created (year)', Charts.columns(data.accountYears.byYear.map((row) => row.count), data.accountYears.byYear.map((row) => String(row.year))), { note: 'When the Discord accounts of people who posted here were made.' }),
      card('Busiest day ever', busiestDay(data.busiestDay)),
    );
    return cards;
  }
}
