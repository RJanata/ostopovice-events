'use strict';

// Souhrnný kalendář akcí — vykreslení dat z data/events.json (generuje scripts/collect.js).
// Stav filtrů se drží v URL za # (dá se sdílet odkazem), např.
//   #z=knihovna,sokol&t=deti&q=jóga&m=2026-11

const TIME_ZONE = 'Europe/Prague';
const SHOW_ALL_BELOW = 30; // když za seznamem zbývá míň akcí, „Zobrazit další“ ukáže všechny naráz
const RECENT_DAYS = 7; // „Nedávno přidané“ = akce přidané za posledních N dní…
const RECENT_SINCE = Date.parse('2026-10-08T12:00:00+02:00'); // …ale ne dřív (do té doby se plnily zdroje)
const MONTH_PILLS = 4; // počet řádků s akcemi v buňce měsíce (při víc akcích 3 + „+ N další“)
const MULTI_DAY_LIST_LIMIT = 7; // delší akce se v seznamu neopakují u každého dne
const LONG_EVENT_DAYS = 8; // od této délky je akce „dlouhodobá“ (výstavy): v měsíci tenká čára, ve výpisu zvlášť

const state = {
  sources: null, // Set povolených zdrojů; null = všechny
  categories: null,
  villages: null,
  regular: true, // zobrazovat pravidelné akce (zaškrtávátko „Pravidelné“)
  query: '',
  month: null, // 'YYYY-MM'
  selectedDay: null,
  showPast: false, // v aktuálním měsíci i proběhlé akce od 1. dne („Zobrazit proběhlé“)
  showRecent: false, // místo seznamu jen nedávno přidané akce
  calendarCollapsed: false, // mřížka měsíce sbalená („Skrýt“); při hledání se sbalí sama
  collapsedBySearch: false, // sbalilo ji hledání → po smazání hledání se zase rozbalí
  extraMonths: 0, // kolik dalších měsíců za vybraným seznam ukazuje („Zobrazit další akce“); Infinity = všechny
};

let data = null;
let sourcesById = {};
let placesById = {}; // podniky s ikonou u akcí (events.json → places)
let categoriesById = {};
let today = '';

// ---------- Pomocné funkce: datum a text ----------

const dayKeyFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFormatter = new Intl.DateTimeFormat('cs-CZ', { timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit' });

const dayKey = (date) => dayKeyFormatter.format(date);

function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD' → Date v poledne UTC (bezpečné pro formátování dne). */
function keyToDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

function formatDay(key, options) {
  return new Intl.DateTimeFormat('cs-CZ', { timeZone: 'UTC', ...options }).format(keyToDate(key));
}

const formatShortDate = (key) => formatDay(key, { day: 'numeric', month: 'numeric' });

function normalize(text) {
  return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

/**
 * Text s odkazy (poznámka akce): escapuje HTML a udělá odkazy z
 *   [Název](https://…)  — markdown, odkaz s vlastním textem
 *   <https://…>         — markdown, adresa v lomených závorkách
 *   https://… a www.…   — holá adresa; interpunkce za ní (tečka na konci věty, závorka
 *                         kolem adresy) do odkazu nepatří
 */
const LINK_PATTERN = /\[([^\]\n]+)\]\(((?:https?:\/\/|www\.)[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)\)|<((?:https?:\/\/|www\.)[^\s<>]+)>|((?:https?:\/\/|www\.)[^\s<>"]+)/gi;

function linkHtml(url, text) {
  const href = /^www\./i.test(url) ? `https://${url}` : url;
  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${escapeHtml(text)}</a>`;
}

function linkify(text) {
  const source = String(text ?? '');
  let html = '';
  let last = 0;
  for (const m of source.matchAll(LINK_PATTERN)) {
    html += escapeHtml(source.slice(last, m.index));
    last = m.index + m[0].length;
    const [, title, titledUrl, bracketUrl, bareUrl] = m;
    if (titledUrl) { html += linkHtml(titledUrl, title); continue; }
    if (bracketUrl) { html += linkHtml(bracketUrl, bracketUrl); continue; }
    let url = bareUrl;
    let tail = '';
    for (;;) {
      const end = url.slice(-1);
      if (/[.,;:!?'"]/.test(end) || (end === ')' && !url.includes('('))) {
        tail = end + tail;
        url = url.slice(0, -1);
      } else break;
    }
    html += linkHtml(url, url) + escapeHtml(tail);
  }
  return html + escapeHtml(source.slice(last));
}

// ---------- Příprava dat ----------

/** Doplní akci o dny, přes které vede, a text pro hledání. */
function prepareEvent(e) {
  let first;
  let last;
  if (e.allDay) {
    first = e.start;
    last = e.end || e.start;
  } else {
    const start = new Date(e.start);
    const end = new Date(e.end || e.start);
    first = dayKey(start);
    // konec přesně o půlnoci už do dalšího dne nepatří
    last = end > start ? dayKey(new Date(end.getTime() - 1)) : first;
  }
  if (last < first) last = first;
  e._first = first;
  e._last = last;
  e._search = normalize(`${e.title} ${e.location} ${e.description}`);
  e._span = eventDays(e).length;
  // long z úprav v adminu nebo #long v popisu (i u jednodenní akce); jinak rozhoduje délka
  e._long = !e.recurring && (typeof e.long === 'boolean' ? e.long : e._span >= LONG_EVENT_DAYS);
  return e;
}

function eventDays(e) {
  const days = [];
  for (let d = e._first; d <= e._last && days.length < 62; d = addDays(d, 1)) days.push(d);
  return days;
}

const isEnabled = (set, id) => set === null || set.has(id);

function matchesFilters(e) {
  const source = sourcesById[e.source];
  if (e.hidden) return false;
  if (!state.regular && e.recurring) return false;
  if (!isEnabled(state.sources, e.source)) return false;
  if (source?.display === 'dayLabel') return false;
  if (state.villages && source?.village && !state.villages.has(source.village)) return false;
  if (state.categories && !e.categories.some((c) => state.categories.has(c))) return false;
  if (state.query) {
    const words = normalize(state.query).split(/\s+/).filter(Boolean);
    if (!words.every((w) => e._search.includes(w))) return false;
  }
  return true;
}

/** Popisky dní ze zdrojů typu dayLabel (státní svátky) — zobrazují se vždy, nejsou ve filtru. */
function holidayLabels() {
  const map = new Map();
  for (const e of data.events) {
    if (sourcesById[e.source]?.display !== 'dayLabel') continue;
    for (const d of eventDays(e)) {
      if (!map.has(d)) map.set(d, []);
      if (!map.get(d).includes(e.title)) map.get(d).push(e.title);
    }
  }
  return map;
}

function compareEvents(a, b) {
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  return String(a.start).localeCompare(String(b.start)) || a.title.localeCompare(b.title, 'cs');
}

// ---------- URL stav ----------


const narrowScreen = window.matchMedia('(max-width: 640px)');
/** Dlouhodobá akce (výstava…) = tenká čára v řádku s čísly dnů; kratší vícedenní je pruh přes dny. */
const isMonthLine = (e) => e._long;

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const set = (key) => (p.has(key) ? new Set(p.get(key).split(',').filter(Boolean)) : null);
  state.sources = set('z');
  state.categories = set('t');
  state.villages = set('o');
  state.regular = p.get('r') !== '0';
  state.query = p.get('q') || '';
  state.month = /^\d{4}-\d{2}$/.test(p.get('m') || '') ? p.get('m') : null;
  // #d=2026-11-12 (odkaz z otevíracích dob): vybraný den a jeho měsíc; z adresy se pak smaže (writeHash ho nepíše)
  const day = p.get('d') || '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    state.selectedDay = day;
    state.month = day.slice(0, 7) === today.slice(0, 7) ? null : day.slice(0, 7);
    return true;
  }
  return false;
}

function writeHash() {
  const p = new URLSearchParams();
  if (state.sources) p.set('z', [...state.sources].join(','));
  if (state.categories) p.set('t', [...state.categories].join(','));
  if (state.villages) p.set('o', [...state.villages].join(','));
  if (!state.regular) p.set('r', '0');
  if (state.query) p.set('q', state.query);
  if (state.month && state.month !== today.slice(0, 7)) p.set('m', state.month);
  const hash = p.toString().replace(/%2C/g, ',');
  history.replaceState(null, '', hash ? `#${hash}` : location.pathname + location.search);
}

// ---------- Filtry ----------

/**
 * Zdroj akce pro zobrazení: akce z doplňkového zdroje (extraFeeds, např. bohoslužby farnosti
 * Troubsko u Nezařazených) má jeho ikonu a název, jinak zdroj, pod který patří.
 */
function eventSource(e, fallback = {}) {
  const source = sourcesById[e.source] || fallback;
  const feed = e.feed && source.feeds?.find((f) => f.id === e.feed);
  if (feed) return { ...source, name: feed.fullName || source.name, icon: feed.icon || source.icon };
  // podnik (Šenk, Vechtrovna…) u neoficiální akce: jeho název a ikona místo „Nezařazené“
  const place = e.place && placesById[e.place];
  return place ? { ...source, name: place.name, icon: place.icon || source.icon } : source;
}

function sourceIcon(source, small = false) {
  return `<span class="source-icon${small ? ' source-icon--small' : ''}"><img src="icons/${escapeHtml(source.icon)}" alt=""></span>`;
}

/**
 * Ikona pravidelné akce v měsíci: u vlastních Google kalendářů (Nezařazené) ikona kategorie
 * (cvičení, bohoslužba…), jinak ikona zdroje.
 */
function regularIcon(e) {
  const source = sourcesById[e.source];
  if (e.icon) return `<span class="regular-cat">${eventIcon(e)}</span>`;
  const category = source?.type === 'ical' && categoriesById[e.categories.find((id) => id !== 'ostatni')];
  if (category?.icon) return `<span class="regular-cat" style="--chip-color:${escapeHtml(category.color)}">${categoryIcon(category)}</span>`;
  return sourceIcon(source || { icon: 'nezarazene.svg' }, true);
}

/** Barva akce = barva první kategorie (kromě Ostatní), jinak zdroje. */
function eventColor(e) {
  const category = categoriesById[e.categories.find((id) => id !== 'ostatni')];
  return category?.color || sourcesById[e.source]?.color || '#888';
}

/** Vlastní ikona akce z popisu (#icon:ball-football → icons/tabler/ball-football.svg). */
function eventIcon(e) {
  if (!e.icon) return '';
  const url = new URL(`icons/tabler/${e.icon}.svg`, document.baseURI).href;
  return `<span class="cat-icon event-icon" style="--chip-color:${escapeHtml(eventColor(e))};--icon:url('${escapeHtml(url)}')"></span>`;
}

function categoryIcon(category) {
  if (!category.icon) return '';
  // url() v CSS proměnné by se vyhodnotila vůči css/style.css → předáme absolutní adresu
  const url = new URL(`icons/categories/${category.icon}`, document.baseURI).href;
  return `<span class="cat-icon" style="--icon:url('${escapeHtml(url)}')"></span>`;
}

/**
 * Výběr ve filtru:
 *   - výchozí je „Vše“ (null) — prochází všechno
 *   - klik na položku → vybere se jen ona (přepíná se mezi položkami);
 *     druhý klik na jedinou vybranou položku → zpět na „Vše“ (když je tlačítko Vše skryté)
 *   - Ctrl/⌘ + klik → položka se k výběru přidá, nebo z něj odebere;
 *     při „Vše“ se tak vybere všechno kromě této položky
 *   - klik na „Vše“ → zpět na všechno
 *   - když přes Ctrl zůstane vybráno nic, nebo zase všechno → zpět na „Vše“
 */
const ALL = '__all__';

function toggleSelection(current, id, multi, allIds) {
  if (id === ALL) return null;
  if (!multi) return current?.size === 1 && current.has(id) ? null : new Set([id]);
  const set = new Set(current ?? allIds);
  if (set.has(id)) set.delete(id); else set.add(id);
  return set.size && set.size < allIds.length ? set : null;
}

function renderChips(container, items, selected, render, onToggle) {
  const allChip = `<button type="button" class="chip chip--all" data-id="${ALL}" aria-pressed="${selected === null}"><span class="chip__label">Vše</span></button>`;
  container.innerHTML = allChip + items.map((item) => `
    <button type="button" class="chip${item.plain ? ' chip--plain' : ''}" data-id="${escapeHtml(item.id)}"
      aria-pressed="${selected !== null && selected.has(item.id)}" style="--chip-color:${escapeHtml(item.color)}"
      aria-label="${escapeHtml(item.label || item.name || item.id)}"
      title="${escapeHtml(item.label || item.name || item.id)} – Ctrl + klik: přidat k výběru / odebrat z výběru">${render(item)}</button>`).join('');
  // souhrn výběru pod štítky (vidět jen v úrovni „jen ikony“, viz fitFilters)
  const summary = container.nextElementSibling;
  if (summary?.classList.contains('chips__selected')) {
    summary.textContent = selected === null ? '' // „Vše“ je vidět přímo na tlačítku
      : items.filter((item) => selected.has(item.id)).map((item) => item.fullName || item.label || item.name || item.id).join(', ');
  }
  container.onclick = (ev) => {
    const chip = ev.target.closest('.chip');
    if (chip) onToggle(chip.dataset.id, ev.ctrlKey || ev.metaKey);
  };
}

const wrapsToMoreLines = (container) => {
  const chips = [...container.children].filter((chip) => chip.offsetParent); // skryté (Vše) nepočítat
  return chips.length > 1 && chips[chips.length - 1].offsetTop > chips[0].offsetTop + 2;
};

/**
 * Úrovně zhuštění filtrů, od nejvolnější. Použije se první, při které se všechny řady
 * štítků vejdou na jeden řádek (pro všechny řady stejná, aby nadpisy vypadaly jednotně).
 *   top   — nadpisy (Zdroj, Kategorie) nad štítky místo vlevo
 *   short — krátké názvy (Obec, Knihovna, Děti…)
 *   icons — jen ikony, pod řadou malý souhrn výběru
 *   tight — ikony těsněji u sebe (menší odsazení a mezery)
 *   no-other — skrytá kategorie „Ostatní“ (poslední záchrana na nejužších mobilech)
 */
const FILTER_LEVELS = [
  [],
  ['short'],
  ['top', 'short'],
  ['icons'],
  ['top', 'icons'],
  ['top', 'icons', 'tight'],
  ['top', 'icons', 'tight', 'no-other'],
];

function fitFilters() {
  const filters = document.querySelector('.filters');
  const rows = [...filters.querySelectorAll('.chips')].filter((c) => c.offsetParent);
  if (!rows.length) return;
  const fits = () => !rows.some(wrapsToMoreLines);
  for (const [index, level] of FILTER_LEVELS.entries()) {
    filters.classList.toggle('filters--top', level.includes('top'));
    filters.classList.toggle('filters--short', level.includes('short'));
    filters.classList.toggle('filters--icons', level.includes('icons'));
    filters.classList.toggle('filters--tight', level.includes('tight'));
    filters.classList.toggle('filters--no-other', level.includes('no-other'));
    // „Pravidelné“ je na konci štítků; k nadpisu nahoru jde, jen když jsou nadpisy nahoře
    // a na konec štítků se nevejde
    filters.classList.remove('filters--regular-top');
    if (fits()) return;
    if (level.includes('top')) {
      filters.classList.add('filters--regular-top');
      if (fits()) return;
    }
    if (index === FILTER_LEVELS.length - 1) return;
  }
}

function renderFilters() {
  const sources = data.sources.filter((s) => s.display !== 'dayLabel');
  renderChips(document.getElementById('source-filter'), sources, state.sources,
    (s) => `${sourceIcon(s)}<span class="chip__label">${escapeHtml(s.name)}</span><span class="chip__label-short">${escapeHtml(s.shortName || s.name)}</span>`,
    (id, multi) => { state.sources = toggleSelection(state.sources, id, multi, sources.map((s) => s.id)); update(); });

  // jen kategorie s nadcházejícími akcemi (např. „Ostatní“ se ukáže, až nějakou akci bude mít)
  const usedCategories = new Set(data.events.filter((e) => !e.hidden && e._last >= today).flatMap((e) => e.categories));
  state.categories?.forEach((id) => usedCategories.add(id)); // vybranou kategorii z odkazu neschovávat
  const categories = data.categories.filter((c) => usedCategories.has(c.id));
  renderChips(document.getElementById('category-filter'), categories, state.categories,
    (c) => `${categoryIcon(c)}<span class="chip__label">${escapeHtml(c.label)}</span><span class="chip__label-short">${escapeHtml(c.shortLabel || c.label)}</span>`,
    (id, multi) => { state.categories = toggleSelection(state.categories, id, multi, categories.map((c) => c.id)); update(); });
  // zaškrtávátko na konci řady kategorií (počítá se do zhuštění filtrů jako další štítek)
  document.getElementById('category-filter').insertAdjacentHTML('beforeend', `
    <label class="regular-toggle" title="Pravidelné akce (cvičení, kurzy, bohoslužby…)">
      <input type="checkbox" class="regular-input"${state.regular ? ' checked' : ''}><span>Pravidelné</span>
    </label>`);

  // filtr obcí se ukáže, až budou zdroje z víc obcí
  const villages = [...new Set(sources.map((s) => s.village).filter(Boolean))];
  const villageRow = document.getElementById('village-row');
  villageRow.hidden = villages.length < 2;
  if (villages.length >= 2) {
    renderChips(document.getElementById('village-filter'), villages.map((v) => ({ id: v, color: 'var(--accent)', plain: true })), state.villages,
      (v) => `<span>${escapeHtml(v.id)}</span>`,
      (id, multi) => { state.villages = toggleSelection(state.villages, id, multi, villages); update(); });
  }
  fitFilters();

  document.querySelectorAll('.regular-input').forEach((input) => { input.checked = state.regular; });
  const search = document.getElementById('search');
  if (search.value !== state.query) search.value = state.query;
  document.getElementById('search-clear').hidden = !search.value;
  document.getElementById('reset-filters').hidden = !isFilterActive();
}

// ---------- Karta akce ----------

/**
 * Mobil: čas jako druhý řádek pod názvem (sloupec s časem je skrytý). Celodenní jednodenní
 * akce žádný řádek nemá. Zrušená akce řádek má vždy (CSS „Zrušeno“).
 */
function mobileWhen(e, day) {
  const text = timeLabel(e, day);
  if (!text && !e.cancelled) return '';
  return `<div class="event__when">${text}</div>`;
}

/**
 * Čas akce; celodenní bez „celý den“ — jednodenní prázdný, vícedenní jen rozsah dní.
 * Začátek i konec stejným písmem; CSS je na mobilu dá vedle sebe („17:00–18:30“),
 * na počítači pod sebe bez pomlčky, oddělené čarou.
 */
function timeLabel(e, day) {
  let from;
  let to = '';
  if (e.allDay) {
    if (e._first === e._last) return '';
    from = formatShortDate(e._first);
    to = formatShortDate(e._last);
  } else {
    const start = new Date(e.start);
    const end = new Date(e.end || e.start);
    if (e._first !== e._last) {
      // první den stačí čas, další dny i datum začátku
      from = day === e._first ? timeFormatter.format(start) : `${formatShortDate(e._first)} ${timeFormatter.format(start)}`;
      to = `${formatShortDate(e._last)} ${timeFormatter.format(end)}`;
    } else {
      from = timeFormatter.format(start);
      if (end > start) to = timeFormatter.format(end);
    }
  }
  const toHtml = to ? `<span class="when__sep">–</span><span class="when__to">${to}</span>` : '';
  return `<span class="when"><span class="when__from">${from}</span>${toHtml}</span>`;
}

/** Datum v rámečku (zkratka měsíce nahoře, číslo dne) — u karet mimo seznam po dnech (obecní akce v embedu). */
function dateBadge(e) {
  const day = e._first < today && e._last >= today ? today : e._first; // probíhající vícedenní akce: dnešek
  const month = formatDay(day, { month: 'short' }).replace('.', '');
  return `<span class="date-badge" title="${escapeHtml(formatDay(day, { weekday: 'long', day: 'numeric', month: 'long' }))}">`
    + `<span class="date-badge__month">${escapeHtml(month)}</span><span class="date-badge__day">${Number(day.slice(8))}</span></span>`;
}

/**
 * Důležitá akce (#dulezite — svoz odpadu) jako žlutý pruh na stránce Otevírací doby (Dnes/Zítra):
 * ikona a název od začátku řádku, bez sloupce s časem, zdroje, kategorií a ikonky odkazu.
 */
function importantCard(e, day) {
  const time = timeLabel(e, day);
  const text = `${time ? `<span class="event-strip__time">${time}</span>` : ''}${escapeHtml(e.title)}`;
  const title = e.url ? `<a href="${escapeHtml(e.url)}" target="_blank" rel="noopener">${text}</a>` : `<span>${text}</span>`;
  const classes = ['event-strip', e.cancelled && 'event--cancelled', e._last < today && 'event--past'].filter(Boolean).join(' ');
  return `
    <article class="${classes}">
      <h3 class="event-strip__title">${eventIcon(e)}${title}</h3>
      ${e.note ? `<p class="event__note">${linkify(e.note)}</p>` : ''}
    </article>`;
}

// neoficiální zdroj (sources.json `unofficial`); data ze starší verze sběru pole nemají → podle id
const isUnofficial = (s) => s?.unofficial ?? ['nezarazene', 'pripravovane'].includes(s?.id);

/**
 * Karta akce. withDate: datum v rámečku vlevo (karty mimo seznam po dnech); calendarLink: akce bez
 * webu u zdroje vede do kalendáře na den akce (#d=…, ve vloženém rámečku js/embed.js přesměruje
 * na stránku webu obce), akce s webem zdroje vede tam jako všude.
 */
function eventCard(e, day, { withDate = false, calendarLink = false } = {}) {
  if (e.important && !withDate) return importantCard(e, day);
  const source = eventSource(e, { name: e.source, color: '#888', icon: 'test.svg' });
  const tags = e.categories
    .map((id) => categoriesById[id])
    .filter(Boolean)
    .map((c) => `<span class="tag" style="--chip-color:${escapeHtml(c.color)}">${categoryIcon(c)}${escapeHtml(c.label)}</span>`)
    .join('');
  // calendarLink: bez webu u zdroje vede název do kalendáře, jinak (i na úvodu obce) na web pořadatele;
  // na úvodu obce bez ikony odkazu (odkazy jsou tam podtržené)
  const title = e.url
    ? `<a href="${escapeHtml(e.url)}" target="_blank" rel="noopener">${escapeHtml(e.title)}${calendarLink ? '' : `\u2060${ICON_LINK}`}</a>`
    : calendarLink
      ? `<a href="./#d=${escapeHtml(day)}" title="Zobrazit v kalendáři akcí">${escapeHtml(e.title)}</a>`
      : escapeHtml(e.title);
  // akce z oficiálního zdroje: „(i Nezařazené / Připravované)“ nepsat, neoficiální akci nahradila
  const alsoIn = (e.alsoIn || [])
    .filter((id) => isUnofficial(source) || !isUnofficial(sourcesById[id]))
    .map((id) => sourcesById[id]?.name).filter(Boolean);
  const description = e.description && normalize(e.description) !== normalize(e.title)
    ? `<details class="event__details"><summary>Podrobnosti</summary><p>${linkify(e.description)}</p></details>` : '';
  const classes = ['event', e.important && 'event--important', e.cancelled && 'event--cancelled', e._last < today && 'event--past', withDate && 'event--dated', e.image && 'event--image'].filter(Boolean).join(' ');

  return `
    <article class="${classes}" style="--icon-color:${escapeHtml(source.color)}">
      <div class="event__time">${withDate ? dateBadge(e) : ''}${timeLabel(e, day)}</div>
      <div class="event__body">
        ${ICS_LINKS_ENABLED ? `<div class="event__aside">
          <button type="button" class="event__ics" data-ics-event="${escapeHtml(e.id)}" title="Stáhnout akci do kalendáře" aria-label="Stáhnout akci do kalendáře">
            <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4M12 12.5v5M9.5 15l2.5 2.5 2.5-2.5"/></svg>
          </button>
        </div>` : ''}
        <h3 class="event__title">${eventIcon(e)}${title}</h3>
        ${mobileWhen(e, day)}
        <div class="event__meta">
          <span class="event__source">${sourceIcon(source, true)}${escapeHtml(source.name)}${alsoIn.length ? ` (i ${escapeHtml(alsoIn.join(', '))})` : ''}</span>
          ${e.location ? `<span>${ICON_PIN}${escapeHtml(e.location)}</span>` : ''}
          <span class="event__tags">${tags}</span>
        </div>
        ${e.note ? `<p class="event__note">${linkify(e.note)}</p>` : ''}
        ${description}
      </div>
      ${imageThumb(e, isEmbed ? 400 : 200)}
    </article>`;
}

/**
 * Náhled obrázku akce (plakát, upoutávka) — klepnutím celý obrázek (openImage).
 * Wix (knihovna) má originály v plném rozlišení (i jednotky MB) → náhled i celý obrázek
 * si necháme zmenšit jeho službou; ostatní zdroje (obec, #img:) beze změny.
 */
function imageUrl(url, size) {
  const wix = url.match(/^(https:\/\/static\.wixstatic\.com\/media\/)([^/?#]+)$/);
  if (!wix) return url;
  return `${wix[1]}${wix[2]}/v1/fit/w_${size},h_${size},q_85,enc_auto/${wix[2]}`;
}

/**
 * Plakát na šířku má náhled na šířku (výška stejná, poměr stran nejvýš 2:1); na výšku
 * zůstává čtvercový výřez. Poměr známe až po stažení náhledu → posluchač 'load' v setupu.
 */
function fitThumb(img) {
  const ratio = img.naturalWidth / img.naturalHeight;
  // poměr obrázku pro výřez v CSS (.event__image img) — bez object-fit, viz tam
  img.style.setProperty('--img-ratio', ratio.toFixed(4));
  // poměr na kartě: podle něj má text vpravo místo pro náhled
  if (ratio > 1.05) (img.closest('.event') || img.parentElement).style.setProperty('--thumb-ratio', Math.min(ratio, 2).toFixed(3));
}

/** Náhled, který se nenačte (smazaný na webu zdroje, překlep v #img:), pryč i s místem pro něj. */
function dropThumb(img) {
  img.closest('.event')?.classList.remove('event--image');
  img.parentElement.remove();
}

// size: zmenšenina náhledu (Wix); ve vložené verzi je náhled 150 px široký a vysoký jako řádek → větší
function imageThumb(e, size = 200) {
  if (!e.image) return '';
  return `<button type="button" class="event__image" data-image="${escapeHtml(imageUrl(e.image, 1600))}" data-image-title="${escapeHtml(e.title)}" title="Zobrazit obrázek" aria-label="Zobrazit obrázek k akci">`
    + `<img src="${escapeHtml(imageUrl(e.image, size))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>`;
}

/**
 * Celý obrázek přes stránku; zavře klepnutí kamkoli nebo Esc. Hned se ukáže už stažený
 * náhled (jinak by chvíli svítil předchozí obrázek), ostrý ho nahradí, až se stáhne.
 */
async function openImage(src, title, thumb) {
  const placeholder = thumb?.currentSrc;
  // vložený kalendář, jehož rodič umí obrázek ukázat sám (snippet hlásí lightbox v „ping“):
  // plakát přes celé okno stránky obce, ne jen přes viditelnou část rámečku (js/embed.js)
  if (window.embedLightbox) {
    document.dispatchEvent(new CustomEvent('embed:image', { detail: {
      src, title, placeholder: placeholder && placeholder !== src ? placeholder : '',
      ratio: thumb?.naturalWidth ? thumb.naturalWidth / thumb.naturalHeight : 0,
    } }));
    return;
  }
  // ve vloženém kalendáři je iframe vysoký jako celý obsah → dialog by byl uprostřed rámečku,
  // mimo obrazovku; usadí se proto do části rámečku, která je právě vidět
  const area = document.documentElement.classList.contains('embed') ? await visibleArea() : null;
  const viewHeight = area ? area.height : window.innerHeight;
  let dialog = document.getElementById('image-dialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'image-dialog';
    dialog.className = 'image-dialog';
    dialog.innerHTML = '<figure><img alt=""><figcaption></figcaption></figure>'
      + '<button type="button" class="image-dialog__close" aria-label="Zavřít">×</button>';
    dialog.addEventListener('click', () => dialog.close());
    // vložený kalendář: okolní stránku ztmaví rodič (js/embed.js mu to přepošle)
    dialog.addEventListener('close', () => document.dispatchEvent(new CustomEvent('embed:shade', { detail: false })));
    document.body.append(dialog);
  }
  if (area) document.dispatchEvent(new CustomEvent('embed:shade', { detail: true }));
  // pokaždé nový <img>: prohlížeč by při změně src držel předchozí obrázek, než stáhne nový
  const img = document.createElement('img');
  img.referrerPolicy = 'no-referrer';
  img.alt = title;
  img.src = placeholder || src;
  dialog.querySelector('img').replaceWith(img);
  dialog.dataset.src = src;
  dialog.querySelector('figcaption').textContent = title;
  // výška okna pro CSS (vh by ve vloženém kalendáři byla výška celého rámečku); top + bottom
  // s automatickými okraji vycentrují dialog ve viditelné části
  dialog.style.setProperty('--view-h', `${viewHeight}px`);
  dialog.style.top = area ? `${area.top}px` : '';
  dialog.style.bottom = area ? `${window.innerHeight - area.bottom}px` : '';
  if (!placeholder || placeholder === src) {
    dialog.showModal();
    return;
  }
  // náhled roztáhnout na velikost, jakou bude mít ostrý obrázek (stejný poměr stran) → nic neposkočí
  // (podíl okna stejný jako v CSS: --dialog-max, jinak by obrázek byl širší než plakát a po stranách bílé pruhy)
  if (thumb.naturalWidth) {
    const ratio = thumb.naturalWidth / thumb.naturalHeight;
    const max = parseFloat(getComputedStyle(dialog).getPropertyValue('--dialog-max')) || 0.94;
    img.style.width = `${Math.min(window.innerWidth * max, 1100, (viewHeight * max - 44) * ratio)}px`;
  }
  dialog.showModal();
  const full = new Image();
  full.referrerPolicy = 'no-referrer';
  full.onload = () => {
    if (dialog.dataset.src !== src) return; // mezitím otevřený jiný obrázek
    img.src = src;
  };
  full.src = src;
}

/**
 * Viditelná část vloženého kalendáře (souřadnice v rámečku). Rámeček nescrolluje, scrolluje
 * stránka obce a do ní z cizí domény nevidíme — IntersectionObserver ale průnik s oknem
 * prohlížeče hlásí i přes hranici domén. První hlášení přijde po observe() s dalším
 * vykreslením; kdyby nepřišlo (stránka se nevykresluje), za 300 ms platí celý rámeček.
 */
function visibleArea() {
  const whole = () => new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  return new Promise(resolve => {
    const io = new IntersectionObserver(([entry]) => {
      io.disconnect();
      const r = entry.intersectionRect;
      resolve(r.height > 0 ? r : whole());
    });
    io.observe(document.documentElement);
    setTimeout(() => { io.disconnect(); resolve(whole()); }, 300);
  });
}

function dayHeading(day, holidays) {
  let relative = '';
  if (day === today) relative = 'Dnes';
  else if (day === addDays(today, 1)) relative = 'Zítra';
  else if (day === addDays(today, -1)) relative = 'Včera';
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  const label = formatDay(day, { weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
  const holiday = holidays.get(day);
  const weekend = keyToDate(day).getUTCDay() % 6 === 0;
  return `<h2 class="day__heading${weekend || holiday ? ' day__heading--off' : ''}">
      ${relative ? `<span class="day__relative">${relative}</span>` : ''}
      <span>${escapeHtml(label.charAt(0).toUpperCase() + label.slice(1))}</span>
      ${holiday ? `<span class="day__holiday">${escapeHtml(holiday.join(' · '))}</span>` : ''}
      ${shopsBadge(day, holiday)}${noticeBadge(day)}
    </h2>`;
}

/** U státního svátku: mají prodejny nad 200 m² otevřeno, nebo zavřeno (opening-hours-core.js). */
function shopsBadge(day, holiday) {
  const shops = window.OpeningHours?.bigShops(day, holiday);
  if (!shops) return '';
  return `<span class="day__shops${shops.closed ? ' day__shops--closed' : ''}${shops.notice ? ' day__shops--notice' : ''}" title="Zákon o prodejní době: obchody s prodejní plochou nad 200 m²">${escapeHtml(shops.text)}</span>`;
}

/** Žluté upozornění ke dni, který není svátek (Silvestr: prodejny mají zkrácenou otevírací dobu). */
function noticeBadge(day) {
  const notice = window.OpeningHours?.dayNotice(day);
  if (!notice) return '';
  return `<span class="day__holiday">${escapeHtml(notice.label)}</span><span class="day__shops day__shops--notice">${escapeHtml(notice.text)}</span>`;
}

// ---------- Zobrazení: seznam ----------

/** Akce rozdělené po dnech v rozsahu from–to; dny se svátkem i bez akcí. */
function groupByDay(events, from, to, holidays, { holidayDays = true } = {}) {
  const byDay = new Map();

  const addTo = (day, e) => {
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(e);
  };
  for (const e of events) {
    if (e._last < from || e._first > to) continue;
    if (e._long) {
      // dlouhodobá akce, která začíná až v seznamu: jen u dne začátku (probíhající jsou v longEventsBlock)
      if (e._first > from) addTo(e._first, e);
      continue;
    }
    const days = eventDays(e).filter((d) => d >= from && d <= to);
    if (days.length <= MULTI_DAY_LIST_LIMIT) {
      // vícedenní akce (např. volby v pátek a sobotu) se ukáže u každého dne
      days.forEach((d) => addTo(d, e));
    } else {
      // dlouhé akce (výstavy apod.) jen u prvního zobrazeného dne
      addTo(days[0], e);
    }
  }

  if (holidayDays) {
    // svátky a dny se změněnou otevírací dobou se ukážou i bez akcí
    // + den s upozorněním (Silvestr) ve zobrazeném rozsahu
    const noticeDays = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
      const d = `${y}-12-31`;
      if (d >= from && d <= to && window.OpeningHours?.dayNotice(d)) noticeDays.push(d);
    }
    for (const day of [...holidays.keys(), ...shownHoursChanges().keys(), ...noticeDays]) {
      if (day >= from && day <= to && !byDay.has(day)) byDay.set(day, []);
    }
  }
  return byDay;
}

/** Štítek sbalené skupiny akcí (Pravidelné, Dlouhodobé); počet jen když jich je víc než jedna. */
function groupLabel(name, count) {
  return `<span class="day__group-label">${name}${count > 1 ? `<span class="day__group-count">${count}</span>` : ''}</span>`;
}

/**
 * Karty akcí jednoho dne. Pravidelné akce (cvičení, kurzy…) jsou sbalené do jednoho
 * řádku na konci dne; při hledání se rozbalí, aby bylo vidět, co se našlo.
 */
function dayEvents(list, day, cardOptions = {}) {
  const sorted = [...list].sort(compareEvents);
  // důležité akce (#dulezite — svoz odpadu) první a zvýrazněné, i pravidelné (ve skupině by zapadly)
  const important = sorted.filter((e) => e.important);
  const single = sorted.filter((e) => !e.recurring && !e.important);
  const regular = sorted.filter((e) => e.recurring && !e.important);
  let html = [...important, ...single].map((e) => eventCard(e, day, cardOptions)).join('');
  if (regular.length) {
    const names = [...new Set(regular.map((e) => e.title))].join(', ');
    html += `<details class="day__regular"${state.query ? ' open' : ''}>
        <summary>${groupLabel('Pravidelné', regular.length)}<span class="day__group-names">${escapeHtml(names)}</span></summary>
        ${regular.map((e) => eventCard(e, day, cardOptions)).join('')}
      </details>`;
  }
  return html;
}

/**
 * Sbalený řádek s dlouhodobými akcemi (výstavy…), které probíhají už na začátku seznamu
 * (běžně dnes). Ty, které začnou později, jsou v seznamu u dne, kdy začínají (groupByDay).
 */
function longEventsBlock(events, from) {
  const list = events.filter((e) => e._long && e._first <= from && e._last >= from).sort(compareEvents);
  if (!list.length) return '';
  return `<details class="day__regular day__long"${state.query ? ' open' : ''}>
      <summary>${groupLabel('Dlouhodobé', list.length)}<span class="day__group-names">${escapeHtml(list.map((e) => e.title).join(', '))}</span></summary>
      ${list.map((e) => eventCard(e, from)).join('')}
    </details>`;
}

// ---------- Změna otevírací doby (výjimky ze stránky Otevírací doby) ----------

/** den → [{ names: ['Pošta Partner', …], text: 'zavřeno (Dovolená)' }] — místa se stejnou změnou spojená */
let hoursChanges = new Map();

// „!“ v trojúhelníku (Tabler alert-triangle), stejně jako u výjimek na stránce otevíracích dob
// malá ikonka za odkazem v nadpisu akce (vidět, že jde kliknout); spojovač \u2060 ji drží u posledního slova
// ikona místa: klasický „pin“ (obrácená kapka) místo emoji 📍
const ICON_PIN = '<svg class="pin-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M12 21.5s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
const ICON_LINK = '<svg class="link-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>';
const ICON_INFO = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 9v4"/><path d="M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0"/><path d="M12 16h.01"/></svg>';

async function loadHoursChanges() {
  const response = await fetch('data/opening-hours.json', { cache: 'no-cache' });
  if (!response.ok) return;
  const { places, exceptions } = await response.json();
  const order = Object.fromEntries(places.map((p, i) => [p.id, i]));
  const names = Object.fromEntries(places.map((p) => [p.id, p.name]));
  const placesById = Object.fromEntries(places.map((p) => [p.id, p]));
  const byDay = new Map(); // den → Map(text → [id míst])
  for (const x of exceptions) {
    const hours = x.hours.length ? x.hours.map((h) => h.split('-').map((t) => t.replace(/^0(?=\d)/, '')).join('–')).join(', ') : 'zavřeno';
    const text = x.note ? `${hours} (${x.note})` : hours;
    for (let day = x.from; day <= x.to; day = addDays(day, 1)) {
      // jen místa, kterým výjimka ten den opravdu mění dobu (opening-hours-core.js); „zavřeno“ u místa,
      // které má ten den zavřeno i běžně, se neukazuje
      const changed = x.places.filter((id) => placesById[id]
        && window.OpeningHours.hoursOn([x], placesById[id], day).exception);
      if (!changed.length) continue;
      if (!byDay.has(day)) byDay.set(day, new Map());
      const groups = byDay.get(day);
      groups.set(text, [...(groups.get(text) || []), ...changed]);
    }
  }
  hoursChanges = new Map([...byDay].map(([day, groups]) => [day, [...groups].map(([text, ids]) => ({
    names: [...new Set(ids)].sort((a, b) => order[a] - order[b]).map((id) => names[id]),
    text,
  })).sort((a, b) => order[places.find((p) => p.name === a.names[0])?.id] - order[places.find((p) => p.name === b.names[0])?.id])]));
}

// změny otevírací doby nepatří žádnému zdroji → jen bez filtru (jinak by se ukazovaly i k „Knihovna“ apod.)
const shownHoursChanges = () => (isFilterActive() ? new Map() : hoursChanges);
const hoursChangesText = (day) => (shownHoursChanges().get(day) || []).map((g) => `${g.names.join(', ')}: ${g.text}`).join('\n');

/** Souhrn u dne v seznamu: „Změna otevírací doby“ a místa se změnou. */
function hoursChangesBlock(day) {
  const groups = shownHoursChanges().get(day);
  if (!groups) return '';
  return `<div class="day__hours">
      <a class="day__hours-title" href="oteviraci-doby#d=${day}">${ICON_INFO}Změna otevírací doby</a>
      <ul>${groups.map((g) => `<li><strong>${escapeHtml(g.names.join(', '))}:</strong> ${escapeHtml(g.text)}</li>`).join('')}</ul>
    </div>`;
}

function renderDays(byDay, holidays) {
  return [...byDay.keys()].sort().map((day) => {
    const list = byDay.get(day);
    const changes = hoursChangesBlock(day);
    // den jen se změnou otevírací doby má obsah → nadpis se ukotvuje jako u dne s akcemi
    const classes = ['day', !list.length && !changes && 'day--empty', day === state.selectedDay && 'day--selected'].filter(Boolean).join(' ');
    const empty = !list.length && day === state.selectedDay ? '<p class="empty">Tento den žádné akce nejsou.</p>' : '';
    // den jen se změnou otevírací doby (bez akcí) nehlásí „žádné akce“
    return `<section class="${classes}" id="day-${day}">${dayHeading(day, holidays)}${changes}${dayEvents(list, day)}${changes ? '' : empty}</section>`;
  }).join('');
}

const isCurrentMonth = () => !state.month || state.month === today.slice(0, 7);

/**
 * Začátek seznamu podle kalendáře: aktuální měsíc → od dneška (s „Zobrazit proběhlé“
 * od 1. dne měsíce), jiný zobrazený měsíc (dopředu i dozadu) → od jeho prvního dne.
 */
function listStart(events) {
  // hledání: nalezené akce od dneška bez ohledu na zobrazený měsíc, proběhlé jen přes odkaz
  if (state.query) {
    return state.showPast ? events.reduce((min, e) => (e._first < min ? e._first : min), today) : today;
  }
  if (!isCurrentMonth()) return `${state.month}-01`;
  return state.showPast ? `${today.slice(0, 7)}-01` : today;
}

/**
 * Proběhlé akce, které seznam od dneška neukazuje: aktuální měsíc od 1. dne do včerejška
 * (bez pravidelných), při hledání všechny nalezené proběhlé akce.
 */
const pastHidden = (events) => (state.query
  ? events.filter((e) => e._last < today)
  : events.filter((e) => !e.recurring && e._last < today && e._last >= `${today.slice(0, 7)}-01`));

/** Nedávno přidané nadcházející akce; z opakované akce jen nejbližší termín. */
function recentlyAdded(events) {
  const since = Math.max(Date.now() - RECENT_DAYS * 864e5, RECENT_SINCE);
  const seen = new Set();
  return events
    .filter((e) => e.added && Date.parse(e.added) >= since && e._last >= today)
    .sort((a, b) => a._first.localeCompare(b._first) || compareEvents(a, b))
    .filter((e) => {
      if (!e.recurring) return true;
      const key = `${e.source}|${e.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Seznam nedávno přidaných akcí (místo běžného seznamu). */
function renderRecent(events, holidays) {
  const list = recentlyAdded(events);
  const byDay = new Map();
  for (const e of list) {
    const day = e._first < today ? today : e._first;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(e);
  }
  return listButtons(events)
    + (list.length ? renderDays(byDay, holidays) : '<p class="empty">Za poslední dny nepřibyla žádná akce.</p>');
}

/** Řádek tlačítek nad seznamem: proběhlé akce tohoto měsíce a nedávno přidané. */
function listButtons(events) {
  const buttons = [];
  const past = pastHidden(events).length;
  if ((isCurrentMonth() || state.query) && past && !state.showRecent) {
    buttons.push(`<button type="button" class="link-button" data-action="past" aria-pressed="${state.showPast}">`
      + `${state.showPast ? 'Skrýt proběhlé' : 'Již proběhlé'} (${past})</button>`);
  }
  const recent = recentlyAdded(events).length;
  if (recent || state.showRecent) {
    buttons.push(`<button type="button" class="link-button" data-action="recent" aria-pressed="${state.showRecent}">`
      + `${state.showRecent ? 'Všechny akce' : `Nově přidané (${recent})`}</button>`);
  }
  // odkaz pro návštěvníky, kteří o nějaké akci vědí a v kalendáři ji nenašli
  const subject = encodeURIComponent('[Kalendář] Chybějící akce');
  buttons.push(`<a class="link-button more__mail" href="mailto:info@craz.cz?subject=${subject}" title="Pokud tu chybí nějaká akce a víte o ní, dejte mi vědět">`
    + '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4 7 8 6 8-6"/></svg>Chybějící akce?</a>');
  return `<div class="more more--compact">${buttons.join('')}</div>`;
}

/** Seznam jediného dne vybraného v kalendáři. */
function renderSelectedDay(events, holidays) {
  const day = state.selectedDay;
  const byDay = groupByDay(events, day, day, holidays);
  if (!byDay.has(day)) byDay.set(day, []);
  return longEventsBlock(events, day)
    + renderDays(byDay, holidays)
    + `<div class="more"><button type="button" class="link-button" data-action="clear-day">Zobrazit všechny akce</button></div>`;
}

/** 'YYYY-MM' posunutý o n měsíců. */
function shiftMonthKey(month, n) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

const lastDayOfMonth = (month) => addDays(`${shiftMonthKey(month, 1)}-01`, -1);

/**
 * Seznam pod kalendářem: jen akce vybraného měsíce (aktuální měsíc od dneška),
 * „Zobrazit další akce“ přidá vždy jeden další měsíc. Při hledání všechny nalezené akce.
 */
function renderList(events, holidays) {
  if (state.selectedDay) return renderSelectedDay(events, holidays);
  if (state.showRecent) return renderRecent(events, holidays);
  const from = listStart(events);
  const lastEventDay = events.reduce((max, e) => (e._last > max ? e._last : max), from);
  // při hledání ukázat všechny nalezené akce, i ty za mnoho měsíců
  const to = state.query || state.extraMonths === Infinity
    ? lastEventDay
    : lastDayOfMonth(shiftMonthKey(state.month || today.slice(0, 7), state.extraMonths));
  const byDay = groupByDay(events, from, to, holidays, { holidayDays: !state.query });

  const days = [...byDay.keys()].sort();
  // „Zobrazit další akce“ přidá jeden měsíc (odkaz je, i když je měsíc prázdný);
  // když už za seznamem zbývá málo akcí, ukáže všechny zbývající naráz
  const nextMonth = shiftMonthKey(to.slice(0, 7), 1);
  const nextCount = events.filter((e) => !e.recurring && e._first <= lastDayOfMonth(nextMonth) && e._last >= `${nextMonth}-01`).length;
  const remaining = events.filter((e) => !e.recurring && e._first > to).length;
  const remainingAll = events.some((e) => e._first > to);
  const showAllNext = remaining < SHOW_ALL_BELOW;

  let html = listButtons(events);
  const longBlock = longEventsBlock(events, from);
  html += longBlock;
  if (!longBlock && !days.some((d) => byDay.get(d).length)) {
    const message = !events.length ? 'Filtrům neodpovídá žádná akce.'
      : state.query ? 'Hledání neodpovídá žádná nadcházející akce.'
        : 'V tomto období žádné akce nejsou.';
    html += `<p class="empty">${message}</p>`;
  }
  html += renderDays(byDay, holidays);
  if (!state.query && remainingAll) {
    const monthName = formatDay(`${nextMonth}-01`, { month: 'long', ...(nextMonth.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
    const label = showAllNext ? `Zobrazit všechny další akce (${remaining})` : `Zobrazit další akce – ${escapeHtml(monthName)} (${nextCount})`;
    html += `<div class="more"><button type="button" class="link-button" data-action="${showAllNext ? 'all-later' : 'later'}">${label}</button></div>`;
  }
  return html;
}

// ---------- Zobrazení: měsíc ----------

function renderMonth(events, holidays) {
  const month = state.month || today.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const firstOfMonth = `${month}-01`;
  const weekday = (keyToDate(firstOfMonth).getUTCDay() + 6) % 7; // pondělí = 0
  const gridStart = addDays(firstOfMonth, -weekday);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const weeks = Math.ceil((weekday + daysInMonth) / 7);
  const gridEnd = addDays(gridStart, weeks * 7 - 1);

  const byDay = new Map();
  const inGrid = events.filter((e) => e._last >= gridStart && e._first <= gridEnd);
  for (const e of inGrid) {
    for (const d of eventDays(e)) {
      if (d < gridStart || d > gridEnd) continue;
      if (!byDay.has(d)) byDay.set(d, []);
      byDay.get(d).push(e);
    }
  }

  // vybraný den může být i z okrajových týdnů (konec minulého / začátek dalšího měsíce)
  // bez vybraného dne se pod kalendářem vypíše celý měsíc
  const selected = state.selectedDay && state.selectedDay >= gridStart && state.selectedDay <= gridEnd ? state.selectedDay : null;

  const weekdayNames = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
  let weeksHtml = '';
  // dlouhodobé akce: každá dostane jednu výšku čáry pro celý měsíc (aby mezi týdny „neskákala“)
  const longLane = new Map();
  const laneEnds = [];
  for (const e of inGrid.filter(isMonthLine).sort((a, b) => a._first.localeCompare(b._first) || compareEvents(a, b))) {
    let lane = laneEnds.findIndex((end) => end < e._first);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = e._last;
    longLane.set(e, lane);
  }

  for (let w = 0; w < weeks; w++) {
    const weekStart = addDays(gridStart, w * 7);
    const weekEnd = addDays(weekStart, 6);
    const colOf = (d) => Math.round((keyToDate(d) - keyToDate(weekStart)) / 864e5);

    // akce v týdnu jako pruhy: začátek, konec (sloupce 0–6), pokračování z/do jiného týdne
    // dlouhodobé akce = tenké čáry v řádku s čísly dnů (za čísly); víc souběžných nad sebou
    const longItems = inGrid.filter((e) => isMonthLine(e) && e._last >= weekStart && e._first <= weekEnd).sort(compareEvents);
    let longLines = '';
    longItems.forEach((e) => {
      const from = colOf(e._first < weekStart ? weekStart : e._first);
      const to = colOf(e._last > weekEnd ? weekEnd : e._last);
      const classes = ['month__long', e._first < weekStart && 'month__long--before', e._last > weekEnd && 'month__long--after'].filter(Boolean).join(' ');
      const offset = longLane.get(e) * 4; // víc souběžných pod sebou
      longLines += `<span class="${classes}" style="grid-column:${from + 1} / ${to + 2};grid-row:1;top:${offset}px;--icon-color:${escapeHtml(sourcesById[e.source]?.color || '#888')}" title="${escapeHtml(`${e.title} (${formatShortDate(e._first)}${e._last !== e._first ? ` – ${formatShortDate(e._last)}` : ''})`)}"></span>`;
    });

    const items = inGrid
      .filter((e) => !e.recurring && !isMonthLine(e) && e._last >= weekStart && e._first <= weekEnd)
      .map((e) => ({
        e,
        from: colOf(e._first < weekStart ? weekStart : e._first),
        to: colOf(e._last > weekEnd ? weekEnd : e._last),
        before: e._first < weekStart,
        after: e._last > weekEnd,
      }))
      .sort((a, b) => a.from - b.from || (b.to - b.from) - (a.to - a.from) || compareEvents(a.e, b.e));

    // rozdělení do řádků (pruhů) tak, aby se nepřekrývaly
    const lanes = [];
    for (const item of items) {
      let lane = lanes.findIndex((used) => used.slice(item.from, item.to + 1).every((x) => !x));
      if (lane === -1) {
        lane = lanes.length;
        lanes.push(Array(7).fill(false));
      }
      for (let c = item.from; c <= item.to; c++) lanes[lane][c] = true;
      item.lane = lane;
    }
    // den s víc akcemi, než je řádků: poslední řádek uvolnit pro „+ N další“;
    // když se akce vejdou přesně, ukážou se všechny (4 akce = 4 řádky, žádné „+1“)
    const overflowCol = Array.from({ length: 7 }, (_, c) => lanes.filter((used) => used[c]).length > MONTH_PILLS);
    // na mobilu je „+N“ v rohu dne, takže všechny 4 řádky zůstávají pro pruhy
    const isVisible = (item) => item.lane < MONTH_PILLS - 1
      || (item.lane === MONTH_PILLS - 1 && (narrowScreen.matches || !overflowCol.slice(item.from, item.to + 1).some(Boolean)));
    const hiddenCount = Array(7).fill(0);
    let bars = '';
    for (const item of items) {
      if (!isVisible(item)) {
        for (let c = item.from; c <= item.to; c++) hiddenCount[c] += 1;
        continue;
      }
      const { lane } = item;
      const { e } = item;
      const src = eventSource(e);
      const time = e.allDay || item.before ? '' : `${timeFormatter.format(new Date(e.start))} `;
      const classes = ['month__pill',
        item.to > item.from && 'month__pill--multi',
        item.before && 'month__pill--before',
        item.after && 'month__pill--after',
        e.cancelled && 'month__pill--cancelled'].filter(Boolean).join(' ');
      // v buňce kalendáře krátký název (bez společného prefixu zdroje), v bublině plný
      bars += `<span class="${classes}" data-event-id="${escapeHtml(e.id)}" style="grid-column:${item.from + 1} / ${item.to + 2};grid-row:${lane + 2};--icon-color:${escapeHtml(src.color)}">`
        + `${e.icon ? eventIcon(e) : sourceIcon(src)}<span>${escapeHtml(time + (e.shortTitle || e.title))}</span></span>`;
    }

    let cells = '';
    for (let i = 0; i < 7; i++) {
      const d = addDays(weekStart, i);
      const list = byDay.get(d) || [];
      const holiday = holidays.get(d);
      const classes = ['month__day',
        !d.startsWith(month) && 'month__day--other',
        d === today && 'month__day--today',
        i >= 5 && 'month__day--weekend',
        holiday && 'month__day--holiday',
        d === selected && 'month__day--selected'].filter(Boolean).join(' ');
      // „+ N další“ na místě posledního řádku akcí (pod buňkou je klikací den)
      if (hiddenCount[i]) {
        bars += `<span class="month__more" data-more-day="${addDays(weekStart, i)}" style="grid-column:${i + 1};grid-row:${MONTH_PILLS + 1}">`
          + `<span class="month__more-long">+ ${hiddenCount[i]} další</span><span class="month__more-short">+${hiddenCount[i]}</span></span>`;
      }
      const single = list.filter((e) => !e.recurring && !isMonthLine(e));
      const regular = list.filter((e) => e.recurring);
      // tečky (jen na mobilu): plné = jednorázové akce, obrysové = pravidelné
      // pravidelné akce na mobilu: plná kolečka vpravo od čísla dne (místo ikon);
      // kolik se jich vejde do šířky dne (a vedle „+N“ v rohu), dořeší fitRegularDots — zbytek ukáže „+N“
      // změněná otevírací doba = oranžový trojúhelníček jako první (ten zůstává vždy)
      const hoursDot = shownHoursChanges().has(d) ? '<i class="month__hours-dot"></i>' : '';
      const regularDots = regular.length || hoursDot
        ? `<span class="month__regular-dots">${hoursDot}${regular.map((e) => `<i style="--icon-color:${escapeHtml(sourcesById[e.source]?.color || '#888')}"></i>`).join('')}<small hidden></small></span>`
        : '';
      // počítač: ikony pravidelných akcí (nejvýš 3, se změnou otevírací doby 2 — „!“ je před nimi)
      const maxRegular = shownHoursChanges().has(d) ? 2 : 3;
      const regularMarks = regular.length
        ? `<span class="month__regular" title="${escapeHtml(`Pravidelné: ${[...new Set(regular.map((e) => e.title))].join(', ')}`)}">`
          + `${regular.slice(0, maxRegular).map(regularIcon).join('')}`
          + `${regular.length > maxRegular ? `<small>+${regular.length - maxRegular}</small>` : ''}</span>`
        : '';
      const label = `${formatDay(d, { weekday: 'long', day: 'numeric', month: 'long' })}: ${list.length} akcí`;
      cells += `<button type="button" class="${classes}" data-day="${d}" aria-label="${escapeHtml(label)}" style="grid-column:${i + 1}">
          <span class="month__day-head">
            <span class="month__day-number">${Number(d.slice(8))}</span>
            ${shownHoursChanges().has(d) ? `<span class="month__day-hours" title="${escapeHtml(`Změna otevírací doby:\n${hoursChangesText(d)}`)}">${ICON_INFO}</span>` : ''}
            ${regularMarks}${regularDots}
            ${holiday ? `<span class="month__day-holiday" title="${escapeHtml([holiday.join(' · '), window.OpeningHours?.bigShops(d, holiday)?.text].filter(Boolean).join('\n'))}">${escapeHtml(holiday.join(' · '))}</span>` : ''}
            ${!holiday && window.OpeningHours?.dayNotice(d) ? `<span class="month__day-holiday" title="${escapeHtml(window.OpeningHours.dayNotice(d).text)}">${escapeHtml(window.OpeningHours.dayNotice(d).label)}</span>` : ''}
          </span>
        </button>`;
    }
    weeksHtml += `<div class="month__week">${cells}${longLines}${bars}</div>`;
  }
  const weekdaysHtml = `<div class="month__weekdays">${weekdayNames.map((n, i) => `<div class="month__weekday${i >= 5 ? ' month__weekday--weekend' : ''}">${n}</div>`).join('')}</div>`;

  const title = formatDay(firstOfMonth, { month: 'long', year: 'numeric' });
  const slideClass = monthSlide ? ` month__grid--from-${monthSlide}` : '';
  monthSlide = null;
  // vykreslí se ve stavu, v jakém byl kalendář naposledy; změnu (s animací) dodělá syncCalendarCollapse
  return `
    <div class="month${renderedCollapsed ? ' month--collapsed' : ''}">
      <div class="month__nav">
        <h2>${escapeHtml(title)}</h2>
        <div class="month__nav-buttons">
          ${collapseButton(renderedCollapsed)}
          <button type="button" class="icon-button" data-action="prev-month" aria-label="Předchozí měsíc"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m14.5 6-6 6 6 6"/></svg></button>
          <button type="button" class="icon-button icon-button--text" data-action="this-month">Dnes</button>
          <button type="button" class="icon-button" data-action="next-month" aria-label="Další měsíc"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9.5 6 6 6-6 6"/></svg></button>
        </div>
      </div>
      <div class="month__body"><div class="month__body-inner">
        <div class="month__grid${slideClass}">${weekdaysHtml}${weeksHtml}</div>
      </div></div>
    </div>`;
}

let renderedCollapsed = false; // stav sbalení, ve kterém je kalendář právě na stránce

function collapseButton(collapsed) {
  const arrow = collapsed
    ? '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>'
    : '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 15 6-6 6 6"/></svg>';
  const calendar = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
  const label = collapsed ? 'Zobrazit kalendář' : 'Skrýt kalendář';
  return `<button type="button" class="icon-button icon-button--text month__toggle" data-action="toggle-calendar" aria-expanded="${!collapsed}" aria-label="${label}" title="${label}">`
    + `${calendar}${arrow}</button>`;
}

/** Sbalí / rozbalí mřížku měsíce podle stavu — přepnutím třídy na stránce, aby proběhla animace. */
function syncCalendarCollapse() {
  const month = document.querySelector('.month');
  if (!month || renderedCollapsed === state.calendarCollapsed) return;
  renderedCollapsed = state.calendarCollapsed;
  void month.offsetHeight; // čerstvě vložený kalendář: nejdřív spočítat výchozí stav, ať přechod proběhne
  month.classList.toggle('month--collapsed', renderedCollapsed);
  month.querySelector('.month__toggle').outerHTML = collapseButton(renderedCollapsed);
}

function shiftMonth(delta) {
  const [y, m] = (state.month || today.slice(0, 7)).split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1 + delta, 1));
  state.month = date.toISOString().slice(0, 7);
  resetListRange();
  monthSlide = delta > 0 ? 'next' : 'prev';
}

let monthSlide = null; // směr animace při přechodu na jiný měsíc

/** Seznam znovu od začátku (vybraný den, proběhlé a „další akce“ pryč). */
function resetListRange() {
  state.selectedDay = null;
  state.showPast = false;
  state.showRecent = false;
  state.extraMonths = 0;
}

/** Přejetí prstem po kalendáři doleva/doprava = další/předchozí měsíc. */
function setupMonthSwipe() {
  // mobil a počítač mají jiné rozložení „+N“ v měsíci → po změně šířky překreslit
  narrowScreen.addEventListener('change', () => { if (data) update({ keepHash: true }); });
  // otočení telefonu apod.: dny jsou širší / užší → znovu spočítat, kolik koleček se vejde
  let dotsFrame = 0;
  window.addEventListener('resize', () => { cancelAnimationFrame(dotsFrame); dotsFrame = requestAnimationFrame(fitRegularDots); });
  const view = document.getElementById('view');
  let start = null;
  view.addEventListener('touchstart', (ev) => {
    start = ev.target.closest('.month__grid') && ev.touches.length === 1
      ? { x: ev.touches[0].clientX, y: ev.touches[0].clientY, time: Date.now() }
      : null;
  }, { passive: true });
  view.addEventListener('touchend', (ev) => {
    if (!start) return;
    const dx = ev.changedTouches[0].clientX - start.x;
    const dy = ev.changedTouches[0].clientY - start.y;
    const quick = Date.now() - start.time < 800;
    start = null;
    // vodorovně, dost daleko a výrazně víc než svisle (svislé posouvání stránky nerušit)
    if (!quick || Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    shiftMonth(dx < 0 ? 1 : -1);
    update();
  });
}

// ---------- Stažení výběru jako .ics ----------

const isFilterActive = () => Boolean(state.sources || state.categories || state.villages || state.query || !state.regular);

/** Vybrané zdroje, kategorie a obce (bez popisků) — souhrn v záhlaví filtrů. */
function selectionParts() {
  const parts = [];
  if (state.sources) parts.push([...state.sources].map((id) => sourcesById[id]?.name || id).join(', '));
  if (state.categories) parts.push([...state.categories].map((id) => categoriesById[id]?.label || id).join(', '));
  if (state.villages) parts.push([...state.villages].join(', '));
  return parts;
}

/** Celý popis filtru (i hledání a pravidelné akce) — název exportovaného kalendáře. */
function filterDescription() {
  const parts = selectionParts();
  if (state.query) parts.push(`hledání: „${state.query}“`);
  if (!state.regular) parts.push('bez pravidelných');
  return parts.join(' · ');
}

const filteredUpcoming = () => data.events.filter((e) => matchesFilters(e) && e._last >= today);

function downloadFiltered() {
  const events = filteredUpcoming();
  const ics = window.IcsExport.buildIcs(events, {
    name: `${data.calendarName} (${filterDescription()})`, sourcesById, categoriesById,
  });
  window.IcsExport.downloadIcs('akce-ostopovice-vyber.ics', ics);
}

/** Jednorázové stažení jedné akce (u opakované jen tento termín) jako .ics. */
function downloadEvent(id) {
  const e = data.events.find((x) => x.id === id);
  if (!e) return;
  const ics = window.IcsExport.buildIcs([e], { name: data.calendarName, sourcesById, categoriesById });
  const slug = normalize(e.title).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'akce';
  window.IcsExport.downloadIcs(`${slug}-${e._first}.ics`, ics);
}

// ---------- Obecní akce nahoře (jen vložený kalendář, embed.html) ----------

const isEmbed = document.documentElement.classList.contains('embed');

/**
 * Nadcházející akce ze zdroje Obec — vždy všechny, bez ohledu na filtry. Bez skrytých
 * (oznámení o změně otevírací doby) a důležitých (svozy odpadu), řazené podle data.
 */
function renderMunicipal() {
  const box = document.getElementById('municipal');
  if (!box) return;
  const list = data.events
    .filter((e) => e.source === 'obec' && !e.hidden && !e.important && e._last >= today
      && !/otev[ií]rac[ií] dob/i.test(e.title))
    .sort((a, b) => a._first.localeCompare(b._first) || compareEvents(a, b));
  box.hidden = false;
  // odkaz na otevírací doby: js/embed.js ho přesměruje na stránku webu obce
  box.innerHTML = '<div class="municipal__head"><h2 class="list-heading">Obecní akce</h2>'
    + '<a class="municipal__hours" href="oteviraci-doby">Otevírací doby</a></div>' + (list.length
    ? list.map((e) => eventCard(e, e._first < today ? today : e._first, { withDate: true })).join('')
    : '<p class="empty municipal__empty">Obec teď nemá naplánované žádné akce.</p>');
}

// ---------- Nejbližší akce (úvodní stránka webu obce, embed-upcoming.html) ----------

const UPCOMING_MIN = 5;

/**
 * Všechny akce dnes a zítra; je-li jich méně než UPCOMING_MIN, doplní se další dny — vždy celé:
 * den, jehož akce by počet přesáhly, se už nepřidá (a ani žádný po něm). Jen když by seznam
 * zůstal úplně prázdný, ukáže se celý nejbližší den s akcemi.
 * Jen „důležitější“ akce: bez pravidelných (cvičení, bohoslužby, svozy odpadu), bez skrytých,
 * bez vyřazených z úvodu (#bezuvodu / admin) a ze Sokola jen zápasy mužů (ne přípravky a žáci). Dlouhodobá akce (výstava…) jen v den
 * začátku, jinak by měsíc zabírala místo.
 */
function upcomingSelection() {
  const tomorrow = addDays(today, 1);
  const candidates = data.events.filter((e) => !e.hidden && !e.upcomingHidden && !e.recurring && e._last >= today
    && sourcesById[e.source]?.display !== 'dayLabel'
    && !(e.source === 'sokol' && !/muži/i.test(e.title)));
  const shownDay = (e) => (e._first < today ? today : e._first);
  const byDay = (a, b) => shownDay(a).localeCompare(shownDay(b)) || compareEvents(a, b);
  const near = candidates.filter((e) => e._first <= tomorrow && (!e._long || e._first >= today)).sort(byDay);
  const later = candidates.filter((e) => e._first > tomorrow).sort(byDay);
  const picked = [...near];
  for (let i = 0; i < later.length;) {
    const day = shownDay(later[i]);
    let end = i;
    while (end < later.length && shownDay(later[end]) === day) end += 1;
    if (picked.length && picked.length + end - i > UPCOMING_MIN) break;
    picked.push(...later.slice(i, end));
    if (picked.length >= UPCOMING_MIN) break;
    i = end;
  }
  return picked.map((e) => ({ event: e, day: shownDay(e) }));
}

/**
 * Vybrané akce po dnech jako seznam pod kalendářem (Dnes/Zítra, datum, svátek, prodejny),
 * k tomu svozy odpadu (#dulezite) ve dnech seznamu, ale vždy aspoň dnes a zítra; svozy se
 * do počtu akcí nepočítají. Název akce vede do kalendáře na daný den.
 */
function renderUpcoming(box) {
  const list = upcomingSelection();
  const byDay = new Map();
  const addTo = (day, e) => {
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(e);
  };
  for (const { event, day } of list) addTo(day, event);
  const lastDay = [...byDay.keys(), addDays(today, 1)].sort().at(-1);
  for (const e of data.events) {
    if (!e.important || e.hidden || e._last < today || e._first > lastDay) continue;
    addTo(e._first < today ? today : e._first, e);
  }
  if (!byDay.size) {
    box.innerHTML = '<p class="empty municipal__empty">Teď nejsou naplánované žádné akce.</p>';
    return;
  }
  const holidays = holidayLabels();
  box.innerHTML = [...byDay.keys()].sort().map((day) => `<section class="day" id="day-${day}">${dayHeading(day, holidays)}`
    + `${dayEvents(byDay.get(day), day, { calendarLink: true })}</section>`).join('');
}

/** Stránka jen s nejbližšími akcemi: bez filtrů a měsíce, jen načíst data a vykreslit. */
async function initUpcoming(box) {
  try {
    const response = await fetch('data/events.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
  } catch (err) {
    box.innerHTML = `<p class="empty">Akce se nepodařilo načíst (${escapeHtml(err.message)}).</p>`;
    return;
  }
  sourcesById = Object.fromEntries(data.sources.map((s) => [s.id, s]));
  placesById = Object.fromEntries((data.places || []).map((p) => [p.id, p]));
  categoriesById = Object.fromEntries(data.categories.map((c) => [c.id, c]));
  data.events.forEach(prepareEvent);
  renderUpcoming(box);
  setupCardEvents(box);
  // stránka obce zůstává otevřená dlouho → po půlnoci přepočítat „dnes a zítra“
  setInterval(() => {
    const now = dayKey(new Date());
    if (now !== today) { today = now; renderUpcoming(box); }
  }, 60 * 1000);
}

// ---------- Hlavní vykreslení ----------

function update({ keepHash = false } = {}) {
  if (!keepHash) writeHash();
  renderFilters();
  const events = data.events.filter(matchesFilters);
  const holidays = holidayLabels();
  const upcomingAll = events.filter((e) => e._last >= today);
  const upcoming = upcomingAll.length; // i s pravidelnými (pro stažení výběru)
  const upcomingSingle = upcomingAll.filter((e) => !e.recurring).length;
  const regularCount = upcoming - upcomingSingle;
  const singleText = `${upcomingSingle} nadcházejících akcí`;
  const regularText = regularCount ? ` a ${regularCount} termínů pravidelných` : '';
  document.getElementById('result-count').textContent = singleText + regularText;
  // sbalený panel: počet akcí i v liště (rozbalený ho má pod hledáním); na mobilu jen jednorázové
  const toggleCount = document.getElementById('filters-count');
  if (toggleCount) {
    toggleCount.innerHTML = `${escapeHtml(singleText)}<span class="filters__toggle-count-regular">${escapeHtml(regularText)}</span>`;
  }
  const downloadButton = document.getElementById('download-filtered');
  downloadButton.hidden = !CUSTOM_ICS_ENABLED || !isFilterActive() || !upcoming;
  refreshSubscribePanel?.();
  renderFiltersSummary();
  renderMunicipal();
  document.getElementById('view').innerHTML = renderMonth(events, holidays)
    + `<div class="event-list">${renderList(events, holidays)}</div>`;
  syncCalendarCollapse();
  fitRegularDots();
  // bublina zůstává jen u akce ve vybraném dni (klepnutí na pruh na mobilu den zároveň vybere)
  const tipEvent = data.events.find((e) => e.id === tipEventId);
  if (!state.selectedDay || !tipEvent || tipEvent._first > state.selectedDay || tipEvent._last < state.selectedDay) hideEventTooltip();
}

/**
 * Mobil: kolečka pravidelných akcí, která se nevejdou do šířky dne (nebo by se překrývala
 * s „+N“ jednorázových akcí v rohu), skrýt a místo nich ukázat šedé „+N“.
 * Trojúhelníček změny otevírací doby je první a zůstává vždy.
 */
function fitRegularDots() {
  for (const box of document.querySelectorAll('.month__regular-dots')) {
    box.querySelectorAll('i').forEach((dot) => { dot.hidden = false; });
    const rest = box.querySelector('small');
    rest.hidden = true;
    if (!narrowScreen.matches) continue;
    const cell = box.closest('.month__day');
    // až ke kraji dne (nejvýš 1 px do rámečku vybraného dne)
    let limit = cell.getBoundingClientRect().right - 1;
    const more = document.querySelector(`.month__more[data-more-day="${cell.dataset.day}"]`);
    if (more) limit = Math.min(limit, (more.querySelector('.month__more-short') || more).getBoundingClientRect().left - 2);
    const dots = [...box.querySelectorAll('i:not(.month__hours-dot)')];
    const last = () => (rest.hidden ? box.lastElementChild.previousElementSibling : rest);
    let hidden = 0;
    while (dots.length && last().getBoundingClientRect().right > limit) {
      dots.pop().hidden = true;
      hidden += 1;
      rest.textContent = `+${hidden}`;
      rest.hidden = false;
    }
  }
}

/**
 * Čas aktualizace a stav zdrojů jsou v data/status.json (mění se každým během, proto ne
 * v events.json) → doplnit do dat; bez něj (starší nasazení) zůstanou hodnoty z events.json.
 */
async function withStatus(events, url) {
  const status = await fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!status) return events;
  const byId = Object.fromEntries((status.sources || []).map((s) => [s.id, s]));
  return {
    ...events,
    generatedAt: status.generatedAt,
    sources: events.sources.map((s) => ({ ...s, ...byId[s.id] })),
  };
}

// Krátký výpadek zdroje návštěvníky neruší (data jsou pár hodin stará, ale platná);
// upozornění až když se zdroj nepodařilo načíst déle než STALE_HOURS.
const STALE_HOURS = 24;

function renderStatus() {
  const staleBefore = Date.now() - STALE_HOURS * 3600e3;
  const failed = data.sources.filter((s) => s.ok === false && (!s.lastSuccess || Date.parse(s.lastSuccess) < staleBefore));
  const box = document.getElementById('status');
  if (!failed.length) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = failed.map((s) => {
    const since = s.lastSuccess ? ` Zobrazujeme data z ${new Date(s.lastSuccess).toLocaleString('cs-CZ', { timeZone: TIME_ZONE })}.` : '';
    return `<div>Zdroj <strong>${escapeHtml(s.name)}</strong> se při poslední aktualizaci nepodařilo načíst.${since}</div>`;
  }).join('');
}

/** Odkazy na weby zdrojů v textu (embed.html, data-source-link = id zdroje nebo doplňkového zdroje). */
function renderSourceLinks() {
  const links = Object.fromEntries([...data.sources, ...data.sources.flatMap((s) => s.feeds || [])]
    .filter((s) => s.link).map((s) => [s.id, s.link]));
  for (const a of document.querySelectorAll('[data-source-link]')) {
    const link = links[a.dataset.sourceLink];
    if (link) { a.href = link; a.rel = 'noopener'; }
  }
}

function renderFooter() {
  renderSourceLinks();
  if (!document.getElementById('generated-at')) return; // vložený kalendář (embed.html) je bez patičky
  document.getElementById('generated-at').textContent = new Date(data.generatedAt)
    .toLocaleString('cs-CZ', { timeZone: TIME_ZONE, day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  // svátky se nevypisují; vlastní Google kalendáře souhrnně jednou položkou, jejich doplňkové zdroje (farnost) zvlášť
  const credit = (name, icon, link) => {
    const label = link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(name)}</a>` : escapeHtml(name);
    return `<span class="site-footer__source">${icon ? sourceIcon({ icon }, true) : ''}${label}</span>`;
  };
  const sources = data.sources.filter((s) => s.display !== 'dayLabel');
  const google = sources.filter((s) => s.type === 'ical');
  const items = [
    ...sources.filter((s) => s.type !== 'ical').map((s) => credit(s.fullName || s.name, s.icon, s.link)),
    ...sources.flatMap((s) => s.feeds || []).map((f) => credit(f.fullName, f.icon, f.link)),
    ...(google.length ? [credit('Google kalendáře', google[0].icon, null)] : []),
  ];
  document.getElementById('source-links').innerHTML = items.join(', ');
}

/**
 * Vlastní výběr do kalendáře (stažení .ics podle filtru) je zatím vypnutý: statický web
 * neumí odběr libovolné kombinace, jen jednorázový import. Vrátí se s dynamickým odběrem
 * (Cloudflare Worker nebo služba na NASu).
 */
const CUSTOM_ICS_ENABLED = false;

/**
 * Odkazy na stažení / odběr kalendáře (Importovat kalendář v panelu filtrů, ikonka u akce)
 * jsou dočasně skryté; true je vrátí.
 */
const ICS_LINKS_ENABLED = false;

// Odběr jde přes náš server (api-server na NASu), který soubor jen přepošle z webu:
// GitHub Pages nemá logy, takže jinak nejde zjistit, kolik zařízení kalendář odebírá.
// Stará adresa data/akce.ics dál funguje (dřívější odběratelé).
const ICS_URL = 'https://api.craz.cz/ostopovice-events/ics/akce.ics';

/** Panel kalendáře: odběr všech akcí, nebo jednorázové stažení podle filtru. */
let refreshSubscribePanel = null;

function setupSubscribe() {
  const link = document.getElementById('subscribe-link');
  if (!ICS_LINKS_ENABLED) { link.hidden = true; return; }
  let panel = null;
  link.addEventListener('click', (ev) => {
    ev.preventDefault();
    if (panel) { panel.remove(); panel = null; refreshSubscribePanel = null; return; }
    panel = document.getElementById('subscribe-help').content.firstElementChild.cloneNode(true);

    const allUrl = ICS_URL;
    panel.querySelector('[data-custom-ics]').hidden = !CUSTOM_ICS_ENABLED;
    panel.querySelector('[data-subscribe-all]').href = allUrl.replace(/^https?:/, 'webcal:');

    refreshSubscribePanel = () => {
      if (!panel) return;
      const text = panel.querySelector('.subscribe-help__filter-text');
      const button = panel.querySelector('[data-download-filtered]');
      if (!isFilterActive()) {
        text.textContent = 'zatím není nic vybráno.';
        button.disabled = true;
        return;
      }
      const count = filteredUpcoming().length;
      text.textContent = `${filterDescription()} (${count} nadcházejících akcí)`;
      button.disabled = !count;
    };
    refreshSubscribePanel();

    panel.addEventListener('click', async (e) => {
      if (e.target.closest('[data-download-filtered]')) { downloadFiltered(); return; }
      const button = e.target.closest('[data-copy-all]');
      if (!button) return;
      try {
        await navigator.clipboard.writeText(allUrl);
        button.textContent = 'Zkopírováno ✓';
      } catch {
        window.prompt('Zkopírujte adresu kalendáře:', allUrl);
      }
    });
    document.querySelector('.filters__tools').after(panel);
  });
}

// ---------- Bublina nad akcí v měsíci ----------

function tooltipTime(e) {
  if (e.allDay) {
    return e._first === e._last ? '' : `${formatShortDate(e._first)} – ${formatShortDate(e._last)}`;
  }
  const start = new Date(e.start);
  const end = new Date(e.end || e.start);
  const from = timeFormatter.format(start);
  if (e._first !== e._last) return `${formatShortDate(e._first)} ${from} – ${formatShortDate(e._last)} ${timeFormatter.format(end)}`;
  return end > start ? `${from} – ${timeFormatter.format(end)}` : from;
}

function setupEventTooltip() {
  const tip = document.createElement('div');
  tip.className = 'event-tooltip';
  tip.hidden = true;
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);
  const view = document.getElementById('view');

  const show = (pill) => {
    tipEventId = pill.dataset.eventId;
    const e = data?.events.find((x) => x.id === pill.dataset.eventId);
    if (!e) return;
    const source = eventSource(e, { name: e.source });
    const time = [escapeHtml(tooltipTime(e)), e.cancelled && '<strong>zrušeno</strong>'].filter(Boolean).join(' · ');
    tip.innerHTML = `
      ${time ? `<div class="event-tooltip__time">${time}</div>` : ''}
      <div class="event-tooltip__title">${escapeHtml(e.title)}</div>
      <div class="event-tooltip__source">${source.icon ? sourceIcon(source, true) : ''}${escapeHtml(source.name)}</div>
      ${e.location ? `<div class="event-tooltip__location">${ICON_PIN}${escapeHtml(e.location)}</div>` : ''}
      ${e.note ? `<div class="event-tooltip__note">${escapeHtml(e.note)}</div>` : ''}`;
    tip.hidden = false;
    // nad pruhem, případně pod ním; vždy uvnitř okna
    const r = pill.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    let top = r.top - t.height - 8;
    if (top < 8) top = r.bottom + 8;
    const left = Math.min(Math.max(8, r.left), window.innerWidth - t.width - 8);
    tip.style.top = `${top + window.scrollY}px`;
    tip.style.left = `${left + window.scrollX}px`;
  };
  // jen v plném kalendáři (počítač, tablet); v kompaktním na mobilu bublina na malých pruzích překáží
  view.addEventListener('mouseover', (ev) => {
    const pill = ev.target.closest('.month__pill');
    if (pill && !narrowScreen.matches) show(pill);
  });
  view.addEventListener('mouseout', (ev) => {
    if (ev.target.closest('.month__pill') && !ev.relatedTarget?.closest?.('.month__pill')) tip.hidden = true;
  });
  window.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });
  // dotyk / klik kamkoli mimo akci bublinu skryje
  document.addEventListener('pointerdown', (ev) => {
    if (!ev.target.closest?.('.month__pill')) tip.hidden = true;
  });
  narrowScreen.addEventListener('change', () => { tip.hidden = true; });
  hideEventTooltip = () => { tip.hidden = true; };
}

let tipEventId = null; // akce, ke které je bublina (po překreslení měsíce už pruh na stránce není)
let hideEventTooltip = () => {};

/** Nadpis na víc řádků → přepínač režimu se přesune z úrovně nadpisu k podnadpisu. */
function setupHeaderFit() {
  const header = document.querySelector('.site-header');
  if (!header) return; // embed.html
  const title = header.querySelector('h1');
  const fit = () => {
    header.classList.remove('site-header--stacked');
    const lineHeight = parseFloat(getComputedStyle(title).lineHeight);
    if (title.getBoundingClientRect().height > lineHeight * 1.5) header.classList.add('site-header--stacked');
  };
  fit();
  let width = 0;
  new ResizeObserver(([entry]) => {
    if (Math.round(entry.contentRect.width) === width) return; // reaguje jen na šířku
    width = Math.round(entry.contentRect.width);
    requestAnimationFrame(fit);
  }).observe(header);
}

/**
 * Panel s hledáním a filtry jde sbalit (na mobilu je sbalený výchozí, ať kalendář nezabere
 * celou obrazovku). Ve sbaleném stavu je v záhlaví panelu souhrn aktivních filtrů.
 */
function setupFiltersToggle() {
  const filters = document.querySelector('.filters');
  const button = document.getElementById('filters-toggle');
  const set = (collapsed) => {
    filters.classList.toggle('filters--collapsed', collapsed);
    button.setAttribute('aria-expanded', String(!collapsed));
    if (!collapsed) requestAnimationFrame(fitFilters);
  };
  // vložený kalendář: filtry výchozí sbalené (i na počítači), rozbalí je návštěvník
  set(isEmbed || narrowScreen.matches);
  button.addEventListener('click', () => set(!filters.classList.contains('filters--collapsed')));
  if (isEmbed) return;
  // změna šířky okna (roztažení, otočení tabletu): na šířku počítače rozbalit, na mobil sbalit
  narrowScreen.addEventListener('change', () => set(narrowScreen.matches));
}

/** Souhrn v záhlaví panelu filtrů: co je vybráno (vidět hlavně ve sbaleném stavu). */
function renderFiltersSummary() {
  // hledaný text a „Pravidelné“ jsou vidět přímo v panelu, souhrn ukazuje jen výběr
  document.getElementById('filters-summary').textContent = selectionParts().join(' · ');
}

function setupThemeToggle() {
  const button = document.getElementById('theme-toggle');
  if (!button) return; // embed.html
  const sync = () => button.setAttribute('aria-pressed', String(document.documentElement.getAttribute('data-theme') === 'dark'));
  sync();
  button.addEventListener('click', () => { window.toggleTheme(); sync(); });
}

function setupEvents() {
  let searchTimer;
  // vlastní křížek místo prohlížečového (ten je vidět jen při najetí myší / v Chrome)
  document.getElementById('search-clear').addEventListener('click', () => {
    const search = document.getElementById('search');
    search.value = '';
    search.dispatchEvent(new Event('input'));
    search.focus();
  });
  document.getElementById('search').addEventListener('input', (ev) => {
    document.getElementById('search-clear').hidden = !ev.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const query = ev.target.value.trim();
      // při hledání kalendář překáží → sbalit; po smazání hledání vrátit, pokud ho sbalilo hledání
      if (query && !state.query && !state.calendarCollapsed) {
        state.calendarCollapsed = true;
        state.collapsedBySearch = true;
      } else if (!query && state.collapsedBySearch) {
        state.calendarCollapsed = false;
        state.collapsedBySearch = false;
      }
      // hledání v jednom vybraném dni nedává smysl → začátek i konec hledání vrací seznam do výchozího
      // stavu (bez vybraného dne, proběhlých, nedávno přidaných a dalších měsíců)
      if (Boolean(query) !== Boolean(state.query)) resetListRange();
      state.query = query;
      update();
    }, 150);
  });

  document.getElementById('download-filtered').addEventListener('click', downloadFiltered);

  document.querySelector('.filters').addEventListener('change', (ev) => {
    if (!ev.target.classList.contains('regular-input')) return;
    state.regular = ev.target.checked;
    update();
  });

  document.getElementById('reset-filters').addEventListener('click', () => {
    state.sources = null;
    state.categories = null;
    state.villages = null;
    state.regular = true;
    state.query = '';
    if (state.collapsedBySearch) {
      state.calendarCollapsed = false;
      state.collapsedBySearch = false;
    }
    update();
  });

  // obrázek, který se nenačte (smazaný na webu zdroje, překlep v #img:), náhled schová
  document.getElementById('view').addEventListener('error', (ev) => {
    if (ev.target.matches?.('.event__image img')) dropThumb(ev.target);
  }, true);
  document.getElementById('view').addEventListener('load', (ev) => {
    if (ev.target.matches?.('.event__image img')) fitThumb(ev.target);
  }, true);

  // obecní akce v embedu (mimo #view): stažení do kalendáře a obrázek jako v seznamu
  const municipal = document.getElementById('municipal');
  if (municipal) setupCardEvents(municipal);

  document.getElementById('view').addEventListener('click', (ev) => {
    const icsButton = ev.target.closest('[data-ics-event]');
    if (icsButton) { downloadEvent(icsButton.dataset.icsEvent); return; }
    const imageButton = ev.target.closest('[data-image]');
    if (imageButton) { openImage(imageButton.dataset.image, imageButton.dataset.imageTitle, imageButton.querySelector('img')); return; }
    const action = ev.target.closest('[data-action]')?.dataset.action;
    // pruh akce leží nad buňkami dnů → vybrat den, na který se kliklo
    const dayButton = ev.target.closest('[data-day]') || (ev.target.closest('.month__pill')
      && document.elementsFromPoint(ev.clientX, ev.clientY).find((el) => el.matches('.month__day')));
    if (action === 'past') {
      state.showPast = !state.showPast;
      update({ keepHash: true });
    } else if (action === 'recent') {
      state.showRecent = !state.showRecent;
      update({ keepHash: true });
    } else if (action === 'later') {
      state.extraMonths += 1;
      update({ keepHash: true });
    } else if (action === 'toggle-calendar') {
      state.calendarCollapsed = !state.calendarCollapsed;
      state.collapsedBySearch = false;
      syncCalendarCollapse();
    } else if (action === 'all-later') {
      state.extraMonths = Infinity;
      update({ keepHash: true });
    } else if (action === 'prev-month' || action === 'next-month') {
      shiftMonth(action === 'prev-month' ? -1 : 1);
      update();
    } else if (action === 'this-month') {
      state.month = null;
      resetListRange();
      update();
    } else if (action === 'clear-day') {
      state.selectedDay = null;
      update({ keepHash: true });
    } else if (dayButton) {
      // vybraný den = seznam jen s tímto dnem; druhý klik = zpět na celý seznam
      state.selectedDay = state.selectedDay === dayButton.dataset.day ? null : dayButton.dataset.day;
      update({ keepHash: true });
    }
  });

  window.addEventListener('hashchange', () => { if (readHash()) writeHash(); update({ keepHash: true }); });
}

/**
 * Počítadlo návštěv (projekt hit-counter na NASu, report v nas-stats): jeden požadavek
 * při otevření s cestou stránky a tím, odkud návštěvník přišel. Bez cookies; jen na ostrém webu.
 */
/** Karty mimo #view (obecní / nejbližší akce): obrázek, jeho náhled a stažení do kalendáře jako v seznamu. */
function setupCardEvents(box) {
  box.addEventListener('error', (ev) => {
    if (ev.target.matches?.('.event__image img')) dropThumb(ev.target);
  }, true);
  box.addEventListener('load', (ev) => {
    if (ev.target.matches?.('.event__image img')) fitThumb(ev.target);
  }, true);
  box.addEventListener('click', (ev) => {
    const icsButton = ev.target.closest('[data-ics-event]');
    if (icsButton) { downloadEvent(icsButton.dataset.icsEvent); return; }
    const imageButton = ev.target.closest('[data-image]');
    if (imageButton) openImage(imageButton.dataset.image, imageButton.dataset.imageTitle, imageButton.querySelector('img'));
  });
}

function countVisit() {
  if (location.hostname !== 'kalendar.prolidiostopovice.cz') return;
  const url = new URL('https://stats.craz.cz/hit/ostopovice-events');
  url.searchParams.set('p', location.pathname + location.hash);
  if (document.referrer) url.searchParams.set('r', document.referrer);
  fetch(url, { mode: 'no-cors', keepalive: true, credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => {});
}

const PEEK_DELAY_MS = 150;

/**
 * Najetí myší na náhled plakátu: náhled se „roztáhne“ na celý obrázek ve stejném měřítku —
 * přesně na svém místě ukáže i to, co ořízl (u plakátu na výšku vršek a spodek, u širokého boky).
 * Klik na roztažený náhled otevře obrázek přes stránku jako dosud. Jen myš: rozhoduje typ ukazatele
 * u každého najetí (pointerType), ne media query — notebook s dotykovou obrazovkou hlásí jako hlavní
 * ovládání dotyk (hover: none), i když se ovládá myší nebo touchpadem.
 */
function setupThumbPeek() {
  let peek = null;
  let owner = null; // náhled, ke kterému roztažení patří
  let timer = null;
  let overflow = 0; // o kolik zvětšenina v embedu přesahuje dole rámeček (embed.js → rodič ho prodlouží)
  const setOverflow = (px) => {
    if (px === overflow || window.parent === window) return;
    overflow = px;
    document.dispatchEvent(new CustomEvent('embed:overflow', { detail: px }));
  };
  const hide = () => {
    clearTimeout(timer);
    peek?.remove();
    peek = owner = null;
    setOverflow(0);
  };
  const show = (button) => {
    const thumb = button.querySelector('img');
    if (!thumb?.complete || !thumb.naturalWidth) return;
    // obrázek v náhledu je celý (jen oříznutý rámečkem, viz CSS .event__image img) → jeho poloha
    // a velikost jsou přesně roztažený náhled, 1:1 s tím, co je vidět
    const r = thumb.getBoundingClientRect();
    // nic oříznuté není (client* = vnitřek náhledu bez rámečku)
    if (r.width - button.clientWidth < 2 && r.height - button.clientHeight < 2) return;
    peek = document.createElement('div');
    peek.className = 'thumb-peek';
    // přesně na místě obrázku v náhledu (1:1); co přesáhne okno (v embedu rámeček), se nezobrazí
    peek.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border-radius:${getComputedStyle(button).borderRadius}`;
    const img = document.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.src = thumb.src;
    peek.append(img);
    peek.addEventListener('click', () => { const b = owner; hide(); b?.click(); });
    document.body.append(peek);
    owner = button;
    setOverflow(Math.max(0, Math.ceil(r.bottom - innerHeight)));
  };
  const inside = (node) => Boolean(node && ((owner && owner.contains(node)) || (peek && peek.contains(node))));
  document.addEventListener('pointerover', (ev) => {
    if (ev.pointerType !== 'mouse' || inside(ev.target)) return;
    const button = ev.target.closest?.('.event__image');
    hide();
    if (button) timer = setTimeout(() => show(button), PEEK_DELAY_MS);
  });
  document.addEventListener('pointerout', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    if (!ev.relatedTarget || !inside(ev.relatedTarget) && !ev.relatedTarget.closest?.('.event__image')) hide();
  });
  for (const type of ['scroll', 'keydown']) document.addEventListener(type, hide, true);
}

async function init() {
  countVisit();
  setupThumbPeek();
  today = dayKey(new Date());
  const upcoming = document.getElementById('upcoming');
  if (upcoming) { initUpcoming(upcoming); return; }
  if (readHash()) writeHash(); // vybraný den z odkazu: v adrese už #d= nenechávat
  if (state.query) state.calendarCollapsed = state.collapsedBySearch = true; // odkaz s hledáním
  setupEvents();
  setupSubscribe();
  setupThemeToggle();
  setupHeaderFit();
  setupFiltersToggle();
  setupEventTooltip();
  setupMonthSwipe();
  // přepočet zhuštění filtrů při změně šířky (okno, posuvník, otočení telefonu)
  let fitFrame = 0;
  let fitWidth = 0;
  new ResizeObserver(([entry]) => {
    const width = Math.round(entry.contentRect.width);
    if (width === fitWidth) return; // změna výšky (např. nadpisy nad štítky) nic nemění
    fitWidth = width;
    cancelAnimationFrame(fitFrame);
    fitFrame = requestAnimationFrame(fitFilters);
  }).observe(document.querySelector('.filters'));
  // změny otevírací doby: když se nenačtou, kalendář funguje i bez nich
  const hoursLoaded = loadHoursChanges().catch(() => {});
  try {
    const response = await fetch('data/events.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await withStatus(await response.json(), 'data/status.json');
  } catch (err) {
    document.getElementById('view').innerHTML = `<p class="empty">Akce se nepodařilo načíst (${escapeHtml(err.message)}).</p>`;
    return;
  }
  await hoursLoaded;
  sourcesById = Object.fromEntries(data.sources.map((s) => [s.id, s]));
  placesById = Object.fromEntries((data.places || []).map((p) => [p.id, p]));
  categoriesById = Object.fromEntries(data.categories.map((c) => [c.id, c]));
  data.events.forEach(prepareEvent);
  renderStatus();
  renderFooter();
  update({ keepHash: true });
}

init();
