import { el, isPictureUrl } from './dom.js';

const SHOW_RESULT_MS = 1500;
const PICTURE_TYPE = /\.(png|gif|jpg)(\?|$)/;

function showResult(node, text) {
  node.dataset.result = text;
  setTimeout(() => {
    delete node.dataset.result;
  }, SHOW_RESULT_MS);
}

function textIsSelected() {
  return window.getSelection().toString() !== '';
}

function copyTheOldWay(node) {
  const selection = window.getSelection();
  selection.selectAllChildren(node);
  const worked = document.execCommand('copy');
  if (worked) {
    selection.removeAllRanges();
  }
  return worked;
}

async function copy(node, id) {
  let worked = true;
  try {
    await navigator.clipboard.writeText(id);
  } catch {
    worked = copyTheOldWay(node);
  }

  if (worked) {
    showResult(node, 'Copied!');
  } else {
    showResult(node, 'Press Ctrl+C');
  }
}

export function copyableId(id) {
  const node = el('span', { className: 'id-line__copy', text: id, attrs: { role: 'button', tabindex: '0', title: 'Click to copy' } });
  node.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!textIsSelected()) {
      copy(node, id);
    }
  });
  node.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      copy(node, id);
    }
  });
  return node;
}

async function downloadPicture(author) {
  const response = await fetch(author.pictureUrl);
  if (!response.ok) {
    throw new Error('Discord does not have this picture anymore.');
  }
  const picture = await response.blob();

  let extension = 'png';
  const type = author.pictureUrl.match(PICTURE_TYPE);
  if (type !== null) {
    extension = type[1];
  }

  const address = URL.createObjectURL(picture);
  const link = el('a', { attrs: { href: address, download: `profile-picture-${author.id}.${extension}` } });
  link.click();
  URL.revokeObjectURL(address);
}

function pictureButton(author) {
  const button = el('button', { className: 'id-line__download', text: 'Download profile picture', attrs: { type: 'button' } });
  button.addEventListener('click', async (event) => {
    event.stopPropagation();
    button.disabled = true;
    try {
      await downloadPicture(author);
      showResult(button, 'Saved!');
    } catch {
      showResult(button, 'Picture not found');
    }
    button.disabled = false;
  });
  return button;
}

export function fullIdLine(message) {
  const line = el('div', { className: 'id-line' }, [
    'User ID ',
    copyableId(message.author.id),
    ' | Message ID ',
    copyableId(message.id),
  ]);
  if (isPictureUrl(message.author.pictureUrl)) {
    line.append(' | ', pictureButton(message.author));
  }
  return line;
}

export function shortIdLine(message) {
  return el('div', { className: 'id-line id-line--floating' }, ['Message ID ', copyableId(message.id)]);
}
