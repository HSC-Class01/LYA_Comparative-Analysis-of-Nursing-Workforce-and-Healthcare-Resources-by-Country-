"use strict";

const dataPath = "data/oecd_health_resources.csv";
const countryNames = { KOR: "한국", JPN: "일본", DEU: "독일", OECD: "OECD 평균" };
const metrics = [
  { id: "nurses", label: "활동 간호사", unit: "명 / 인구 1,000명", valueColumn: "practising_nurses_per_1000", periodColumn: "nurses_period" },
  { id: "doctors", label: "활동 의사", unit: "명 / 인구 1,000명", valueColumn: "practising_doctors_per_1000", periodColumn: "doctors_period" },
  { id: "beds", label: "병상", unit: "개 / 인구 1,000명", valueColumn: "hospital_beds_per_1000", periodColumn: "beds_period" },
  { id: "consultations", label: "연간 의사 진료", unit: "회 / 인구 1인", valueColumn: "doctor_consultations_per_capita", periodColumn: "consultations_period" },
];

const valueFormat = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const gapFormat = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero" });
const tickFormat = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });
const state = { rows: [], average: null, focus: "KOR", mode: "values" };

const countrySelect = document.getElementById("focus-country");
const status = document.getElementById("load-status");
const retry = document.getElementById("retry");
const tableButtons = [...document.querySelectorAll("[data-mode]")];
const chartTemplate = document.getElementById("chart-template");
const viewTabs = [...document.querySelectorAll("[role=tab]")];
const mapStatus = document.getElementById("map-status");
const mapRetry = document.getElementById("map-retry");
let mapController;
let mapLoading = false;

function make(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function csvRecords(csv) {
  const input = csv.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n") + "\n";
  const records = [];
  let record = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '"') {
      if (quoted && input[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && (char === "," || char === "\n")) {
      record.push(field.trim());
      field = "";
      if (char === "\n") {
        if (record.some(Boolean)) records.push(record);
        record = [];
      }
    } else {
      field += char;
    }
  }

  if (quoted) throw new Error("Unterminated CSV field");
  return records;
}

function readData(csv) {
  const [headers = [], ...records] = csvRecords(csv);
  const required = ["country_code", "country"];
  for (const metric of metrics) required.push(metric.valueColumn, metric.periodColumn);
  if (!required.every((column) => headers.includes(column))) throw new Error("Missing data columns");

  const codes = new Set();
  return records.map((record) => {
    if (record.length !== headers.length) throw new Error("Unexpected number of columns");
    const fields = Object.fromEntries(headers.map((header, index) => [header, record[index]]));
    const code = fields.country_code;
    if (!code || !fields.country || codes.has(code)) throw new Error("Invalid country identifier");
    codes.add(code);

    const observations = {};
    for (const metric of metrics) {
      const rawValue = fields[metric.valueColumn];
      const value = rawValue === "" ? null : Number(rawValue);
      if (value !== null && (!Number.isFinite(value) || value < 0)) throw new Error("Invalid indicator value");
      observations[metric.id] = { value, period: fields[metric.periodColumn] };
    }
    return { code, name: Object.hasOwn(countryNames, code) ? countryNames[code] : fields.country, observations };
  });
}

function formatValue(value) {
  return value === null ? "—" : valueFormat.format(value);
}

function differenceFromAverage(value, average) {
  return value === null || average === null ? null : Math.round((value - average) * 10) / 10;
}

function formatGap(value) {
  return value === null ? "—" : gapFormat.format(value);
}

function formatPeriod(period) {
  if (period === "2023 or nearest") return "2023년 또는 인접 연도";
  if (/^\d{4}(-\d{4})?$/.test(period)) return period.replace("-", "–") + "년";
  return period || "시기 미기재";
}

function labelRow(node, row) {
  node.classList.toggle("is-focus", row.code === state.focus);
  node.classList.toggle("is-average", row.code === "OECD");
}

function updateSpotlight() {
  const row = state.rows.find((country) => country.code === state.focus);
  const spotlight = document.getElementById("spotlight");
  const list = document.getElementById("spotlight-metrics");
  const items = [];
  for (const metric of metrics.filter(({ id }) => id === "beds" || id === "doctors").reverse()) {
    const value = row.observations[metric.id].value;
    const reference = state.average.observations[metric.id].value;
    if (value === null || reference === null) continue;
    const item = make("div");
    const numbers = make("dd");
    numbers.append(make("strong", "", formatValue(value)), make("span", "", " / " + formatValue(reference)));
    item.append(make("dt", "", metric.label), numbers);
    items.push(item);
  }
  document.getElementById("spotlight-title").textContent = row.name + "과 OECD 평균";
  list.replaceChildren(...items);
  spotlight.hidden = !items.length;
}

function axisScale(values) {
  const maximum = Math.max(1, ...values);
  const approximateStep = maximum / 4;
  const magnitude = 10 ** Math.floor(Math.log10(approximateStep));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((size) => size >= approximateStep);
  const count = Math.ceil(maximum / step);
  const ticks = Array.from({ length: count + 1 }, (_, index) => index * step);
  return { limit: count * step, ticks };
}

function buildChart(metric) {
  const figure = chartTemplate.content.firstElementChild.cloneNode(true);
  figure.querySelector("h3").textContent = metric.label;
  figure.querySelector(".chart-unit").textContent = metric.unit;
  const guides = figure.querySelector(".plot-guides");
  const rows = figure.querySelector(".plot-rows");
  const axis = figure.querySelector(".plot-axis");
  const reference = state.average.observations[metric.id].value;
  const { limit, ticks } = axisScale(state.rows.map((row) => row.observations[metric.id].value ?? 0));
  const position = (value) => (value / limit * 100) + "%";

  for (const tick of ticks) {
    const guide = make("span", "plot-gridline");
    const label = make("span", "axis-label", tickFormat.format(tick));
    guide.style.setProperty("--position", position(tick));
    label.style.setProperty("--position", position(tick));
    guides.append(guide);
    axis.append(label);
  }
  if (reference !== null) {
    const benchmark = make("span", "plot-benchmark");
    benchmark.style.setProperty("--position", position(reference));
    guides.append(benchmark);
  }

  for (const row of state.rows) {
    const { value, period } = row.observations[metric.id];
    const line = make("div", "plot-row");
    const bar = make("span", "plot-bar");
    bar.style.setProperty("--width", position(value ?? 0));
    bar.setAttribute("aria-hidden", "true");
    labelRow(line, row);
    if (value !== null) line.title = formatPeriod(period);
    line.append(make("span", "plot-label", row.name), bar, make("span", "plot-value", formatValue(value)));
    rows.append(line);
  }
  return figure;
}

function buildTableRow(row, showDifference) {
  const line = make("tr");
  const country = make("th", "", row.name);
  country.scope = "row";
  labelRow(line, row);
  line.append(country);
  for (const metric of metrics) {
    const cell = make("td");
    const { value, period } = row.observations[metric.id];
    if (showDifference) {
      const reference = state.average.observations[metric.id].value;
      const difference = differenceFromAverage(value, reference);
      cell.textContent = formatGap(difference);
      if (difference > 0) cell.classList.add("gap-positive");
      if (difference < 0) cell.classList.add("gap-negative");
    } else {
      cell.append(formatValue(value), make("small", "", formatPeriod(period)));
    }
    line.append(cell);
  }
  return line;
}

function renderTable() {
  const showDifference = state.mode === "difference";
  document.getElementById("table-note").textContent = showDifference
    ? "각 국가의 관측값 − 지표별 OECD 평균"
    : "수치 아래에 각 지표의 관측 시기를 표시합니다.";
  document.getElementById("table-caption").textContent = showDifference
    ? "국가별 OECD 평균과의 차이"
    : "국가별 지표 관측값과 시기";

  for (const button of tableButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === state.mode));
  }
  const visibleRows = showDifference ? state.rows.filter((row) => row.code !== "OECD") : state.rows;
  document.getElementById("table-body").replaceChildren(...visibleRows.map((row) => buildTableRow(row, showDifference)));
}

function buildTableHead() {
  const header = make("tr");
  header.append(make("th", "", "비교 대상"));
  for (const metric of metrics) {
    const cell = make("th", "", metric.label);
    cell.append(make("small", "", metric.unit));
    header.append(cell);
  }
  for (const cell of header.children) cell.scope = "col";
  document.getElementById("table-head").replaceChildren(header);
}

function render() {
  updateSpotlight();
  document.getElementById("charts").replaceChildren(...metrics.map(buildChart));
  renderTable();
}

function setFocus(code) {
  state.focus = code;
  countrySelect.value = code;
  render();
  mapController?.setFocus(code);
}

async function loadMap() {
  if (mapController || mapLoading) return;
  mapLoading = true;
  mapStatus.hidden = false;
  mapStatus.textContent = "지도를 불러오는 중입니다.";
  mapRetry.hidden = true;
  try {
    const [{ mountMap }, response] = await Promise.all([
      import("./dashboard-map.js"),
      fetch("data/map_boundaries.json"),
    ]);
    if (!response.ok) throw new Error("Map request failed (" + response.status + ")");
    const controller = mountMap({
      model: await response.json(),
      rows: state.rows,
      average: state.average,
      metrics,
      axisScale,
      format: { value: formatValue, period: formatPeriod, tick: (value) => tickFormat.format(value), difference: differenceFromAverage, gap: formatGap },
      onSelectCountry: setFocus,
    });
    controller.setFocus(state.focus);
    mapController = controller;
    document.getElementById("map-content").hidden = false;
    document.getElementById("map-filter").hidden = false;
    mapStatus.hidden = true;
  } catch (error) {
    console.error(error);
    mapStatus.textContent = "지도를 불러오지 못했습니다.";
    mapRetry.hidden = false;
  } finally {
    mapLoading = false;
  }
}

function showView(id) {
  for (const tab of viewTabs) {
    const active = tab.id === id;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
  }
  if (id === "map" && state.rows.length) loadMap();
}

function selectTab(tab) {
  showView(tab.id);
  window.history.replaceState(null, "", "#" + tab.id);
}

function syncViewFromHash() {
  if (document.getElementById("dashboard").hidden) return;
  const anchor = window.location.hash.slice(1);
  if (anchor === "map") showView("map");
  else if (["overview", "comparison", "data"].includes(anchor)) showView("overview");
  else return;
  document.getElementById(anchor).scrollIntoView();
}

async function loadDashboard() {
  status.hidden = false;
  status.textContent = "비교 데이터를 불러오는 중입니다.";
  retry.hidden = true;
  try {
    const response = await fetch(dataPath);
    if (!response.ok) throw new Error("CSV request failed (" + response.status + ")");
    const rows = readData(await response.text());
    const countries = rows.filter((row) => row.code !== "OECD");
    const average = rows.find((row) => row.code === "OECD");
    if (!average || !countries.length) throw new Error("Missing countries or OECD benchmark");
    state.rows = [...countries, average];
    state.average = average;
    if (!countries.some((row) => row.code === state.focus)) state.focus = countries[0].code;

    countrySelect.replaceChildren(...countries.map((row) => new Option(row.name, row.code)));
    countrySelect.value = state.focus;
    buildTableHead();
    render();
    document.getElementById("dashboard").hidden = false;
    status.hidden = true;
    syncViewFromHash();
  } catch (error) {
    console.error(error);
    status.replaceChildren("비교 데이터를 불러오지 못했습니다. ", make("a", "", "원자료 CSV"));
    const link = status.querySelector("a");
    link.href = dataPath;
    link.download = "";
    retry.hidden = false;
  }
}

countrySelect.addEventListener("change", () => setFocus(countrySelect.value));
for (const button of tableButtons) {
  button.addEventListener("click", () => {
    state.mode = button.dataset.mode;
    renderTable();
  });
}
for (const [index, tab] of viewTabs.entries()) {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (event) => {
    const last = viewTabs.length - 1;
    const destinations = { ArrowRight: (index + 1) % viewTabs.length, ArrowLeft: (index + last) % viewTabs.length, Home: 0, End: last };
    if (!Object.hasOwn(destinations, event.key)) return;
    event.preventDefault();
    const next = viewTabs[destinations[event.key]];
    selectTab(next);
    next.focus();
  });
}
window.addEventListener("hashchange", syncViewFromHash);
retry.addEventListener("click", loadDashboard);
mapRetry.addEventListener("click", loadMap);
loadDashboard();
