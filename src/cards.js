const CONTAINER = 17;
const TEXT_DISPLAY = 10;
const BIGGEST_COLOR = 0xffffff;

function textOrNull(value) {
  if (typeof value === 'string' && value.trim() !== '') {
    return value;
  }
  return null;
}

function colorOrNull(value) {
  if (Number.isInteger(value) && value >= 0 && value <= BIGGEST_COLOR) {
    return value;
  }
  return null;
}

function newCard() {
  return { color: null, author: null, title: null, url: null, text: null, fields: [], footer: null };
}

function cardFromEmbed(data) {
  const card = newCard();
  card.color = colorOrNull(data.color);
  card.title = textOrNull(data.title);
  card.url = textOrNull(data.url);
  card.text = textOrNull(data.description);
  if (data.author) {
    card.author = textOrNull(data.author.name);
  }
  if (data.footer) {
    card.footer = textOrNull(data.footer.text);
  }
  if (Array.isArray(data.fields)) {
    for (const field of data.fields) {
      card.fields.push({ name: String(field.name), value: String(field.value) });
    }
  }
  return card;
}

function textsInside(component) {
  const texts = [];
  if (component.type === TEXT_DISPLAY && textOrNull(component.content) !== null) {
    texts.push(component.content);
  }
  if (Array.isArray(component.components)) {
    for (const child of component.components) {
      for (const text of textsInside(child)) {
        texts.push(text);
      }
    }
  }
  return texts;
}

function cardFromComponent(component) {
  const card = newCard();
  if (component.type === CONTAINER) {
    card.color = colorOrNull(component.accent_color);
  }
  card.text = textOrNull(textsInside(component).join('\n'));
  return card;
}

export function cardTexts(cards) {
  const texts = [];
  for (const card of cards) {
    for (const text of [card.author, card.title, card.text, card.footer]) {
      if (text !== null) {
        texts.push(text);
      }
    }
    for (const field of card.fields) {
      texts.push(field.name, field.value);
    }
  }
  return texts;
}

export function cardsOf(message) {
  const cards = [];
  for (const embed of message.embeds) {
    if (embed.data && embed.data.type === 'rich') {
      cards.push(cardFromEmbed(embed.data));
    }
  }
  if (Array.isArray(message.components)) {
    for (const component of message.components) {
      cards.push(cardFromComponent(component.toJSON()));
    }
  }

  const withText = [];
  for (const card of cards) {
    if (cardTexts([card]).length > 0) {
      withText.push(card);
    }
  }
  return withText;
}
