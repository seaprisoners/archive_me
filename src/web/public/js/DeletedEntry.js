import { el } from './dom.js';

export function quietButton(text, className, onClick) {
  const button = el('button', { className: `button ${className}`, text: text, attrs: { type: 'button' } });
  button.addEventListener('click', onClick);
  return button;
}

export function deletedEntry(message, facts, buttons) {
  const list = el('div', { className: 'deleted-entry__facts' });
  for (const fact of facts) {
    list.append(el('span', { className: 'deleted-entry__label', text: fact.label }));
    list.append(el('span', { className: 'deleted-entry__value' }, [fact.value]));
  }

  const entry = el('div', { className: 'deleted-entry' }, [message, list]);
  if (buttons.length > 0) {
    entry.append(el('div', { className: 'deleted-entry__buttons' }, buttons));
  }
  return entry;
}
