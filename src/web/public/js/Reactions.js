import { el } from './dom.js';
import { customEmojiPicture } from './emoji.js';

function reactionPill(reaction) {
  let emoji = null;
  let name = reaction.key;
  if (reaction.isCustom) {
    emoji = customEmojiPicture(reaction, 'reaction__picture');
    name = `:${reaction.name}:`;
  }
  if (emoji === null) {
    emoji = el('span', { className: 'reaction__emoji', text: name });
  }
  return el('span', { className: 'reaction', attrs: { title: `${name} ${reaction.count}` } }, [
    emoji,
    el('span', { className: 'reaction__count', text: reaction.count.toLocaleString() }),
  ]);
}

export function reactionRow(reactions) {
  const row = el('div', { className: 'reactions' });
  for (const reaction of reactions) {
    row.append(reactionPill(reaction));
  }
  return row;
}
