import { el } from './dom.js';

const formatNumber = (value) => value.toLocaleString();

function svg(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs ?? {})) node.setAttribute(name, value);
  return node;
}

export class Charts {
  static empty() {
    return el('p', { className: 'chart__empty', text: 'No data yet.' });
  }

  static barList(rows) {
    if (rows.length === 0) return Charts.empty();
    const max = Math.max(...rows.map((row) => row.value));

    return el('ol', { className: 'bar-list' }, rows.map((row, index) => {
      const fill = el('div', { className: 'bar-list__fill' });
      fill.style.width = `${(row.value / max) * 100}%`;
      const name = row.label || row.icon?.textContent || '';
      return el('li', { className: 'bar-list__row', attrs: { title: `${name}: ${formatNumber(row.value)}` } }, [
        el('span', { className: 'bar-list__rank', text: String(index + 1) }),
        row.icon ?? el('span', { className: 'bar-list__no-icon' }),
        el('div', { className: 'bar-list__main' }, [
          el('span', { className: 'bar-list__label', text: row.label }),
          el('div', { className: 'bar-list__track' }, [fill]),
        ]),
        el('span', { className: 'bar-list__value', text: formatNumber(row.value) }),
      ]);
    }));
  }

  static columns(values, labels, { everyNthLabel = 1 } = {}) {
    const max = Math.max(...values);
    if (max === 0) return Charts.empty();

    return el('div', { className: 'columns' }, values.map((value, index) => {
      const bar = el('div', { className: 'columns__bar' });
      bar.style.height = `${(value / max) * 100}%`;
      const label = index % everyNthLabel === 0 ? labels[index] : '';
      return el('div', { className: 'columns__item', attrs: { title: `${labels[index]}: ${formatNumber(value)}` } }, [
        el('div', { className: 'columns__track' }, [bar]),
        el('span', { className: 'columns__label', text: label }),
      ]);
    }));
  }

  static line(points) {
    if (points.length === 0) return Charts.empty();
    const width = 600;
    const height = 160;
    const max = Math.max(...points.map((point) => point.value), 1);
    const step = width / Math.max(points.length - 1, 1);

    const chart = svg('svg', { class: 'line', viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none' });
    const coordinates = points.map((point, index) => `${index * step},${height - (point.value / max) * height}`);
    chart.append(svg('polyline', { class: 'line__path', points: coordinates.join(' ') }));

    points.forEach((point, index) => {
      const area = svg('rect', { class: 'line__hover', x: index * step - step / 2, y: 0, width: step, height });
      const tip = svg('title');
      tip.textContent = `${point.label}: ${formatNumber(point.value)}`;
      area.append(tip);
      chart.append(area);
    });

    return el('div', {}, [
      chart,
      el('div', { className: 'line__axis' }, [el('span', { text: points[0].label }), el('span', { text: points.at(-1).label })]),
    ]);
  }

  static parts(parts) {
    const total = parts.reduce((sum, part) => sum + part.value, 0);
    if (total === 0) return Charts.empty();

    const bar = el('div', { className: 'parts__bar' });
    const legend = el('ul', { className: 'parts__legend' });
    for (const part of parts) {
      const percent = Math.round((part.value / total) * 100);
      const text = `${part.label}: ${percent}% (${formatNumber(part.value)})`;

      const piece = el('div', { className: 'parts__piece', attrs: { title: text } });
      piece.style.width = `${(part.value / total) * 100}%`;
      piece.style.background = part.color;
      bar.append(piece);

      const swatch = el('span', { className: 'parts__swatch' });
      swatch.style.background = part.color;
      legend.append(el('li', {}, [swatch, el('span', { text })]));
    }

    return el('div', { className: 'parts' }, [bar, legend]);
  }

  static tiles(tiles) {
    return el('div', { className: 'tiles' }, tiles.map((tile) =>
      el('div', { className: 'tile' }, [
        el('span', { className: 'tile__value', text: tile.value }),
        el('span', { className: 'tile__label', text: tile.label }),
      ]),
    ));
  }
}
