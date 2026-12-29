const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_AVATAR = 'https://cdn.discordapp.com/embed/avatars/0.png';
const CAT_PICTURE = /^\/cats\/cat-[a-z]+\.jpg$/;

const ICONS = {
  trash: [
    ['polyline', { points: '3 6 21 6' }],
    ['path', { d: 'M8 6V4h8v2' }],
    ['path', { d: 'M6 6l1 14h10l1-14' }],
  ],
  chevron: [['polyline', { points: '6 9 12 15 18 9' }]],
};

export function el(tag, options, children) {
  const node = document.createElement(tag);
  if (options === undefined) {
    return node;
  }

  if (options.className) {
    node.className = options.className;
  }
  if (options.text !== undefined) {
    node.textContent = options.text;
  }
  if (options.attrs) {
    for (const name of Object.keys(options.attrs)) {
      node.setAttribute(name, options.attrs[name]);
    }
  }
  if (children) {
    for (const child of children) {
      node.append(child);
    }
  }
  return node;
}

export function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const name of Object.keys(attrs)) {
      node.setAttribute(name, attrs[name]);
    }
  }
  return node;
}

export function icon(name) {
  const svg = svgEl('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  for (const shape of ICONS[name]) {
    svg.append(svgEl(shape[0], shape[1]));
  }
  return svg;
}

export function isHttpsUrl(url) {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function isPictureUrl(url) {
  return isHttpsUrl(url) || CAT_PICTURE.test(url);
}

export function showAvatar(image, url) {
  image.addEventListener('error', () => {
    if (image.src !== DEFAULT_AVATAR) {
      image.src = DEFAULT_AVATAR;
    }
  });
  if (isPictureUrl(url)) {
    image.src = url;
  } else {
    image.src = DEFAULT_AVATAR;
  }
}

export function avatarImage(url, className) {
  const image = el('img', { className: className, attrs: { alt: '', loading: 'lazy' } });
  showAvatar(image, url);
  return image;
}
