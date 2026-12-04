import { el } from './dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

const formatNumber = (value) => value.toLocaleString();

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
    const height = 180;
    const pad = 8;
    const max = Math.max(...points.map((point) => point.value), 1);
    const x = (index) => (points.length === 1 ? width / 2 : pad + (index / (points.length - 1)) * (width - pad * 2));
    const y = (value) => height - pad - (value / max) * (height - pad * 2);

    const chart = svg('svg', { class: 'line-chart', viewBox: `0 0 ${width} ${height}`, role: 'img' });
    chart.append(svg('line', { class: 'line-chart__baseline', x1: 0, x2: width, y1: height - pad, y2: height - pad }));
    chart.append(svg('polyline', { class: 'line-chart__line', points: points.map((point, index) => `${x(index)},${y(point.value)}`).join(' ') }));

    points.forEach((point, index) => {
      const dot = svg('circle', { class: 'line-chart__dot', cx: x(index), cy: y(point.value), r: 4 });
      const tip = svg('title');
      tip.textContent = `${point.label}: ${formatNumber(point.value)}`;
      dot.append(tip);
      chart.append(dot);
    });

    return el('div', { className: 'line-chart__wrap' }, [
      chart,
      el('div', { className: 'line-chart__axis' }, [
        el('span', { text: points[0].label }),
        el('span', { text: points.at(-1).label }),
      ]),
    ]);
  }

  static pie(slices) {
    const total = slices.reduce((sum, slice) => sum + slice.value, 0);
    if (total === 0) return Charts.empty();

    let start = 0;
    const stops = slices.map((slice) => {
      const end = start + (slice.value / total) * 360;
      const stop = `${slice.color} ${start}deg ${end}deg`;
      start = end;
      return stop;
    });
    const circle = el('div', { className: 'pie__circle', attrs: { role: 'img', 'aria-label': 'Pie chart' } });
    circle.style.background = `conic-gradient(${stops.join(', ')})`;

    const legend = el('ul', { className: 'pie__legend' }, slices.map((slice) => {
      const swatch = el('span', { className: 'pie__swatch' });
      swatch.style.background = slice.color;
      const percent = Math.round((slice.value / total) * 100);
      return el('li', {}, [swatch, el('span', { text: `${slice.label}: ${percent}% (${formatNumber(slice.value)})` })]);
    }));

    return el('div', { className: 'pie' }, [circle, legend]);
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
