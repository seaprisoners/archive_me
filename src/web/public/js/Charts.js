import { el, svgEl } from './dom.js';

function formatNumber(value) {
  return value.toLocaleString();
}

function biggest(values) {
  let max = 0;
  for (const value of values) {
    if (value > max) {
      max = value;
    }
  }
  return max;
}

export class Charts {
  static empty() {
    return el('p', { className: 'chart__empty', text: 'No data yet.' });
  }

  static barList(rows) {
    if (rows.length === 0) {
      return Charts.empty();
    }

    const values = [];
    for (const row of rows) {
      values.push(row.value);
    }
    const max = biggest(values);

    let className = 'bar-list bar-list--no-icons';
    for (const row of rows) {
      if (row.icon) {
        className = 'bar-list';
      }
    }
    const list = el('ol', { className: className });
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const fill = el('div', { className: 'bar-list__fill' });
      fill.style.width = `${(row.value / max) * 100}%`;

      let name = row.label;
      if (!name && row.icon) {
        name = row.icon.textContent;
      }

      let icon = row.icon;
      if (!icon) {
        icon = el('span', { className: 'bar-list__no-icon' });
      }

      list.append(el('li', { className: 'bar-list__row', attrs: { title: `${name}: ${formatNumber(row.value)}` } }, [
        el('span', { className: 'bar-list__rank', text: String(i + 1) }),
        icon,
        el('div', { className: 'bar-list__main' }, [
          el('span', { className: 'bar-list__label', text: row.label }),
          el('div', { className: 'bar-list__track' }, [fill]),
        ]),
        el('span', { className: 'bar-list__value', text: formatNumber(row.value) }),
      ]));
    }
    return list;
  }

  static columns(values, labels, everyNthLabel) {
    const max = biggest(values);
    if (max === 0) {
      return Charts.empty();
    }

    let labelStep = 1;
    if (Number.isInteger(everyNthLabel) && everyNthLabel > 0) {
      labelStep = everyNthLabel;
    }

    const chart = el('div', { className: 'columns' });
    for (let i = 0; i < values.length; i++) {
      const bar = el('div', { className: 'columns__bar' });
      bar.style.height = `${(values[i] / max) * 100}%`;

      let label = '';
      if (i % labelStep === 0) {
        label = labels[i];
      }

      chart.append(el('div', { className: 'columns__item', attrs: { title: `${labels[i]}: ${formatNumber(values[i])}` } }, [
        el('div', { className: 'columns__track' }, [bar]),
        el('span', { className: 'columns__label', text: label }),
      ]));
    }
    return chart;
  }

  static line(points) {
    if (points.length === 0) {
      return Charts.empty();
    }
    const width = 600;
    const height = 160;

    const values = [];
    for (const point of points) {
      values.push(point.value);
    }
    let max = biggest(values);
    if (max === 0) {
      max = 1;
    }

    let step = width;
    if (points.length > 1) {
      step = width / (points.length - 1);
    }

    const chart = svgEl('svg', { class: 'line', viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none' });
    const coordinates = [];
    for (let i = 0; i < points.length; i++) {
      const x = i * step;
      const y = height - (points[i].value / max) * height;
      coordinates.push(`${x},${y}`);
    }
    chart.append(svgEl('polyline', { class: 'line__path', points: coordinates.join(' ') }));

    for (let i = 0; i < points.length; i++) {
      const area = svgEl('rect', { class: 'line__hover', x: i * step - step / 2, y: 0, width: step, height: height });
      const tip = svgEl('title');
      tip.textContent = `${points[i].label}: ${formatNumber(points[i].value)}`;
      area.append(tip);
      chart.append(area);
    }

    const firstLabel = points[0].label;
    const lastLabel = points[points.length - 1].label;
    return el('div', {}, [
      chart,
      el('div', { className: 'line__axis' }, [el('span', { text: firstLabel }), el('span', { text: lastLabel })]),
    ]);
  }

  static parts(parts) {
    let total = 0;
    for (const part of parts) {
      total = total + part.value;
    }
    if (total === 0) {
      return Charts.empty();
    }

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
      legend.append(el('li', {}, [swatch, el('span', { text: text })]));
    }

    return el('div', { className: 'parts' }, [bar, legend]);
  }

  static tiles(tiles) {
    const box = el('div', { className: 'tiles' });
    for (const tile of tiles) {
      box.append(el('div', { className: 'tile' }, [
        el('span', { className: 'tile__value', text: tile.value }),
        el('span', { className: 'tile__label', text: tile.label }),
      ]));
    }
    return box;
  }
}
