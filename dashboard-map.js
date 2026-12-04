const svgNamespace = "http://www.w3.org/2000/svg";
const scaleLow = [195, 234, 213];
const scaleHigh = [16, 103, 86];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgElement(tag, attributes) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function shade(value, limit) {
  const ratio = Math.min(1, value / limit);
  const channels = scaleLow.map((channel, index) => Math.round(channel + (scaleHigh[index] - channel) * ratio));
  return "rgb(" + channels.join(", ") + ")";
}

function buildRegion(region, dimensions, byCode, selectCountry) {
  const [width, height] = dimensions;
  const figure = element("figure", "map-card");
  const caption = element("figcaption");
  caption.append(element("h3", "", region.name));
  const frame = element("div", "map-canvas");
  frame.style.aspectRatio = width + " / " + height;
  const map = svgElement("svg", { class: "region-map", viewBox: "0 0 " + width + " " + height, role: "img" });
  const description = svgElement("title", {});
  map.append(description);
  frame.append(map);
  figure.append(caption, frame);

  const paths = new Map();
  for (const feature of region.features) {
    const path = svgElement("path", { class: "map-boundary", d: feature.path, "fill-rule": "evenodd" });
    paths.set(feature.code, path);
    map.append(path);
  }

  const entries = [];
  for (const marker of region.markers) {
    const row = byCode.get(marker.code);
    const path = paths.get(marker.code);
    if (!row || !path) continue;
    const [x, y] = marker.point;
    const [left, top] = marker.label;
    map.append(
      svgElement("line", { class: "map-leader", x1: x, y1: y, x2: left, y2: top }),
      svgElement("circle", { class: "map-pin", cx: x, cy: y, r: 3.2 }),
    );

    const label = element("button", "map-label");
    const value = element("strong");
    label.type = "button";
    label.style.setProperty("--label-left", (left / width * 100) + "%");
    label.style.setProperty("--label-top", (top / height * 100) + "%");
    label.append(element("span", "", row.name), value);
    label.addEventListener("click", () => selectCountry(row.code));
    path.setAttribute("data-country", row.code);
    path.addEventListener("click", () => selectCountry(row.code));
    frame.append(label);
    entries.push({ row, path, label, value });
  }
  return { figure, description, name: region.name, entries };
}

export function mountMap({ model, rows, average, metrics, axisScale, format, onSelectCountry }) {
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const regions = model.regions.map((region) => buildRegion(region, model.view, byCode, onSelectCountry));
  const entries = regions.flatMap((region) => region.entries);
  if (!entries.length) throw new Error("No boundaries for the comparison countries");

  const select = document.getElementById("map-metric");
  const unit = document.getElementById("map-unit");
  const upperLimit = document.getElementById("map-limit");
  const country = document.getElementById("map-country");
  const period = document.getElementById("map-period");
  const value = document.getElementById("map-value");
  const referenceValue = document.getElementById("map-average");
  const gapValue = document.getElementById("map-gap");
  document.getElementById("map-regions").replaceChildren(...regions.map((region) => region.figure));
  select.replaceChildren(...metrics.map((metric) => new Option(metric.label, metric.id)));
  select.value = metrics[0].id;
  let active = entries[0].row.code;

  function render() {
    const metric = metrics.find(({ id }) => id === select.value);
    const benchmark = average.observations[metric.id].value;
    const { limit } = axisScale(entries.map(({ row }) => row.observations[metric.id].value ?? 0));
    unit.textContent = metric.unit;
    upperLimit.textContent = format.tick(limit);

    for (const region of regions) {
      const descriptions = [];
      for (const item of region.entries) {
        const observed = item.row.observations[metric.id].value;
        const display = format.value(observed);
        const selected = item.row.code === active;
        item.path.style.setProperty("--country-fill", observed === null ? "var(--map-context)" : shade(observed, limit));
        item.path.classList.toggle("is-focus", selected);
        item.label.setAttribute("aria-pressed", String(selected));
        item.label.setAttribute("aria-label", [item.row.name, metric.label, display, metric.unit].join(" "));
        item.value.textContent = display;
        descriptions.push(item.row.name + " " + display);
      }
      region.description.textContent = [region.name, metric.label, metric.unit, ...descriptions].join(" · ");
    }

    const row = byCode.get(active);
    const observed = row.observations[metric.id];
    const gap = format.difference(observed.value, benchmark);
    country.textContent = row.name + " · " + metric.label;
    period.textContent = "관측 시기 " + format.period(observed.period);
    value.textContent = format.value(observed.value);
    referenceValue.textContent = format.value(benchmark);
    gapValue.textContent = format.gap(gap);
    gapValue.classList.toggle("gap-positive", gap > 0);
    gapValue.classList.toggle("gap-negative", gap < 0);
  }

  select.addEventListener("change", render);
  return {
    setFocus(code) {
      active = entries.some(({ row }) => row.code === code) ? code : entries[0].row.code;
      render();
    },
  };
}
