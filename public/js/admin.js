'use strict';

// Správa akcí: úpravy se ukládají do config/overrides.json v repozitáři přes náš server
// api.craz.cz (projekt api-server): editor se přihlásí heslem, server zapíše soubor pod
// GitHub App s editorem jako autorem a k úpravě připíše editedBy/editedAt.
// Přegenerování webu (GitHub Action) spouští tlačítko, scripts/collect.js úpravy aplikuje.
//
// overrides.json:
//   series["zdroj|Původní název"] — všechny termíny akce (i budoucí)
//   events["id"]                  — jeden termín (má přednost)

const REPO = 'RJanata/ostopovice-events';
const BRANCH = 'main';
const OVERRIDES_PATH = 'config/overrides.json';
// při vývoji (stránka z localhostu) jde server přepnout: admin.html?api=http://localhost:3999/ostopovice-events
const API = (location.hostname === 'localhost' && new URLSearchParams(location.search).get('api'))
  || 'https://api.craz.cz/ostopovice-events';
const SESSION_KEY = 'adminSession';
const OLD_TOKEN_KEY = 'adminGithubToken'; // dřívější přístup osobním GitHub tokenem — při startu se smaže
const TIME_ZONE = 'Europe/Prague';

let data = null;
let sourcesById = {};
let placesById = {}; // podniky s ikonou u akcí (events.json → places)
let categories = [];
let overrides = { series: {}, events: {} };
let overridesSha = null;
let editingId = null;
let editor = null; // přihlášený editor { id, firstName, name }

const $ = (id) => document.getElementById(id);

// karta akce v editoru se kreslí stejně jako na webu (js/event-card.js); data čte až při vykreslení
let categoriesById = {};
window.EventCard.configure({
  get sourcesById() { return sourcesById; },
  get placesById() { return placesById; },
  get categoriesById() { return categoriesById; },
  get today() { return dayKey(new Date()); },
  isEmbed: false,
  icsLinks: false,
});

// ---------- Pomocné ----------

// ikona místa: klasický „pin“ (obrácená kapka) místo emoji 📍
const ICON_PIN = '<svg class="pin-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M12 21.5s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function normalize(text) {
  return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const dayKey = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

/** when = { start, end, allDay } ve formátu events.json */
function formatWhen(when) {
  if (when.allDay) {
    const [y, m, d] = when.start.split('-').map(Number);
    const text = `${d}. ${m}. ${y}`;
    return when.end && when.end !== when.start ? `${text} – ${when.end.split('-').map(Number).reverse().join('. ')}` : text;
  }
  return new Date(when.start).toLocaleString('cs-CZ', {
    timeZone: TIME_ZONE, day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function lastDay(when) {
  if (when.allDay) return when.end || when.start;
  return dayKey(new Date(when.end || when.start));
}

/** ISO okamžik → pražské { date: 'YYYY-MM-DD', time: 'HH:MM' } */
function toPragueParts(iso) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** Pražský místní čas → ISO v UTC (správně i přes přechod letního času). */
function fromPragueParts(date, time) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (ms) => {
    const p = toPragueParts(new Date(ms).toISOString());
    const [py, pmo, pd] = p.date.split('-').map(Number);
    const [ph, pmi] = p.time.split(':').map(Number);
    return Date.UTC(py, pmo - 1, pd, ph, pmi) - ms;
  };
  let result = guess - offsetAt(guess);
  result = guess - offsetAt(result);
  return new Date(result).toISOString();
}

function setMessage(element, text, kind = '') {
  element.textContent = text;
  element.className = `admin-status${kind ? ` is-${kind}` : ''}`;
}

// ---------- Server (api.craz.cz) ----------

function getSession() {
  try { return localStorage.getItem(SESSION_KEY) || ''; } catch { return ''; }
}

function setSession(token) {
  try {
    if (token) localStorage.setItem(SESSION_KEY, token);
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* soukromý režim apod. */ }
}

/** Volání serveru; vrací JSON, chyby vyhazuje s českou zprávou ze serveru. Blob (obrázek) jde jak je. */
async function api(path, { method = 'GET', body } = {}) {
  const session = getSession();
  const isBlob = body instanceof Blob;
  let response;
  try {
    response = await fetch(`${API}${path}`, {
      method,
      headers: {
        ...(session ? { Authorization: `Bearer ${session}` } : {}),
        ...(body ? { 'Content-Type': isBlob ? body.type : 'application/json' } : {}),
      },
      body: body ? (isBlob ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    throw new Error('Server správy (api.craz.cz) neodpovídá.');
  }
  const result = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== '/login') {
    setSession('');
    showEditor(null);
  }
  if (!response.ok) throw Object.assign(new Error(result.error || `Server: HTTP ${response.status}`), { status: response.status });
  return result;
}

const UPLOAD_MAX_SIDE = 2000;
const UPLOAD_QUALITY = 0.85;
const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Obrázek k nahrání: zmenšený na nejvýš UPLOAD_MAX_SIDE px (delší strana) a uložený jako WebP
 * (prohlížeč bez WebP → JPEG). Malý obrázek v podporovaném formátu jde beze změny, je-li menší.
 */
async function prepareUpload(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bitmap) throw new Error('Soubor se nepodařilo načíst jako obrázek (podporované jsou JPEG, PNG a WebP).');
  const scale = Math.min(1, UPLOAD_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // průhledné PNG → bílé pozadí (JPEG průhlednost nemá)
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type) => new Promise((resolve) => canvas.toBlob(resolve, type, UPLOAD_QUALITY));
  let blob = await encode('image/webp');
  if (!blob || blob.type !== 'image/webp') blob = await encode('image/jpeg');
  if (!blob) throw new Error('Obrázek se nepodařilo převést.');
  if (scale === 1 && UPLOAD_TYPES.includes(file.type) && file.size <= blob.size) return file;
  return blob;
}

function decodeBase64(b64) {
  const binary = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(binary, (ch) => ch.charCodeAt(0)));
}

/** Úpravy: přihlášený je čte přes server, nepřihlášený jen pro prohlížení z veřejného repozitáře. */
async function loadOverrides() {
  if (editor) {
    const result = await api('/overrides');
    overrides = result.overrides;
    overridesSha = result.sha;
    return;
  }
  const response = await fetch(`https://api.github.com/repos/${REPO}/contents/${OVERRIDES_PATH}?ref=${BRANCH}`);
  if (response.status === 404) {
    overrides = { series: {}, events: {} };
    return;
  }
  if (!response.ok) throw new Error(`GitHub: HTTP ${response.status}`);
  const parsed = JSON.parse(decodeBase64((await response.json()).content));
  overrides = { series: parsed.series || {}, events: parsed.events || {} };
}

async function saveOverrides(next, message) {
  if (!editor) throw new Error('Nejdřív se přihlaste (nahoře).');
  try {
    const result = await api('/overrides', { method: 'PUT', body: { overrides: next, sha: overridesSha, message } });
    overrides = result.overrides;
    overridesSha = result.sha;
  } catch (err) {
    if (err.status === 409) {
      await loadOverrides();
      throw new Error('Soubor mezitím změnil někdo jiný. Úpravy jsem znovu načetl, zkuste uložit ještě jednou.');
    }
    throw err;
  }
}

/**
 * Kolik úprav ještě není na webu: commity do overrides.json novější než poslední vygenerování dat.
 * Počítá se z GitHubu, takže to platí i po zavření prohlížeče nebo na jiném počítači.
 */
async function countUnpublishedChanges() {
  if (!editor) return 0;
  return (await api(`/pending?since=${encodeURIComponent(data.generatedAt)}`)).count;
}

let pendingCount = 0; // úpravy, které ještě nejsou na webu

async function updateRegenerateButton() {
  const button = $('regenerate');
  let count = 0;
  try {
    count = await countUnpublishedChanges();
  } catch {
    // bez spojení se serverem tlačítko jen nezvýrazníme
  }
  button.classList.toggle('button--alert', count > 0);
  button.textContent = count > 0
    ? `Přegenerovat web (${count} ${count === 1 ? 'úprava čeká' : count < 5 ? 'úpravy čekají' : 'úprav čeká'})`
    : 'Přegenerovat web';
  $('discard-changes').hidden = !(count > 0 && editor);
  pendingCount = count;
}

/** Zahodí úpravy, které ještě nejsou na webu: overrides.json zpět do stavu, ze kterého je web vygenerovaný. */
async function discardChanges() {
  const msg = $('admin-message');
  const what = `${pendingCount} ${pendingCount === 1 ? 'neuplatněnou úpravu' : pendingCount < 5 ? 'neuplatněné úpravy' : 'neuplatněných úprav'}`;
  if (!window.confirm(`Zahodit ${what}? Úpravy se vrátí do stavu, který je teď na webu.`)) return;
  setMessage(msg, 'Zahazuji změny…');
  try {
    const result = await api('/discard', { method: 'POST', body: { since: data.generatedAt, sha: overridesSha } });
    overrides = result.overrides;
    overridesSha = result.sha;
    editingId = null;
    setMessage(msg, 'Změny jsou zahozené, úpravy odpovídají webu.', 'ok');
  } catch (err) {
    if (err.status === 409) await loadOverrides().catch(() => {});
    setMessage(msg, err.message, 'error');
  }
  renderList();
  updateRegenerateButton();
}

/** Ikona kategorie jako na hlavní stránce (jednobarevné SVG jako maska). */
function categoryIcon(category) {
  if (!category.icon) return '';
  const url = new URL(`icons/categories/${category.icon}`, document.baseURI).href;
  return `<span class="cat-icon" style="--icon:url('${escapeHtml(url)}')"></span>`;
}

// ---------- Model akce ----------

const baseTitle = (e) => e.originalTitle || e.title;
const baseLocation = (e) => ('originalLocation' in e ? e.originalLocation : e.location) || '';
// Podrobnosti (popis) ze zdroje
// poznámka z Google kalendáře (#note: v popisu)
const baseNote = (e) => e.sourceNote || '';
const baseDescription = (e) => ('originalDescription' in e ? e.originalDescription : e.description) || '';
// obrázek ze zdroje: ze stránky akce (obec, knihovna) nebo z popisu v Google kalendáři (#img:)
const baseImage = (e) => ('originalImage' in e ? e.originalImage : e.image) || '';
// odkaz na akci ze zdroje: stránka akce (obec, knihovna…) nebo z popisu v Google kalendáři (#link:)
const baseUrl = (e) => ('originalUrl' in e ? e.originalUrl : e.url) || '';
// podnik (Šenk, Vechtrovna…) u neoficiální akce: automaticky podle místa / názvu, '' = žádný
const basePlace = (e) => ('originalPlace' in e ? e.originalPlace : e.place) || '';
// zdroj akce: původní (Nezařazené / Připravované), i když ji admin nebo #source: přesunul pod jiný
const baseSource = (e) => e.originalSource || e.source;
const officialSource = (id) => sourcesById[id] && !sourcesById[id].unofficial && sourcesById[id].display !== 'dayLabel';
// zdroj bez ruční úpravy: z #source: v popisu (je-li platný), jinak původní
function autoSource(e) {
  const bare = (id) => String(id).replace(/-/g, '');
  const tagged = e.sourceTag && Object.keys(sourcesById).find((id) => officialSource(id) && bare(id) === bare(e.sourceTag));
  return tagged || baseSource(e);
}
const seriesKey = (e) => `${baseSource(e)}|${baseTitle(e)}`;
const pick = (obj, key, originalKey) => (originalKey in obj ? obj[originalKey] : obj[key]);
const baseWhen = (e) => ({
  start: pick(e, 'start', 'originalStart'),
  end: pick(e, 'end', 'originalEnd'),
  allDay: pick(e, 'allDay', 'originalAllDay'),
});
const WHEN_FIELDS = ['start', 'end', 'allDay'];
// long ze zdroje (#long v popisu); undefined = rozhoduje délka akce
const baseLong = (e) => ('originalLong' in e ? (e.originalLong ?? undefined) : e.long);
// vyřazení z nejbližších akcí na úvodu ze zdroje (#bezuvodu v popisu)
const baseUpcomingHidden = (e) => Boolean('originalUpcomingHidden' in e ? e.originalUpcomingHidden : e.upcomingHidden);
const DISPLAY_VALUES = { auto: undefined, long: true, bar: false };
const displayOf = (long) => (long === true ? 'long' : long === false ? 'bar' : 'auto');

/** Kdo a kdy akci naposledy upravil (u hromadné i jednotlivé úpravy platí ta novější). */
function lastEdit(e) {
  const stamps = [overrides.series[seriesKey(e)], overrides.events[e.id]].filter((o) => o?.editedBy);
  if (!stamps.length) return '';
  const latest = stamps.reduce((a, b) => ((b.editedAt || '') > (a.editedAt || '') ? b : a));
  const date = latest.editedAt
    ? new Date(latest.editedAt).toLocaleDateString('cs-CZ', { timeZone: TIME_ZONE, day: 'numeric', month: 'numeric', year: 'numeric' })
    : '';
  return `${latest.editedBy}${date ? `, ${date}` : ''}`;
}

const STAMP_FIELDS = ['editedBy', 'editedAt'];
const withoutStamp = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !STAMP_FIELDS.includes(k)));

function effective(e) {
  const changes = { ...withoutStamp(overrides.series[seriesKey(e)]), ...withoutStamp(overrides.events[e.id]) };
  const base = baseWhen(e);
  return {
    changes,
    title: changes.title || baseTitle(e),
    when: {
      start: changes.start ?? base.start,
      end: changes.end ?? base.end,
      allDay: changes.allDay ?? base.allDay,
    },
    note: 'note' in changes ? changes.note || '' : baseNote(e),
    location: 'location' in changes ? changes.location : baseLocation(e),
    description: 'description' in changes ? changes.description : baseDescription(e),
    image: 'image' in changes ? changes.image : baseImage(e),
    imageOffset: Number(changes.imageOffset) || 0,
    url: 'url' in changes ? changes.url : baseUrl(e),
    place: 'place' in changes ? changes.place : basePlace(e),
    source: 'source' in changes ? changes.source : autoSource(e),
    categories: changes.categories || e.categories,
    hidden: Boolean(changes.hidden),
    upcomingHidden: 'upcomingHidden' in changes ? Boolean(changes.upcomingHidden) : baseUpcomingHidden(e),
    long: 'long' in changes ? changes.long : baseLong(e),
    changed: Object.keys(changes).length > 0,
  };
}

/** Liší se úpravy od toho, co je teď na webu (events.json)? */
function isUnpublished(e, eff = effective(e)) {
  const same = (a, b) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');
  return !same(eff.title, e.title)
    || !same(eff.location, e.location)
    || !same(eff.description, e.description)
    || !same(eff.image, e.image)
    || eff.imageOffset !== (Number(e.imageOffset) || 0)
    || !same(eff.url, e.url)
    || !same(eff.place, e.place)
    || (sourcesById[baseSource(e)]?.unofficial && eff.source !== e.source)
    || !same(eff.note, e.note)
    || eff.hidden !== Boolean(e.hidden)
    || eff.upcomingHidden !== Boolean(e.upcomingHidden)
    || eff.long !== e.long
    || WHEN_FIELDS.some((f) => !same(eff.when[f], e[f]))
    || (eff.changes.categories && !same(eff.changes.categories, e.categories));
}

function seriesCount(e) {
  const key = seriesKey(e);
  return data.events.filter((x) => seriesKey(x) === key).length;
}

// ---------- Seznam ----------

const LONG_LABELS = { true: 'tenká čára', false: 'plný pruh', null: 'zobrazení automaticky' };

function renderList() {
  const query = normalize($('admin-search').value.trim());
  const source = $('admin-source').value;
  const upcomingOnly = $('admin-upcoming').checked;
  const changedOnly = $('admin-changed').checked;
  const today = dayKey(new Date());

  const rows = data.events.filter((e) => {
    if (sourcesById[e.source]?.display === 'dayLabel') return false;
    if (source && e.source !== source) return false;
    const eff = effective(e);
    if (upcomingOnly && lastDay(eff.when) < today) return false;
    if (changedOnly && !eff.changed) return false;
    if (query && !normalize(`${eff.title} ${baseTitle(e)}`).includes(query)) return false;
    return true;
  });

  if (!rows.length) {
    $('admin-list').innerHTML = '<p class="empty">Žádné akce neodpovídají filtru.</p>';
    return;
  }

  // výpis stejně jako pod kalendářem (js/event-card.js): po dnech s nadpisy, dlouhodobé probíhající na
  // začátku zvlášť, pravidelné ve skupině na konci dne — skupiny tu jsou rozbalené
  const events = rows.map((e) => effectiveEvent(e));
  const from = upcomingOnly ? today : events.reduce((min, ev) => (ev._first < min ? ev._first : min), today);
  const byDay = new Map();
  for (const ev of events) {
    if (ev._last < from) continue;
    // dlouhodobá probíhající na začátku je v bloku Dlouhodobé; vícedenní jen jednou (první zobrazený den)
    if (ev._long && ev._first <= from) continue;
    const day = ev._first < from ? from : ev._first;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(ev);
  }
  const holidays = holidayLabels();
  const options = { open: true, card: adminCard };
  $('admin-list').innerHTML = EventCard.longEventsBlock(events, from, options)
    + [...byDay.keys()].sort().map((day) => `<section class="day">${EventCard.dayHeading(day, holidays)}`
      + `${EventCard.dayEvents(byDay.get(day), day, {}, options)}</section>`).join('');

  // ručně změněné části oranžově (původní hodnota v bublině), náhledy plakátů jako na webu
  $('admin-list').querySelectorAll('.admin-row:not(.admin-row--editing)').forEach((row) => {
    const e = data.events.find((x) => x.id === row.dataset.id);
    const eff = effective(e);
    markEdited(row.firstElementChild, e, {
      ...eff,
      customCategories: Boolean(eff.changes.categories),
    });
    const img = row.querySelector('.event__image img');
    if (img) {
      img.addEventListener('load', () => EventCard.fitThumb(img));
      img.addEventListener('error', () => EventCard.dropThumb(img));
    }
  });

  const slot = document.querySelector('.admin-edit-slot');
  if (slot) mountEditor(slot, data.events.find((e) => e.id === editingId));
}

/** Karta akce v seznamu: jako na webu, vpravo nahoře Upravit, dole štítky (upraveno, skryto…). */
function adminCard(ev, day) {
  if (editingId === ev.id) {
    // upravovaná akce: editor (náhled akce s poli + nastavení)
    return `<div class="admin-row admin-row--editing" data-id="${escapeHtml(ev.id)}"><div class="admin-edit-slot"></div></div>`;
  }
  const e = data.events.find((x) => x.id === ev.id);
  const eff = effective(e);
  const badges = [
    eff.changed && `<span class="admin-badge admin-badge--changed">upraveno${lastEdit(e) ? `: ${escapeHtml(lastEdit(e))}` : ''}</span>`,
    eff.hidden && '<span class="admin-badge admin-badge--hidden">skryto</span>',
    'long' in eff.changes && `<span class="admin-badge">${LONG_LABELS[eff.changes.long]}</span>`,
    eff.upcomingHidden && '<span class="admin-badge">mimo úvod obce</span>',
    isUnpublished(e, eff) && '<span class="admin-badge admin-badge--pending">čeká na přegenerování webu</span>',
  ].filter(Boolean).join(' ');
  const footer = badges ? `<div class="admin-card__badges">${badges}</div>` : '';
  const actions = `<span class="admin-card__actions"><button type="button" class="button button--small button--ghost" data-action="edit"${editor ? '' : ' disabled title="Nejdřív se přihlaste"'}>Upravit</button></span>`;
  return `<div class="admin-row${eff.hidden ? ' admin-row--hidden' : ''}" data-id="${escapeHtml(ev.id)}">
      ${EventCard.eventCard(ev, day, { marks: true, footer, actions })}
    </div>`;
}

/** Popisky dní ze zdrojů typu dayLabel (státní svátky) pro nadpisy dnů — jako v kalendáři. */
function holidayLabels() {
  const map = new Map();
  for (const e of data.events) {
    if (sourcesById[e.source]?.display !== 'dayLabel') continue;
    for (const d of EventCard.eventDays(EventCard.prepareEvent({ ...e }))) {
      if (!map.has(d)) map.set(d, []);
      if (!map.get(d).includes(e.title)) map.get(d).push(e.title);
    }
  }
  return map;
}

/** Akce s ručními úpravami tak, jak bude na webu (pro kartu v seznamu). */
function effectiveEvent(e, eff = effective(e)) {
  const ev = {
    ...e,
    title: eff.title,
    url: eff.url,
    image: eff.image,
    imageOffset: eff.imageOffset,
    location: eff.location,
    note: eff.note,
    description: eff.description,
    source: eff.source,
    place: eff.place,
    categories: eff.categories,
    start: eff.when.start,
    end: eff.when.end,
    allDay: eff.when.allDay,
    long: eff.long,
    hidden: false,
  };
  if (ev.source !== e.source) delete ev.feed;
  return EventCard.prepareEvent(ev);
}

/**
 * Ručně změněné části karty oranžově, v bublině (title) původní hodnota ze zdroje.
 * v = hodnoty akce (koncept v editoru, nebo uložené úpravy v seznamu): title, location, note,
 * description, image, imageOffset, url, when, source, place, customCategories.
 */
function markEdited(card, e, v) {
  const mark = (name, changed, original) => {
    if (!changed) return;
    const text = `Upraveno ručně, původně: ${original}`;
    const selector = name === 'image' ? '.event__image, [data-edit="image"]' : `[data-edit="${name}"]`;
    card.querySelectorAll(selector).forEach((el) => {
      el.classList.add('is-edited');
      el.title = el.title ? `${el.title}\n${text}` : text;
    });
  };
  const changed = (name, base) => (v[name] || '').trim() !== base;
  mark('title', (v.title || '').trim() && changed('title', baseTitle(e)), baseTitle(e));
  mark('location', changed('location', baseLocation(e)), baseLocation(e) || 'bez místa');
  mark('note', changed('note', baseNote(e)), baseNote(e) || 'bez poznámky');
  mark('description', changed('description', baseDescription(e)), baseDescription(e) ? 'text ze zdroje (lze vrátit)' : 'bez podrobností');
  mark('image', changed('image', baseImage(e)), baseImage(e) || 'bez obrázku');
  mark('image', (v.image || '').trim() && v.imageOffset > 0, 'výřez od horního okraje');
  mark('url', changed('url', baseUrl(e)), baseUrl(e) || 'bez odkazu');
  const base = baseWhen(e);
  mark('when', WHEN_FIELDS.some((f) => !sameValue(v.when[f], base[f])), formatWhen(base));
  const sourceName = (id) => sourcesById[id]?.name || id;
  const placeName = (id) => (id ? placesById[id]?.name || id : 'žádný');
  mark('source', v.source !== baseSource(e) || v.place !== basePlace(e),
    `${sourceName(baseSource(e))}${basePlace(e) ? ` (${placeName(basePlace(e))})` : ''}`);
  const autoNames = e.categories.map((id) => categories.find((c) => c.id === id)?.label || id).join(', ');
  mark('categories', v.customCategories, `automaticky: ${autoNames || 'žádné'}`);
}

// ---------- Úprava: editor ve tvaru karty ----------

/*
 * Akce se v editoru ukáže stejně jako na webu (EventCard.eventCard s edit: true). Klik na část karty:
 * název, místo, poznámka a podrobnosti se změní v pole přímo v kartě, čas, odkaz, obrázek, zdroj
 * a kategorie otevřou bublinu pod sebou. Změny jdou do konceptu (draft) a karta se hned překreslí;
 * uloží se až tlačítkem Uložit. Pod kartou jsou nastavení, která na kartě vidět nejsou.
 */

const URL_PATTERN = /^https?:\/\/\S+$/i;
const EDITOR_ACTIONS = `<span class="admin-card__actions">
    <button type="button" class="button button--small" data-action="save">Uložit</button>
    <button type="button" class="button button--small button--ghost" data-action="cancel">Zrušit</button>
    <button type="button" class="button button--small button--ghost" data-action="reset" title="Vrátit původní stav – zahodit všechny ruční úpravy akce">Vrátit</button>
  </span>`;
const INLINE_FIELDS = ['title', 'location', 'note', 'description'];
const INLINE_PLACEHOLDERS = {
  title: 'Název akce',
  location: 'např. Sokolovna Ostopovice, Školní 5',
  note: 'např. Změna místa – koná se v sokolovně',
  description: 'Popis akce – program, vstupné, pro koho je…',
};

const sameValue = (a, b) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');
const linkTo = (url) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(url)}</a>`;

function mountEditor(slot, e) {
  const eff = effective(e);
  const count = seriesCount(e);
  // zdroj (pořadatel) jde měnit jen u neoficiálních zdrojů: přesun pod oficiální (obec…);
  // podnik (Šenk, Vechtrovna…) jen u akcí, které jsou teď pod neoficiálním zdrojem
  const sourceEditable = Boolean(sourcesById[baseSource(e)]?.unofficial);
  const placeEditable = Boolean(sourcesById[e.source]?.unofficial) && Object.keys(placesById).length > 0;
  const draft = {
    title: eff.title,
    url: eff.url,
    image: eff.image,
    imageOffset: eff.imageOffset,
    location: eff.location,
    note: eff.note,
    description: eff.description,
    source: 'source' in eff.changes ? eff.changes.source : 'auto',
    place: 'place' in eff.changes ? eff.changes.place : 'auto',
    customCategories: Boolean(eff.changes.categories),
    categories: [...eff.categories],
    when: { ...eff.when },
    hidden: eff.hidden,
    upcomingHidden: eff.upcomingHidden,
    display: displayOf(eff.long),
    scope: count > 1 ? (overrides.events[e.id] ? 'event' : 'series') : 'event',
  };
  const resolvedSource = () => (draft.source === 'auto' ? autoSource(e) : draft.source);
  const resolvedPlace = () => (draft.place === 'auto' ? basePlace(e) : draft.place);
  const sourceName = (id) => sourcesById[id]?.name || id;
  const placeName = (id) => (id ? placesById[id]?.name || id : 'žádný');

  const root = document.createElement('div');
  root.className = 'admin-edit admin-editor';
  root.innerHTML = `
    <div class="admin-editor__card"></div>
    <p class="admin-help admin-editor__help">Klikněte na část akce, kterou chcete změnit. Oranžově = upraveno ručně (původní hodnota v bublině po najetí myší).</p>
    <div class="admin-editor__pop" role="dialog" hidden></div>
    <div class="admin-editor__settings">
      ${count > 1 ? `<fieldset class="admin-field admin-scope">
        <legend>Platí pro</legend>
        <label class="admin-check"><input type="radio" name="scope" value="series"> všechny termíny „${escapeHtml(baseTitle(e))}“ (${count}, i budoucí)</label>
        <label class="admin-check"><input type="radio" name="scope" value="event"> jen tento termín</label>
      </fieldset>` : ''}
      <label class="admin-field">
        <span>Zobrazení akce</span>
        <select class="admin-select" name="display">
          <option value="auto">Automaticky (od 8 dní tenká čára)</option>
          <option value="long">Tenká čára – dlouhodobá akce</option>
          <option value="bar">Normálně (pruh v kalendáři)</option>
        </select>
        <small>${baseLong(e) === true ? 'Ze zdroje: tenká čára (#long v popisu).' : 'Tenká čára = dlouhodobá akce (výstava, uzavírka…): v měsíci čára u čísel dnů, v seznamu zvlášť.'}</small>
      </label>
      <div class="admin-field">
        <label class="admin-check"><input type="checkbox" name="upcomingHidden"> Nezobrazovat v nejbližších akcích na úvodu webu obce (v kalendáři zůstane)</label>
        <small>V Google kalendáři jde zadat i do popisu: „#bezuvodu“.${baseUpcomingHidden(e) ? ' Ze zdroje: vyřazeno (#bezuvodu v popisu).' : ''}</small>
      </div>
      <label class="admin-check"><input type="checkbox" name="hidden"> Skrýt akci (na webu ani v kalendářích se nezobrazí)</label>
    </div>
`;
  const cardBox = root.querySelector('.admin-editor__card');
  const pop = root.querySelector('.admin-editor__pop');
  const settings = root.querySelector('.admin-editor__settings');

  // ---- karta ----

  /** Koncept jako akce pro EventCard; reveal = pole, které se právě začíná psát (i když je prázdné). */
  function draftEvent(reveal) {
    const ev = {
      ...e,
      title: draft.title.trim() || baseTitle(e),
      url: draft.url.trim(),
      image: draft.image.trim(),
      imageOffset: draft.imageOffset,
      location: draft.location.trim(),
      note: draft.note.trim(),
      description: draft.description.trim(),
      source: resolvedSource(),
      place: resolvedPlace(),
      categories: draft.customCategories ? draft.categories : e.categories,
      start: draft.when.start,
      end: draft.when.end,
      allDay: draft.when.allDay,
      long: DISPLAY_VALUES[draft.display],
      hidden: false,
    };
    if (reveal && !ev[reveal]) ev[reveal] = ' ';
    // akce z doplňkového kanálu (bohoslužby farnosti) má jeho ikonu — po přesunu pod jiný zdroj už ne
    if (ev.source !== e.source) delete ev.feed;
    return EventCard.prepareEvent(ev);
  }

  function renderCard(reveal) {
    const ev = draftEvent(reveal);
    // Uložit / Zrušit / Vrátit vpravo nahoře v kartě — tam, kde je v seznamu tlačítko Upravit
    cardBox.innerHTML = EventCard.eventCard(ev, ev._first, { edit: true, actions: EDITOR_ACTIONS });
    cardBox.classList.toggle('is-hidden', draft.hidden);
    const card = cardBox.firstElementChild;
    if (!sourceEditable && !placeEditable) card.querySelector('.event__source')?.removeAttribute('data-edit');
    // části karty jako tlačítka i z klávesnice
    card.querySelectorAll('[data-edit]').forEach((el) => {
      if (el.tagName === 'BUTTON') return;
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
    });
    markEdited(card, e, { ...draft, source: resolvedSource(), place: placeEditable ? resolvedPlace() : basePlace(e) });
    const img = card.querySelector('.event__image img');
    if (img) {
      dragThumb(img);
      img.addEventListener('load', () => EventCard.fitThumb(img));
      img.addEventListener('error', () => {
        img.parentElement.classList.add('is-broken');
        img.parentElement.title = 'Obrázek se nepodařilo načíst – zkontrolujte adresu';
      });
    }
  }

  /**
   * Výřez náhledu plakátu tažením myší (nahoru = ukázat níž položenou část plakátu). Posun se ukládá
   * v % výšky obrázku (imageOffset), nejvýš tolik, aby dole nezůstalo prázdno. Krátký klik dál
   * otevře bublinu obrázku; po tažení se klik zahodí.
   */
  let thumbDragged = false;
  function maxOffset(img) {
    const box = img.parentElement.getBoundingClientRect();
    const h = img.getBoundingClientRect().height;
    return h > box.height ? Math.floor(((h - box.height) / h) * 100) : 0;
  }
  // rozměry náhledu platí až po načtení obrázku (fitThumb nastaví poměr stran)
  const thumbReady = (img) => img.complete && img.naturalHeight > 0;
  function setOffset(img, value) {
    if (!thumbReady(img)) return;
    draft.imageOffset = Math.max(0, Math.min(Math.round(value), maxOffset(img)));
    img.parentElement.style.setProperty('--img-offset', draft.imageOffset);
    showOffset(img);
  }
  /** Posuvník v bublině obrázku podle konceptu (rozsah podle načteného náhledu). */
  function showOffset(img) {
    const range = pop.querySelector('[name="imageOffset"]');
    if (!range) return;
    if (img && thumbReady(img)) range.max = Math.max(maxOffset(img), draft.imageOffset);
    range.value = draft.imageOffset;
    pop.querySelector('[data-pop="offset"]').textContent = `${draft.imageOffset} %`;
  }
  function dragThumb(img) {
    const thumb = img.parentElement;
    // prohlížeč by jinak obrázek začal přetahovat (drag & drop) a tažení po prvním pohybu zrušil
    thumb.addEventListener('dragstart', (ev) => ev.preventDefault());
    thumb.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      if (!thumbReady(img)) return;
      ev.preventDefault(); // ani výběr textu
      const startY = ev.clientY;
      const start = draft.imageOffset;
      const height = img.getBoundingClientRect().height || 1;
      let moved = false;
      thumb.setPointerCapture(ev.pointerId);
      const move = (m) => {
        const dy = m.clientY - startY;
        if (!moved && Math.abs(dy) < 4) return;
        moved = true;
        thumb.classList.add('is-dragging');
        setOffset(img, start - (dy / height) * 100);
      };
      const up = () => {
        thumb.removeEventListener('pointermove', move);
        thumb.classList.remove('is-dragging');
        if (!moved) return;
        thumbDragged = true;
        setTimeout(() => { thumbDragged = false; }, 0);
        renderCard(); // oranžové označení úpravy
      };
      thumb.addEventListener('pointermove', move);
      thumb.addEventListener('pointerup', up, { once: true });
      thumb.addEventListener('pointercancel', up, { once: true });
    });
  }

  // ---- otevřená část (pole v kartě nebo bublina) ----

  let active = null; // { name, el, snapshot }

  const anchorFor = (name) => [...cardBox.querySelectorAll(`[data-edit="${name}"]`)].find((el) => el.offsetParent) || cardBox;

  function placePop(anchor) {
    pop.hidden = false;
    const box = root.getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    pop.style.top = `${a.bottom - box.top + 6}px`;
    pop.style.left = `${Math.max(0, Math.min(a.left - box.left, box.width - pop.offsetWidth))}px`;
  }

  function openField(name) {
    if (active?.name === name) return;
    if (!closeField()) return;
    const snapshot = JSON.stringify(draft);
    if (INLINE_FIELDS.includes(name)) openInline(name);
    else openPopover(name);
    active.snapshot = snapshot;
  }

  /** Zavře otevřenou část; neplatné datum/čas nechá otevřené (vrací false). force = zahodit. */
  function closeField(force = false) {
    if (!active) return true;
    if (!force && active.validate && !active.validate()) return false;
    active = null;
    pop.hidden = true;
    pop.innerHTML = '';
    renderCard();
    return true;
  }

  function cancelField() {
    if (!active) return;
    Object.assign(draft, JSON.parse(active.snapshot));
    closeField(true);
  }

  /** Spodek bubliny: nápověda, „Vrátit ze zdroje“ a Hotovo. */
  function popFooter(help, { restore = false } = {}) {
    return `${help ? `<small class="admin-editor__pop-help">${help}</small>` : ''}
      <div class="admin-editor__pop-actions">
        ${restore ? '<button type="button" class="link-button" data-pop="restore">Vrátit ze zdroje</button>' : ''}
        <button type="button" class="button button--small" data-pop="done">Hotovo</button>
      </div>`;
  }

  // název, místo, poznámka, podrobnosti: pole přímo v kartě
  function openInline(name) {
    renderCard(name);
    const el = cardBox.querySelector(`[data-edit="${name}"]`);
    const multiline = name === 'note' || name === 'description';
    const input = document.createElement(multiline ? 'textarea' : 'input');
    input.className = 'admin-editor__inline';
    if (multiline) input.rows = name === 'description' ? 6 : 2;
    else input.type = 'text';
    input.value = draft[name];
    input.placeholder = name === 'title' ? baseTitle(e) : name === 'location' ? baseLocation(e) || INLINE_PLACEHOLDERS.location : INLINE_PLACEHOLDERS[name];
    el.innerHTML = name === 'location' ? ICON_PIN : '';
    el.append(input);
    el.classList.add('is-active');
    el.removeAttribute('title');

    const base = { title: baseTitle(e), location: baseLocation(e), note: baseNote(e), description: baseDescription(e) }[name];
    const help = {
      title: `Původní název ze zdroje: ${escapeHtml(baseTitle(e))}. Enter = hotovo, Esc = zpět.`,
      location: baseLocation(e) ? `Ze zdroje: ${escapeHtml(baseLocation(e))}. Prázdné = bez místa.`
        : 'Zdroj místo neuvádí (nebo jde o „domácí“ místo pořadatele, které se nezobrazuje).',
      note: 'Jen důležité věci (změna místa, času…). Zobrazí se na webu vždy u akce. V Google kalendáři jde zadat i do popisu: „#note: Koná se v sokolovně“ (do konce řádku).',
      description: 'Zobrazí se na webu po rozkliknutí „Podrobnosti“. Předvyplněno textem ze zdroje; prázdné = bez podrobností. Odkaz: [text](https://…). Ctrl+Enter = hotovo.',
    }[name];
    pop.innerHTML = popFooter(help, { restore: true });
    const restore = pop.querySelector('[data-pop="restore"]');
    const syncRestore = () => { restore.hidden = input.value.trim() === base; };
    restore.addEventListener('click', () => {
      input.value = base;
      draft[name] = base;
      syncRestore();
      input.focus();
    });
    input.addEventListener('input', () => {
      draft[name] = input.value;
      syncRestore();
    });
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation(); // Enter by jinak v kartě (keydown níž) pole hned znovu otevřel
      if (ev.key === 'Escape') { ev.preventDefault(); cancelField(); }
      if (ev.key === 'Enter' && (!multiline || ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); closeField(); }
    });
    syncRestore();
    active = { name, el };
    placePop(input);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  // čas, odkaz, obrázek, zdroj, kategorie: bublina pod částí karty
  function openPopover(name) {
    active = { name, el: null };
    const build = { when: popWhen, url: popUrl, image: popImage, source: popSource, categories: popCategories }[name];
    build();
    placePop(anchorFor(name));
    pop.querySelector('input:not([disabled]), select, textarea')?.focus();
  }

  /** Po změně v bublině: překreslit kartu a bublinu posunout k části, ke které patří. */
  function refresh() {
    renderCard();
    placePop(anchorFor(active.name));
  }

  function popUrl() {
    pop.innerHTML = `
      <label class="admin-field"><span>Odkaz na akci</span>
        <input type="text" name="url" inputmode="url" placeholder="https://… (prázdné = bez odkazu)"></label>
      <p class="admin-status is-error" data-pop="error"></p>
      ${popFooter(`Na webu se z něj stane odkaz v názvu akce (např. stránka akce, Facebook, vstupenky). ${baseUrl(e)
    ? `Ze zdroje: ${linkTo(baseUrl(e))}`
    : 'Zdroj odkaz nemá. Ve vlastním Google kalendáři ho lze zadat i do popisu akce jako samostatný řádek „#link: https://…“.'}`, { restore: true })}`;
    const input = pop.querySelector('[name="url"]');
    const error = pop.querySelector('[data-pop="error"]');
    const restore = pop.querySelector('[data-pop="restore"]');
    const sync = () => {
      const url = input.value.trim();
      const valid = !url || URL_PATTERN.test(url);
      setMessage(error, valid ? '' : 'Odkaz musí začínat https:// (nebo pole nechte prázdné = bez odkazu).', 'error');
      restore.hidden = url === baseUrl(e);
      if (valid && url !== draft.url.trim()) { draft.url = url; refresh(); }
    };
    input.value = draft.url;
    input.addEventListener('input', sync);
    restore.addEventListener('click', () => { input.value = baseUrl(e); sync(); });
    active.validate = () => !input.value.trim() || URL_PATTERN.test(input.value.trim());
    sync();
  }

  function popImage() {
    pop.innerHTML = `
      <label class="admin-field"><span>Obrázek / plakát (adresa)</span>
        <input type="text" name="image" inputmode="url" placeholder="https://… (prázdné = bez obrázku)"></label>
      <label class="admin-field admin-offset" data-pop="offset-field"><span>Výřez náhledu – posun dolů: <b data-pop="offset">0 %</b></span>
        <input type="range" name="imageOffset" min="0" max="100" step="1">
        <small>Náhled ukazuje plakát od horního okraje. Posunout ho jde i tažením myší přímo po náhledu.</small></label>
      <div class="admin-image">
        <button type="button" class="button button--small" data-pop="upload">Nahrát…</button>
        <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/*" hidden>
        <button type="button" class="button button--small button--ghost" data-pop="remove">Odebrat obrázek</button>
      </div>
      <p class="admin-status is-error" data-pop="error"></p>
      ${popFooter(`Nahraný obrázek se zmenší (nejvýš 2000 px) a uloží na server správy; adresa se doplní sama. ${baseImage(e)
    ? `Ze zdroje: ${linkTo(baseImage(e))}`
    : 'Zdroj obrázek nemá. Ve vlastním Google kalendáři ho lze zadat i do popisu akce jako „#img: https://…“.'}`, { restore: true })}`;
    const input = pop.querySelector('[name="image"]');
    const error = pop.querySelector('[data-pop="error"]');
    const restore = pop.querySelector('[data-pop="restore"]');
    const remove = pop.querySelector('[data-pop="remove"]');
    const sync = () => {
      const url = input.value.trim();
      const valid = !url || URL_PATTERN.test(url);
      setMessage(error, valid ? '' : 'Adresa obrázku musí začínat https:// (nebo pole nechte prázdné = bez obrázku).', 'error');
      restore.hidden = url === baseImage(e);
      remove.hidden = !url;
      offsetField.hidden = !url;
      // jiný obrázek = výřez znovu od horního okraje
      if (valid && url !== draft.image.trim()) { draft.image = url; draft.imageOffset = 0; refresh(); syncOffset(); }
    };
    const offsetField = pop.querySelector('[data-pop="offset-field"]');
    const range = pop.querySelector('[name="imageOffset"]');
    const thumbImg = () => cardBox.querySelector('.event__image img');
    const syncOffset = () => showOffset(thumbImg());
    range.addEventListener('input', () => { const img = thumbImg(); if (img) setOffset(img, Number(range.value)); });
    range.addEventListener('change', () => { renderCard(); thumbImg()?.addEventListener('load', syncOffset); });
    // rozsah posuvníku zná až načtený náhled
    thumbImg()?.addEventListener('load', syncOffset);
    syncOffset();
    input.value = draft.image;
    input.addEventListener('input', sync);
    restore.addEventListener('click', () => { input.value = baseImage(e); sync(); });
    remove.addEventListener('click', () => { input.value = ''; sync(); });
    // nahrání vlastního obrázku: zmenší se v prohlížeči, server vrátí adresu a ta se doplní do pole
    const upload = pop.querySelector('[data-pop="upload"]');
    const fileInput = pop.querySelector('input[type="file"]');
    upload.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      upload.disabled = true;
      upload.textContent = 'Nahrávám…';
      try {
        const { url } = await api('/images', { method: 'POST', body: await prepareUpload(file) });
        input.value = url;
        sync();
        setMessage($('admin-message'), 'Obrázek nahraný – nezapomeňte akci uložit.', 'ok');
      } catch (err) {
        setMessage(error, `Obrázek se nepodařilo nahrát: ${err.message}`, 'error');
      } finally {
        upload.disabled = false;
        upload.textContent = 'Nahrát…';
      }
    });
    active.validate = () => !input.value.trim() || URL_PATTERN.test(input.value.trim());
    sync();
  }

  function popSource() {
    const option = (value, label) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
    const auto = autoSource(e);
    const own = baseSource(e);
    pop.innerHTML = `
      ${sourceEditable ? `<label class="admin-field"><span>Zdroj (pořadatel)</span>
        <select class="admin-select" name="source">
          ${option('auto', `automaticky (${sourceName(auto)})`)}
          ${auto !== own ? option(own, `${sourceName(own)} (bez přesunu)`) : ''}
          ${Object.keys(sourcesById).filter(officialSource).map((id) => option(id, sourcesById[id].name)).join('')}
        </select>
        <small>Akci, kterou pořádá např. obec, ale nezveřejnila ji, lze přesunout pod její zdroj (ikona, název, filtr i kalendář jako u akcí obce). V Google kalendáři jde zadat i do popisu: „#source: obec“.</small>
      </label>` : ''}
      ${placeEditable ? `<label class="admin-field"><span>Podnik (místo „Nezařazené“)</span>
        <select class="admin-select" name="place">
          ${option('auto', `automaticky (${placeName(basePlace(e))})`)}
          ${option('', 'žádný – zůstane „Nezařazené“')}
          ${Object.values(placesById).map((p) => option(p.id, p.name)).join('')}
        </select>
        <small>Akce v podniku (Šenk, Vechtrovna, U Volejníků) se u akce ukáže s jeho názvem a ikonou. Automaticky podle místa nebo názvu akce; „žádný“ = zůstane „Nezařazené“. V Google kalendáři i „#place: senk“, „#place: zadny“.</small>
      </label>` : ''}
      ${popFooter('')}`;
    for (const key of ['source', 'place']) {
      const select = pop.querySelector(`[name="${key}"]`);
      if (!select) continue;
      select.value = draft[key];
      select.addEventListener('change', () => { draft[key] = select.value; refresh(); });
    }
  }

  function popCategories() {
    pop.innerHTML = `
      <label class="admin-check"><input type="checkbox" name="auto"> Automaticky podle pravidel</label>
      <div class="admin-editor__tags">${categories.map((c) => `<label class="admin-editor__tag">
        <input type="checkbox" value="${escapeHtml(c.id)}">
        <span class="tag" style="--chip-color:${escapeHtml(c.color)}">${categoryIcon(c)}${escapeHtml(c.label)}</span>
      </label>`).join('')}</div>
      <p class="admin-status is-error" data-pop="error"></p>
      ${popFooter('Bez „Automaticky“ platí jen vybrané kategorie (aspoň jedna).')}`;
    const autoBox = pop.querySelector('[name="auto"]');
    const boxes = [...pop.querySelectorAll('.admin-editor__tags input')];
    const error = pop.querySelector('[data-pop="error"]');
    const sync = () => {
      autoBox.checked = !draft.customCategories;
      const shown = draft.customCategories ? draft.categories : e.categories;
      boxes.forEach((b) => { b.checked = shown.includes(b.value); b.disabled = !draft.customCategories; });
      setMessage(error, draft.customCategories && !draft.categories.length ? 'Vyberte aspoň jednu kategorii, nebo zapněte „Automaticky“.' : '', 'error');
    };
    autoBox.addEventListener('change', () => {
      draft.customCategories = !autoBox.checked;
      if (draft.customCategories) draft.categories = [...(draft.categories.length ? draft.categories : e.categories)];
      sync();
      refresh();
    });
    boxes.forEach((b) => b.addEventListener('change', () => {
      draft.categories = boxes.filter((x) => x.checked).map((x) => x.value);
      sync();
      refresh();
    }));
    active.validate = () => !draft.customCategories || draft.categories.length > 0;
    sync();
  }

  function popWhen() {
    const series = count > 1 && draft.scope === 'series';
    pop.innerHTML = `
      <div class="admin-field admin-when">
        <span>Datum a čas</span>
        <div class="admin-when__row">
          <label>Od <input name="startDate"></label>
          <label><input type="text" name="startTime" class="hours-form__time" placeholder="17:00" inputmode="numeric" aria-label="Čas začátku"></label>
          <label>do <input name="endDate"></label>
          <label><input type="text" name="endTime" class="hours-form__time" placeholder="19:00" inputmode="numeric" aria-label="Čas konce"></label>
        </div>
      </div>
      ${series ? `<p class="admin-help">Datum a čas lze měnit jen pro jeden termín.
        <button type="button" class="link-button" data-pop="event-scope">Upravit jen tento termín</button></p>` : ''}
      <p class="admin-status is-error" data-pop="error"></p>
      ${popFooter(`Bez času = celodenní akce. Datum konce vyplňte jen u vícedenní akce. Ze zdroje: ${escapeHtml(formatWhen(baseWhen(e)))}`)}`;
    const els = Object.fromEntries(['startDate', 'startTime', 'endDate', 'endTime'].map((n) => [n, pop.querySelector(`[name="${n}"]`)]));
    const startDate = DatePicker.attach(els.startDate);
    const endDate = DatePicker.attach(els.endDate);
    const { when } = draft;
    if (when.allDay) {
      startDate.setIso(when.start);
      endDate.setIso(when.end && when.end !== when.start ? when.end : '');
    } else {
      const from = toPragueParts(when.start);
      const to = toPragueParts(when.end || when.start);
      startDate.setIso(from.date);
      els.startTime.value = DatePicker.formatTime(from.time);
      endDate.setIso(to.date !== from.date ? to.date : '');
      els.endTime.value = when.end && when.end !== when.start ? DatePicker.formatTime(to.time) : '';
    }
    // kalendář konce se otevře na měsíci začátku
    const syncEndDefault = () => { endDate.dataset.defaultIso = startDate.getIso() || ''; };
    syncEndDefault();
    const error = pop.querySelector('[data-pop="error"]');
    const apply = () => {
      if (series) return true;
      try {
        const next = readWhen(els);
        setMessage(error, '');
        if (WHEN_FIELDS.some((f) => !sameValue(next[f], draft.when[f]))) {
          draft.when = next;
          refresh();
        }
        return true;
      } catch (err) {
        setMessage(error, err.message, 'error');
        return false;
      }
    };
    for (const input of Object.values(els)) {
      input.disabled = series;
      input.addEventListener('change', apply);
      input.addEventListener('blur', () => {
        if (input === els.startTime || input === els.endTime) {
          const t = DatePicker.parseTime(input.value);
          if (t) input.value = DatePicker.formatTime(t);
        }
        if (input === startDate) syncEndDefault();
        apply();
      });
    }
    pop.querySelectorAll('.date-picker__button').forEach((b) => { b.disabled = series; });
    pop.querySelector('[data-pop="event-scope"]')?.addEventListener('click', () => {
      draft.scope = 'event';
      syncSettings();
      popWhen();
      placePop(anchorFor('when'));
    });
    active.validate = apply;
  }

  // ---- ovládání ----

  cardBox.addEventListener('click', (ev) => {
    const target = ev.target.closest('[data-edit]');
    if (!target || active?.el?.contains(ev.target)) return;
    ev.preventDefault(); // i odkazy v poznámce a podrobnostech: klik upravuje
    if (thumbDragged) return; // tažení výřezu náhledu, ne klik
    openField(target.dataset.edit);
  });
  cardBox.addEventListener('keydown', (ev) => {
    const target = ev.target.closest('[data-edit]');
    if (!target || target !== ev.target || target.tagName === 'BUTTON') return;
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      openField(target.dataset.edit);
    }
  });
  pop.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-pop="done"]')) closeField();
  });
  // Esc: bublina zpět do stavu před otevřením (otevřený kalendář data zavře jen ten)
  pop.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || pop.querySelector('.date-picker__popup:not([hidden])')) return;
    ev.preventDefault();
    cancelField();
  }, true);
  // klik mimo otevřenou část ji zavře (klik na jinou část karty otevře tu)
  const onPointerDown = (ev) => {
    if (!root.isConnected) {
      document.removeEventListener('pointerdown', onPointerDown, true);
      return;
    }
    if (!active) return;
    const t = ev.target;
    // Uložit si otevřenou část zavře samo (překreslení karty by tlačítko pod myší vyměnilo a klik by se ztratil)
    if (pop.contains(t) || active.el?.contains(t) || (cardBox.contains(t) && t.closest('[data-edit], .admin-card__actions'))) return;
    closeField();
  };
  document.addEventListener('pointerdown', onPointerDown, true);

  // nastavení pod kartou
  const syncSettings = () => {
    settings.querySelectorAll('input[name="scope"]').forEach((r) => { r.checked = r.value === draft.scope; });
  };
  settings.querySelectorAll('input[name="scope"]').forEach((r) => r.addEventListener('change', () => {
    draft.scope = r.value;
    if (active?.name === 'when') { popWhen(); placePop(anchorFor('when')); }
  }));
  const display = settings.querySelector('[name="display"]');
  display.value = draft.display;
  display.addEventListener('change', () => { draft.display = display.value; });
  for (const name of ['upcomingHidden', 'hidden']) {
    const box = settings.querySelector(`[name="${name}"]`);
    box.checked = draft[name];
    box.addEventListener('change', () => {
      draft[name] = box.checked;
      if (name === 'hidden') cardBox.classList.toggle('is-hidden', draft.hidden);
    });
  }
  syncSettings();

  // ---- uložení ----

  async function save() {
    if (!closeField()) return;
    const fail = (text) => setMessage($('admin-message'), text, 'error');
    const changes = {};
    const title = draft.title.trim();
    if (title && title !== baseTitle(e)) changes.title = title;
    const location = draft.location.trim();
    if (location !== baseLocation(e)) changes.location = location;
    const details = draft.description.trim();
    if (details !== baseDescription(e)) changes.description = details;
    const image = draft.image.trim();
    if (image && !URL_PATTERN.test(image)) return fail('Adresa obrázku musí začínat https:// (nebo pole nechte prázdné = bez obrázku).');
    if (image !== baseImage(e)) changes.image = image;
    if (image && draft.imageOffset > 0) changes.imageOffset = draft.imageOffset;
    const url = draft.url.trim();
    if (url && !URL_PATTERN.test(url)) return fail('Odkaz musí začínat https:// (nebo pole nechte prázdné = bez odkazu).');
    if (url !== baseUrl(e)) changes.url = url;
    // podnik: „automaticky“ = bez úpravy; jinak id podniku nebo '' (žádný)
    if (placeEditable && draft.place !== 'auto') changes.place = draft.place;
    // zdroj: „automaticky“ = bez úpravy (platí #source: z popisu), jinak id zdroje
    if (sourceEditable && draft.source !== 'auto') changes.source = draft.source;
    if (draft.customCategories) {
      if (!draft.categories.length) return fail('Vyberte aspoň jednu kategorii, nebo u kategorií zapněte „Automaticky“.');
      changes.categories = [...draft.categories];
    }
    if (draft.hidden) changes.hidden = true;
    if (draft.upcomingHidden !== baseUpcomingHidden(e)) changes.upcomingHidden = draft.upcomingHidden;
    const long = DISPLAY_VALUES[draft.display];
    if (long !== baseLong(e)) changes.long = long ?? null;
    const note = draft.note.trim();
    if (note !== baseNote(e)) changes.note = note;

    const scope = count > 1 ? draft.scope : 'event';
    // datum a čas — jen u jednoho termínu
    if (scope === 'event') {
      const base = baseWhen(e);
      if (WHEN_FIELDS.some((f) => !sameValue(draft.when[f], base[f]))) Object.assign(changes, draft.when);
    }

    const next = { series: { ...overrides.series }, events: { ...overrides.events } };
    if (scope === 'series') {
      next.series[seriesKey(e)] = changes;
      // úprava jednoho termínu by tu hromadnou přebila → necháme z ní jen přesunuté datum
      const own = next.events[e.id] || {};
      const keep = Object.fromEntries(WHEN_FIELDS.filter((f) => f in own).map((f) => [f, own[f]]));
      if (Object.keys(keep).length) next.events[e.id] = keep;
      else delete next.events[e.id];
    } else {
      next.events[e.id] = changes;
    }
    return commit(next, e, `Admin: ${changes.title || baseTitle(e)}`, scope);
  }

  async function reset() {
    const next = { series: { ...overrides.series }, events: { ...overrides.events } };
    delete next.series[seriesKey(e)];
    delete next.events[e.id];
    await commit(next, e, `Admin: vrácení úprav „${baseTitle(e)}“`, 'series');
  }

  // tlačítka v kartě se při každé změně překreslí → posluchač na celém editoru
  root.addEventListener('click', (ev) => {
    const action = ev.target.closest('.admin-card__actions [data-action]')?.dataset.action;
    if (action === 'save') save();
    else if (action === 'reset') reset();
    else if (action === 'cancel') {
      editingId = null;
      renderList();
    }
  });

  slot.replaceWith(root);
  renderCard();
  root.scrollIntoView({ block: 'nearest' });
}

/** Datum a čas z polí (startDate, startTime, endDate, endTime) → { start, end, allDay } ve formátu events.json */
function readWhen(els) {
  const startDate = els.startDate.getIso();
  const startTime = DatePicker.parseTime(els.startTime.value) || '';
  const endDate = els.endDate.getIso() || startDate;
  const endTime = DatePicker.parseTime(els.endTime.value) || '';
  if (startDate === null) throw new Error('Neplatné datum začátku – zadejte ho jako d. m. rrrr (např. 17. 11. 2026).');
  if (els.endDate.getIso() === null) throw new Error('Neplatné datum konce – zadejte ho jako d. m. rrrr (např. 17. 11. 2026).');
  if (!startDate) throw new Error('Vyplňte datum začátku.');
  for (const [name, label] of [['startTime', 'začátku'], ['endTime', 'konce']]) {
    if (els[name].value.trim() && !DatePicker.parseTime(els[name].value)) {
      throw new Error(`Neplatný čas ${label} – zadejte ho jako 17:00 (24hodinový formát).`);
    }
  }
  if (!startTime) {
    if (endTime) throw new Error('Bez času začátku je akce celodenní – smažte i čas konce, nebo doplňte čas začátku.');
    if (endDate < startDate) throw new Error('Konec akce je dřív než začátek.');
    return { start: startDate, end: endDate, allDay: true };
  }
  const start = fromPragueParts(startDate, startTime);
  const end = endTime ? fromPragueParts(endDate, endTime) : start;
  if (end < start) throw new Error('Konec akce je dřív než začátek.');
  return { start, end, allDay: false };
}

async function commit(next, e, message, scope) {
  const msg = $('admin-message');
  setMessage(msg, 'Ukládám…');
  try {
    await saveOverrides(next, message);
    editingId = null;
    setMessage(msg, 'Uloženo. Na web se úprava dostane po kliknutí na „Přegenerovat web“ (nebo při další automatické aktualizaci).', 'ok');
    renderList();
    updateRegenerateButton();
  } catch (err) {
    setMessage(msg, err.message, 'error');
  }
}

// ---------- Ruční načtení kalendářů (spuštění GitHub Action) ----------

const POLL_MS = 8000;
const POLL_LIMIT_MS = 6 * 60 * 1000;
const START_LIMIT_MS = 60 * 1000;
const PUBLISH_POLL_MS = 5000;
const PUBLISH_LIMIT_MS = 4 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

let following = false; // právě sledujeme běžící načítání → tlačítka zůstávají neaktivní

/** Poslední běh workflow (ruční i automatický): { id, status, conclusion, event, createdAt, startedBy } */
async function latestRun() {
  return (await api('/runs/latest')).run;
}

function runLabel(run) {
  if (run.startedBy) return `spustil(a) ${run.startedBy}`;
  if (run.event === 'schedule') return 'automatická aktualizace';
  if (run.event === 'workflow_dispatch') return 'spuštěno ručně';
  return run.event;
}

function syncRefreshButtons() {
  document.querySelectorAll('[data-refresh]').forEach((b) => {
    b.disabled = !editor || following;
    b.title = !editor ? 'Nejdřív se přihlaste' : following ? 'Načítání právě běží' : '';
  });
}

/**
 * Sleduje běžící načítání až do konce. Čas se počítá od založení běhu na GitHubu,
 * takže po odchodu z adminu a návratu se ukáže správně. only = jen pro text hlášky.
 */
async function followRun(initial, only = '') {
  if (following) return;
  following = true;
  syncRefreshButtons();
  const status = $('refresh-status');
  let run = initial;
  let lastPoll = Date.now();
  // starší server čas založení běhu neposílá → počítat od chvíle, kdy jsme ho uviděli
  const seenAt = Date.now();
  const startOf = (r) => (r.createdAt ? new Date(r.createdAt).getTime() : seenAt);
  try {
    while (run.status !== 'completed') {
      const elapsed = Date.now() - startOf(run);
      if (elapsed > POLL_LIMIT_MS) {
        setMessage(status, 'Načítání trvá déle než obvykle – stav najdete na GitHubu v záložce Actions.');
        return;
      }
      setMessage(status, `${only === 'none' ? 'Přegenerovávám web' : 'Načítám kalendáře'} (${runLabel(run)})… ${Math.max(0, Math.round(elapsed / 1000))} s`);
      await sleep(1000);
      if (Date.now() - lastPoll >= POLL_MS) {
        lastPoll = Date.now();
        const latest = await latestRun();
        if (latest && (latest.id === run.id || startOf(latest) > startOf(run))) run = latest;
      }
    }
    if (run.conclusion === 'success') {
      const what = only === 'none' ? 'úpravy jsou promítnuté'
        : only ? `„${sourcesById[only]?.name || only}“ je načtený` : 'kalendáře jsou načtené';
      // web se nasazuje v témže běhu, ale pojistka: hotovo až když web opravdu vrací nová data
      // (CDN GitHub Pages); lokální náhled (localhost) nová data nikdy nedostane → tam nečekat
      const before = data.generatedAt;
      const done = Date.now();
      while (location.hostname !== 'localhost' && Date.now() - done < PUBLISH_LIMIT_MS) {
        setMessage(status, `Hotovo – ${what}, čekám na zveřejnění webu… ${Math.round((Date.now() - done) / 1000)} s`);
        await sleep(PUBLISH_POLL_MS);
        await reloadEvents({ render: false });
        if (data.generatedAt !== before) break;
      }
      renderList();
      if (data.generatedAt !== before) setMessage(status, `Hotovo – ${what} a web je aktualizovaný.`, 'ok');
      else if (location.hostname === 'localhost') setMessage(status, `Hotovo – ${what}. Ostrý web se zveřejní zhruba do minuty (lokální náhled má svá data).`, 'ok');
      else setMessage(status, `Hotovo – ${what}. Web se ještě zveřejňuje, za chvíli obnovte stránku.`, 'ok');
    } else {
      setMessage(status, `Načtení skončilo chybou (${run.conclusion}). Podrobnosti: GitHub → Actions.`, 'error');
    }
  } catch (err) {
    setMessage(status, err.message, 'error');
  } finally {
    following = false;
    syncRefreshButtons();
  }
}

/** Při otevření adminu: když se zrovna načítá (ručně i automaticky), ukázat to a sledovat. */
async function showRunningRun() {
  if (!editor || following) return;
  try {
    const run = await latestRun();
    if (run && run.status !== 'completed') followRun(run);
  } catch {
    // stav běhu je jen informace navíc
  }
}

/** Spustí načtení kalendářů; only = id jednoho zdroje, prázdné = všechny, 'none' = nic nestahovat (jen úpravy). */
async function refreshSources(only = '') {
  const status = $('refresh-status');
  if (!editor) {
    setMessage(status, 'Nejdřív se přihlaste (nahoře).', 'error');
    return;
  }
  if (following) return;
  following = true;
  syncRefreshButtons();
  let run = null;
  try {
    const before = await latestRun();
    await api('/refresh', { method: 'POST', body: { only } });
    setMessage(status, 'Spuštěno, čekám na start…');
    // GitHub běh založí až za pár sekund
    const asked = Date.now();
    while (!run && Date.now() - asked < START_LIMIT_MS) {
      await sleep(3000);
      const latest = await latestRun();
      if (latest && latest.id !== before?.id) run = latest;
    }
    if (!run) setMessage(status, 'Načítání se zatím nespustilo – stav najdete na GitHubu v záložce Actions.');
  } catch (err) {
    setMessage(status, err.message, 'error');
  } finally {
    following = false;
    syncRefreshButtons();
  }
  if (run) await followRun(run, only);
}

// ---------- Přihlášení ----------

function showEditor(next) {
  editor = next;
  $('login-form').hidden = Boolean(editor);
  $('login-info').hidden = !editor;
  $('login-name').textContent = editor ? editor.name : '';
  // bez přihlášení jde admin jen prohlížet: tlačítka úprav a načítání jsou neaktivní
  syncRefreshButtons();
  if (!editor) editingId = null;
  if (data) renderList();
}

async function checkSession() {
  const status = $('login-status');
  if (!getSession()) {
    showEditor(null);
    setMessage(status, 'Bez přihlášení lze úpravy jen prohlížet.');
    return;
  }
  try {
    showEditor((await api('/me')).editor);
    setMessage(status, '');
  } catch (err) {
    setMessage(status, err.message, 'error');
  }
}

function setupLogin() {
  try { localStorage.removeItem(OLD_TOKEN_KEY); } catch { /* nic */ }
  $('login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const status = $('login-status');
    const password = $('login-password').value;
    if (!password) return;
    setMessage(status, 'Přihlašuji…');
    try {
      const result = await api('/login', { method: 'POST', body: { password } });
      setSession(result.token);
      showEditor(result.editor);
      $('login-password').value = '';
      setMessage(status, '');
      await reloadOverrides();
      updateRegenerateButton();
      showRunningRun();
    } catch (err) {
      setMessage(status, err.message, 'error');
    }
  });
  $('logout').addEventListener('click', () => {
    setSession('');
    showEditor(null);
    setMessage($('login-status'), 'Odhlášeno. Bez přihlášení lze úpravy jen prohlížet.');
    updateRegenerateButton();
  });
}

async function reloadOverrides() {
  try {
    await loadOverrides();
  } catch (err) {
    setMessage($('admin-message'), `Úpravy se nepodařilo načíst (${err.message}). Zobrazuji stav z webu.`, 'error');
  }
  renderList();
}

// ---------- Start ----------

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

async function reloadEvents({ render = true } = {}) {
  const response = await fetch(`data/events.json?t=${Date.now()}`, { cache: 'no-store' });
  data = await withStatus(await response.json(), `data/status.json?t=${Date.now()}`);
  sourcesById = Object.fromEntries(data.sources.map((s) => [s.id, s]));
  placesById = Object.fromEntries((data.places || []).map((p) => [p.id, p]));
  categories = data.categories;
  categoriesById = Object.fromEntries(categories.map((c) => [c.id, c]));
  $('last-update').textContent = new Date(data.generatedAt).toLocaleString('cs-CZ', {
    timeZone: TIME_ZONE, day: 'numeric', month: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  if (render) renderList();
  updateRegenerateButton();
}

async function init() {
  setupLogin();
  await checkSession();

  await reloadEvents({ render: false });
  $('refresh-single').innerHTML = data.sources
    .filter((s) => s.adminRefresh)
    .map((s) => `<button type="button" class="button button--ghost" data-refresh="${escapeHtml(s.id)}">Načíst jen ${escapeHtml(s.name)}</button>`)
    .join(' ');
  document.querySelectorAll('[data-refresh]').forEach((b) => {
    b.addEventListener('click', () => refreshSources(b.dataset.refresh));
  });
  showEditor(editor); // tlačítka „Načíst jen…“ vznikla až teď → nastavit jim stav podle přihlášení
  $('admin-source').innerHTML += data.sources
    .filter((s) => s.display !== 'dayLabel')
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');

  ['admin-search', 'admin-source', 'admin-upcoming', 'admin-changed'].forEach((id) => {
    $(id).addEventListener(id === 'admin-search' ? 'input' : 'change', renderList);
  });
  $('discard-changes').addEventListener('click', discardChanges);
  $('admin-list').addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-action="edit"]');
    if (!button) return;
    const id = button.closest('.admin-row').dataset.id;
    editingId = editingId === id ? null : id;
    renderList();
  });

  await reloadOverrides();
  showRunningRun();
}

init();
