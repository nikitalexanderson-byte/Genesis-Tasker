"use strict";

const dayMs = 86_400_000;
const today = "2026-04-12";
const firstMonth = "2026-01";
const lastMonth = "2026-12";
const civilOptions = { timeZone: "UTC", calendar: "gregory" };
const fullDate = new Intl.DateTimeFormat("ru-RU", { ...civilOptions, day: "numeric", month: "long", year: "numeric" });
const shortDate = new Intl.DateTimeFormat("ru-RU", { ...civilOptions, day: "numeric", month: "short" });
const weekday = new Intl.DateTimeFormat("ru-RU", { ...civilOptions, weekday: "long" });
const monthName = new Intl.DateTimeFormat("ru-RU", { ...civilOptions, month: "long", year: "numeric" });

const titles = {
  today: "Демо-день", calendar: "Календарь", feasts: "Праздники и посты",
  prayers: "Молитвослов", icons: "Иконостас", tasks: "Дела",
};
const categories = { feast: "Праздник", fast: "Пост", memory: "Поминовение" };

const observances = [
  { id: "lazarus", date: "2026-04-04", kind: "feast", title: "Лазарева суббота",
    note: "Воспоминание воскрешения праведного Лазаря.", ref: "https://azbyka.ru/days/2026-04-04" },
  { id: "palms", date: "2026-04-05", kind: "feast", title: "Вход Господень в Иерусалим",
    note: "Вербное воскресенье.", ref: "https://azbyka.ru/days/2026-04-05" },
  { id: "passion", date: "2026-04-06", end: "2026-04-11", kind: "fast", title: "Страстная седмица",
    note: "Последняя неделя перед Пасхой. Для каждого дня указываются свои богослужения и чтения.",
    ref: "https://azbyka.ru/days/2026-04-06" },
  { id: "annunciation", date: "2026-04-07", kind: "feast", title: "Благовещение Пресвятой Богородицы",
    note: "В 2026 году по календарю РПЦ праздник приходится на Великий вторник.", ref: "https://azbyka.ru/days/2026-04-07" },
  { id: "friday", date: "2026-04-10", kind: "fast", title: "Великая пятница",
    note: "Воспоминание Страстей и Крестной смерти Спасителя.", ref: "https://azbyka.ru/days/2026-04-10" },
  { id: "pascha", date: today, kind: "feast", title: "Пасха Христова",
    note: "Светлое Христово Воскресение. Чтения Литургии: Деян. 1:1–8 и Ин. 1:1–17.",
    prayer: "paschal", ref: "https://azbyka.ru/days/2026-04-12" },
  { id: "bright", date: "2026-04-13", end: "2026-04-18", kind: "feast", title: "Светлая седмица",
    note: "Дни пасхального торжества. Пост в среду и пятницу Светлой седмицы отменяется.",
    prayer: "paschal", ref: "https://azbyka.ru/days/2026-04-13" },
  { id: "thomas", date: "2026-04-19", kind: "feast", title: "Фомино воскресенье",
    note: "Антипасха, первое воскресенье после Пасхи.", ref: "https://azbyka.ru/days/2026-04-19" },
  { id: "radonitsa", date: "2026-04-21", kind: "memory", title: "Радоница",
    note: "День особого поминовения усопших в русской православной традиции.",
    ref: "https://azbyka.ru/days/2026-04-21" },
  { id: "trinity", date: "2026-05-31", kind: "feast", title: "Пятидесятница",
    note: "День Святой Троицы.", ref: "https://azbyka.ru/days/2026-05-31" },
];

const prayers = [
  { id: "paschal", title: "Пасхальный тропарь", label: "Пасха · церковнославянский",
    text: "Христос воскресе из мертвых, смертию смерть поправ, и сущим во гробех живот даровав.",
    ref: "https://azbyka.ru/days/2026-04-12" },
  { id: "lords", title: "Отче наш", label: "Основные молитвы · русский",
    text: "Отче наш, сущий на небесах! Да святится имя Твое. Да приидет Царствие Твое. Да будет воля Твоя и на земле, как на небе. Хлеб наш насущный дай нам на сей день. И прости нам долги наши, как и мы прощаем должникам нашим. И не введи нас в искушение, но избавь нас от лукавого. Ибо Твое есть Царство и сила и слава во веки. Аминь.",
    ref: "https://azbyka.ru/biblia/?Mt.6:9-13" },
  { id: "jesus", title: "Иисусова молитва", label: "Краткая молитва · русский",
    text: "Господи Иисусе Христе, Сыне Божий, помилуй меня, грешного." },
];

const icons = [
  { id: "christ", title: "Христос Пантократор", row: "Местный ряд · пример", date: "VI век, Синай",
    file: "christ.jpg", source: "Spas_vsederzhitel_sinay.jpg", credit: "Монастырь Святой Екатерины, Синай · общественное достояние" },
  { id: "virgin", title: "Владимирская икона Божией Матери", row: "Местный ряд · пример", date: "Начало XII века",
    file: "virgin.jpg", source: "Virgin_of_Vladimir.jpg", credit: "Византийский образ · репродукция Michel Bakni · общественное достояние" },
  { id: "trinity", title: "Троица", row: "Праздничный ряд · пример", date: "Андрей Рублёв, XV век",
    file: "trinity.jpg", source: "Angelsatmamre-trinity-rublev-1410.jpg", credit: "Андрей Рублёв · общественное достояние" },
  { id: "nicholas", title: "Святитель Николай Чудотворец", row: "Каталог святых · пример", date: "Образ XIX века",
    file: "nicholas.jpg", source: "Icon_of_Saint_Nicholas_the_Wonderworker_(19th_century)_-_Polotsk_Museum-Reserve.jpg",
    credit: "Полоцкий историко-культурный музей-заповедник · общественное достояние" },
];

const seedTasks = [
  { id: "family", date: today, name: "Позвонить родным", time: "15:00", done: false },
  { id: "plan", date: today, name: "Составить план недели", time: "19:00", done: true },
];
const storeKey = "genesis-othodox-web-prototype-1";
function restore() {
  try {
    const data = JSON.parse(localStorage.getItem(storeKey) ?? "{}");
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}
const saved = restore();
let tasks = Array.isArray(saved.tasks) ? saved.tasks : seedTasks;
let displayStyle = saved.style === "julian" ? "julian" : "gregorian";
let appearance = saved.appearance === "light" ? "light" : "dark";
let bookmarks = new Set(Array.isArray(saved.bookmarks) ? saved.bookmarks : []);
let selected = today;
let prayerId = prayers[0].id;
let filter = "all";
let view = "today";

function persist() {
  try {
    localStorage.setItem(storeKey, JSON.stringify({ tasks, style: displayStyle, appearance, bookmarks: [...bookmarks] }));
  } catch {
    // The local preview remains usable when the browser blocks storage.
  }
}

const get = id => document.getElementById(id);
const dialog = get("details-dialog");
const churchMenu = get("church-menu");
const churchMenuButton = get("church-menu-button");
const fromIso = iso => new Date(iso + "T12:00:00Z");
const asIso = time => time.toISOString().slice(0, 10);
const shiftDay = (iso, amount) => asIso(new Date(fromIso(iso).getTime() + amount * dayMs));
let shownMonth = styleDate(today).slice(0, 7);

// The dates used here are all in 2026–2027, when the two styles differ by 13 days.
function styleDate(iso, style = displayStyle) {
  return style === "julian" ? shiftDay(iso, -13) : iso;
}
function civilDate(iso) {
  return displayStyle === "julian" ? shiftDay(iso, 13) : iso;
}
function dateLabel(iso, format = fullDate, style = displayStyle) {
  return format.format(fromIso(styleDate(iso, style)));
}
function otherDate(iso) {
  const alternate = displayStyle === "gregorian" ? "julian" : "gregorian";
  const label = alternate === "julian" ? "юлианскому" : "григорианскому";
  return dateLabel(iso, fullDate, alternate) + " по " + label + " календарю";
}
function shiftMonth(value, amount) {
  const date = fromIso(value + "-01");
  date.setUTCMonth(date.getUTCMonth() + amount);
  return asIso(date).slice(0, 7);
}
function rangeLabel(entry, format = fullDate) {
  const start = dateLabel(entry.date, format);
  return entry.end ? start + " – " + dateLabel(entry.end, format) : start;
}
function entriesOn(date) {
  return observances.filter(entry => entry.date <= date && date <= (entry.end || entry.date));
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function button(text, className) {
  const element = node("button", text, className);
  element.type = "button";
  return element;
}
function sourceLink(url, text = "Открыть источник ↗") {
  const link = node("a", text, "text-button");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener";
  return link;
}
function setView(next, moveFocus = true) {
  if (!Object.hasOwn(titles, next)) return;
  view = next;
  if (churchMenu.open) churchMenu.close();
  if (["feasts", "prayers", "icons"].includes(next)) churchMenuButton.setAttribute("aria-current", "true");
  else churchMenuButton.removeAttribute("aria-current");
  for (const name of Object.keys(titles)) get("view-" + name).hidden = next !== name;
  document.querySelectorAll("[data-view]").forEach(control => {
    if (control.dataset.view === next) control.setAttribute("aria-current", "page");
    else control.removeAttribute("aria-current");
  });
  const title = get("page-title");
  title.textContent = titles[next];
  if (moveFocus) {
    title.focus();
    window.scrollTo({ top: 0, behavior: "instant" });
  }
}
function applyTheme() {
  document.documentElement.dataset.genesisTheme = appearance === "dark" ? "standart-dark" : "standart";
  document.querySelector('meta[name="theme-color"]').content = appearance === "dark" ? "#0b1511" : "#eee9dc";
  const control = get("theme");
  const description = appearance === "dark" ? "Включить светлую схему" : "Включить тёмную схему";
  control.querySelector("use").setAttribute("href", appearance === "dark" ? "#ui-today" : "#ui-moon");
  control.setAttribute("aria-label", description);
  control.title = description;
}
function renderDates() {
  const julian = displayStyle === "julian";
  const caption = julian ? "Юлианский" : "Григорианский";
  const styleControl = get("calendar-style");
  get("calendar-style-label").textContent = caption;
  styleControl.dataset.calendarStyle = displayStyle;
  styleControl.setAttribute("aria-label", caption + " календарь. Переключить на " + (julian ? "григорианский" : "юлианский"));
  styleControl.title = styleControl.getAttribute("aria-label");
  const weekdayText = weekday.format(fromIso(today));
  get("today-weekday").textContent = weekdayText.charAt(0).toUpperCase() + weekdayText.slice(1);
  get("today-date-label").textContent = dateLabel(today);
  get("today-other-date").textContent = otherDate(today);
  renderEvents(get("upcoming-list"), observances.filter(entry => ["bright", "thomas", "radonitsa"].includes(entry.id)));
  renderEvents(get("observances-list"), observances.filter(entry => entry.date.startsWith("2026-04") && (filter === "all" || entry.kind === filter)));
  renderCalendar();
}
function renderEvents(list, entries, includeDate = true) {
  list.replaceChildren(...entries.map(entry => {
    const row = node("li");
    const control = button("");
    control.dataset.event = entry.id;
    if (includeDate) control.append(node("span", dateLabel(entry.date, shortDate), "list-date"));
    else control.append(node("span", "", "marker " + entry.kind));
    const label = node("span");
    label.append(node("strong", entry.title), node("small", categories[entry.kind]));
    control.append(label, node("span", "›", "arrow"));
    row.append(control);
    return row;
  }));
}
function renderCalendar(focusDay = false) {
  const grid = get("calendar-grid");
  const monthText = monthName.format(fromIso(shownMonth + "-01"));
  get("month-title").textContent = monthText.charAt(0).toUpperCase() + monthText.slice(1);
  get("prev-month").disabled = shownMonth <= firstMonth;
  get("next-month").disabled = shownMonth >= lastMonth;
  const first = shownMonth + "-01";
  const offset = (fromIso(civilDate(first)).getUTCDay() + 6) % 7;
  const daysInMonth = fromIso(shiftDay(shiftMonth(shownMonth, 1) + "-01", -1)).getUTCDate();
  get("month-days").textContent = daysInMonth + (daysInMonth === 31 ? " день" : " дней");
  const count = Math.ceil((offset + daysInMonth) / 7) * 7;
  const cells = Array.from({ length: count }, (_, index) => {
    const date = shiftDay(first, index - offset);
    const iso = civilDate(date);
    const entries = entriesOn(iso);
    const control = button("", date.startsWith(shownMonth) ? "" : "other-month");
    control.append(node("span", String(fromIso(date).getUTCDate()), "calendar-day-number"));
    control.dataset.date = iso;
    if (iso === today) control.setAttribute("aria-current", "date");
    control.setAttribute("aria-pressed", String(iso === selected));
    control.setAttribute("aria-label", dateLabel(iso) + (entries.length ? ". " + entries.map(item => item.title).join(", ") : ""));
    if (entries.length) {
      const leading = entries.find(entry => entry.kind === "feast") ?? entries[0];
      const marker = node("span", "", "marker " + leading.kind);
      marker.setAttribute("aria-hidden", "true");
      control.append(marker, node("span", leading.title, "calendar-day-event"));
    }
    return control;
  });
  grid.replaceChildren(...cells);
  renderSelectedDay();
  if (focusDay) cells.find(cell => cell.dataset.date === selected)?.focus();
}
function renderSelectedDay() {
  const panel = get("selected-day");
  const visibleEvents = entriesOn(selected);
  panel.replaceChildren(node("h2", dateLabel(selected)), node("p", otherDate(selected), "muted"));
  if (visibleEvents.length) {
    const list = node("ul", "", "item-list");
    panel.append(list);
    renderEvents(list, visibleEvents, false);
  } else {
    panel.append(node("p", "Для этого дня пока нет демонстрационной церковной записи.", "muted list-hint"));
  }
  panel.append(node("h3", "Задачи на день"));
  const list = node("div", "", "tasks");
  panel.append(list);
  renderTasksInto(list, selected);
}
function renderTasksInto(container, date) {
  const visible = tasks.filter(task => task.date === date);
  container.replaceChildren(...visible.map(task => {
    const row = node("label", "", "task");
    const control = node("input");
    control.type = "checkbox";
    control.checked = task.done;
    control.dataset.task = task.id;
    const label = node("span");
    label.append(node("span", task.name, "task-title"));
    if (task.time) label.append(node("small", task.time));
    row.append(control, label);
    return row;
  }));
  if (!visible.length) container.append(node("p", "На этот день задач нет.", "muted list-hint"));
}
function renderTasks() {
  renderTasksInto(get("today-tasks"), today);
  renderTasksInto(get("all-tasks"), today);
  renderSelectedDay();
}
function showEvent(entry) {
  if (!entry) return;
  get("dialog-title").textContent = entry.title;
  const content = get("dialog-content");
  content.replaceChildren(node("p", rangeLabel(entry), "muted"), node("p", otherDate(entry.date), "muted"),
    node("p", entry.note), sourceLink(entry.ref));
  if (entry.prayer) {
    const action = button("Открыть молитву", "text-button");
    action.dataset.prayer = entry.prayer;
    content.append(action);
  }
  dialog.showModal();
}
function renderPrayers() {
  const list = get("prayer-list");
  list.replaceChildren(...prayers.map(prayer => {
    const control = button("");
    control.dataset.prayer = prayer.id;
    control.setAttribute("aria-pressed", String(prayer.id === prayerId));
    const label = node("span");
    label.append(node("strong", prayer.title), node("small", prayer.label));
    control.append(label, node("span", bookmarks.has(prayer.id) ? "★" : "›", "arrow"));
    return control;
  }));
  const prayer = prayers.find(entry => entry.id === prayerId);
  const reading = get("prayer-reading");
  const save = button(bookmarks.has(prayer.id) ? "Убрать из избранного" : "В избранное", "text-button");
  save.dataset.bookmark = prayer.id;
  save.setAttribute("aria-pressed", String(bookmarks.has(prayer.id)));
  reading.replaceChildren(node("h2", prayer.title), node("p", prayer.label, "muted"), node("p", prayer.text, "prayer-text"), save);
  if (prayer.ref) reading.append(document.createElement("br"), sourceLink(prayer.ref));
}
function iconImage(icon) {
  const image = node("img");
  image.src = "media/" + icon.file;
  image.alt = icon.title;
  image.loading = "lazy";
  return image;
}
function renderIcons() {
  get("icon-grid").replaceChildren(...icons.map(icon => {
    const tile = button("", "icon-tile");
    tile.dataset.icon = icon.id;
    const label = node("span");
    label.append(node("strong", icon.title), node("small", icon.row));
    tile.append(iconImage(icon), label);
    return tile;
  }));
}
function showIcon(icon) {
  get("dialog-title").textContent = icon.title;
  const url = "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(icon.source);
  get("dialog-content").replaceChildren(iconImage(icon), node("p", icon.date), node("p", icon.credit, "muted"), sourceLink(url));
  dialog.showModal();
}
function changeMonth(offset) {
  const month = shiftMonth(shownMonth, offset);
  if (month < firstMonth || month > lastMonth) return;
  shownMonth = month;
  selected = civilDate(month + "-01");
  renderCalendar();
}

document.addEventListener("click", event => {
  const control = event.target.closest("button");
  if (!control) return;
  const data = control.dataset;
  if (data.open || data.view) setView(data.open || data.view);
  if (data.date) {
    selected = data.date;
    shownMonth = styleDate(selected).slice(0, 7);
    renderCalendar(true);
  }
  if (data.event) showEvent(observances.find(entry => entry.id === data.event));
  if (data.filter) {
    filter = data.filter;
    document.querySelectorAll("[data-filter]").forEach(item => item.setAttribute("aria-pressed", String(item.dataset.filter === filter)));
    renderDates();
  }
  if (data.prayer) {
    prayerId = data.prayer;
    if (dialog.open) dialog.close();
    if (view !== "prayers") setView("prayers");
    renderPrayers();
  }
  if (data.bookmark) {
    if (bookmarks.has(data.bookmark)) bookmarks.delete(data.bookmark);
    else bookmarks.add(data.bookmark);
    persist();
    renderPrayers();
    get("prayer-reading").querySelector("[data-bookmark]").focus();
  }
  if (data.icon) showIcon(icons.find(entry => entry.id === data.icon));
});
document.addEventListener("change", event => {
  const checkbox = event.target;
  const id = checkbox.dataset.task;
  if (!id) return;
  tasks = tasks.map(task => task.id === id ? { ...task, done: checkbox.checked } : task);
  persist();
  renderTasks();
  const pane = get("view-" + view);
  [...pane.querySelectorAll("[data-task]")].find(control => control.dataset.task === id)?.focus();
});
get("new-task").addEventListener("submit", event => {
  event.preventDefault();
  const input = get("task-title");
  const name = input.value.trim();
  if (!name) return;
  tasks = [...tasks, { id: "task-" + Date.now(), date: today, name, done: false }];
  input.value = "";
  persist();
  renderTasks();
  input.focus();
});
get("calendar-style").addEventListener("click", () => {
  displayStyle = displayStyle === "julian" ? "gregorian" : "julian";
  shownMonth = styleDate(selected).slice(0, 7);
  persist();
  renderDates();
});
churchMenuButton.addEventListener("click", () => {
  churchMenu.showModal();
  churchMenuButton.setAttribute("aria-expanded", "true");
});
churchMenu.addEventListener("close", () => churchMenuButton.setAttribute("aria-expanded", "false"));
get("theme").addEventListener("click", () => {
  appearance = appearance === "dark" ? "light" : "dark";
  persist();
  applyTheme();
});
get("prev-month").addEventListener("click", () => changeMonth(-1));
get("next-month").addEventListener("click", () => changeMonth(1));
get("calendar-today").addEventListener("click", () => {
  selected = today;
  shownMonth = styleDate(today).slice(0, 7);
  renderCalendar(true);
});

applyTheme();
renderDates();
renderTasks();
renderPrayers();
renderIcons();
setView("today", false);
