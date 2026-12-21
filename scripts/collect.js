// Sběr akcí ze všech zdrojů → public/data/events.json + public/data/akce.ics
//                            + public/data/opening-hours.json (otevírací doby, z configu)
//                            + public/data/status.json (stav běhu, jen na webu, ne v gitu)
//
// Spuštění: npm run collect  (volitelně --only=knihovna pro jeden zdroj,
//          --no-fetch = nic nestahovat, jen znovu promítnout úpravy a pravidla do uložených akcí)
//
// Zásady:
//   - zdroj, který selže, nesmaže svá data: zůstanou poslední úspěšně stažené akce
//   - proběhlé akce si držíme sami (zdroje je obvykle ze seznamu mažou)
//   - kategorie se počítají při každém běhu znovu, takže změna pravidel platí i zpětně
import { readFile, writeFile, mkdir, rm, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { buildRules, buildTagMap, categorize, extractTags } from './lib/categorize.js';
import { fetchText } from './lib/http.js';
import { buildIcs } from './lib/ics.js';
import { buildOpeningHours, eventMatcher } from './lib/opening-hours.js';
import { normalize, shortHash, truncate } from './lib/text.js';
import { addDays, eventLastDay, fromPragueTime, pragueDay } from './lib/time.js';
import * as icalAdapter from './adapters/ical.js';
import * as ipoRssAdapter from './adapters/ipo-rss.js';
import * as wixEventsAdapter from './adapters/wix-events.js';
import * as nhjmopAdapter from './adapters/nhjmop.js';
import * as textProgramAdapter from './adapters/text-program.js';
import * as parishScheduleAdapter from './adapters/parish-schedule.js';
import * as canvaPosterAdapter from './adapters/canva-poster.js';

const ADAPTERS = {
  ical: icalAdapter,
  'ipo-rss': ipoRssAdapter,
  'wix-events': wixEventsAdapter,
  nhjmop: nhjmopAdapter,
  'text-program': textProgramAdapter,
  'parish-schedule': parishScheduleAdapter,
  'canva-poster': canvaPosterAdapter,
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');
const EVENTS_FILE = path.join(DATA_DIR, 'events.json');
const ICS_FILE = path.join(DATA_DIR, 'akce.ics');
// Čas běhu a stav zdrojů se mění při každém běhu → zvlášť, ať diff events.json ukazuje jen
// skutečné změny akcí. Do gitu nejde; workflow si ho před sběrem stáhne z webu.
const STATUS_FILE = path.join(DATA_DIR, 'status.json');
// otevírací doby (stránka oteviraci-doby.html) z config/opening-hours*.json + svátky
const OPENING_HOURS_FILE = path.join(DATA_DIR, 'opening-hours.json');
// zdroje, které se dlouho nedaří stáhnout (a zase fungují) → komentář do issue jako u nových akcí
const PROBLEMS_FILE = path.join(ROOT, 'source-problems.md');
const REPORT_AFTER_HOURS = 12;
// seznam nově přidaných akcí pro upozornění (workflow ho pošle jako komentář do issue → e-mail)
const ADDED_FILE = path.join(ROOT, 'added-events.md');
const SITE_URL = 'https://kalendar.prolidiostopovice.cz/';
// vlastní ikony akcí (#icon:ball-football) z knihovny Tabler Icons (https://tabler.io/icons, MIT);
// stažené se ukládají do public/icons/tabler a commitují s daty
const ICON_DIR = path.join(ROOT, 'public', 'icons', 'tabler');
const ICON_URL = (name) => `https://cdn.jsdelivr.net/npm/@tabler/icons@3.49.0/icons/outline/${name}.svg`;

const CALENDAR_NAME = 'Kalendář akcí v Ostopovicích';
const PAST_DAYS = 400; // jak dlouho držet proběhlé akce
const FUTURE_DAYS = 400; // jak daleko rozbalovat opakované akce
const ICS_PAST_DAYS = 60; // kolik proběhlých dní dávat do .ics kalendářů

const readJson = async (file, fallback) => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
};

const log = (...args) => console.log(...args);

/** Řádek „#link: https://…“ v popisu = odkaz na akci (hlavně pro vlastní Google kalendáře). */
function extractLink(description) {
  let url = '';
  // [^\S\n] = jakákoli mezera kromě konce řádku (Google Kalendář vkládá i nezlomitelné mezery)
  const text = String(description || '').replace(/^[^\S\n]*#link[^\S\n]*:[^\S\n]*(\S+)[^\S\n]*$/gim, (line, link) => {
    if (!url && /^https?:\/\//i.test(link)) url = link;
    return '';
  });
  return { url, description: text };
}

/** „#icon:ball-football“ v popisu = vlastní ikona akce (název z Tabler Icons). */
function extractIcon(description) {
  let icon = '';
  const text = String(description || '').replace(/(^|\s)#icon[^\S\n]*:[^\S\n]*([a-z0-9-]+)/gi, (match, space, name) => {
    if (!icon) icon = name.toLowerCase();
    return space;
  });
  return { icon, description: text };
}

/** „#img: https://…“ v popisu = obrázek k akci (plakát, upoutávka) — hlavně pro vlastní Google kalendáře. */
function extractImage(description) {
  let image = '';
  const text = String(description || '').replace(/(^|\s)#img[^\S\n]*:[^\S\n]*(\S+)/gi, (match, space, url) => {
    if (!image && /^https?:\/\//i.test(url)) image = url;
    return space;
  });
  return { image, description: text };
}

/**
 * „#source: obec“ v popisu = akce z Nezařazených / Připravovaných patří oficiálnímu zdroji (pořádá ji
 * obec, jen ji nezveřejnila). Vyhodnotí withSource; admin (overrides `source`) má přednost.
 */
function extractSource(description) {
  let source = null;
  const text = String(description || '').replace(/(^|\s)#source[^\S\n]*:[^\S\n]*([\p{L}0-9-]+)/giu, (match, space, name) => {
    if (source === null) source = normalize(name);
    return space;
  });
  return { source, description: text };
}

/**
 * „#place: senk“ v popisu = podnik akce (id z config/opening-hours.json, pomlčky nevadí: uvolejniku),
 * „#place: zadny“ = žádný (akce zůstane „Nezařazené“). Přednost před automatikou, admin má přednost před ním.
 */
function extractPlace(description) {
  let place = null;
  const text = String(description || '').replace(/(^|\s)#place[^\S\n]*:[^\S\n]*([\p{L}0-9-]+)/giu, (match, space, name) => {
    if (place === null) place = normalize(name);
    return space;
  });
  return { place, description: text };
}

/**
 * „#note: Koná se v sokolovně“ v popisu = poznámka u akce (do konce řádku), jako z adminu.
 * Uloží se jako `sourceNote`; poznámka z adminu ji přepíše (i prázdná = bez poznámky).
 */
function extractNote(description) {
  let note = '';
  const text = String(description || '').replace(/(^|\s)#note[^\S\n]*:[^\S\n]*([^\n]*)/giu, (match, space, value) => {
    if (!note) note = value.trim();
    return space;
  });
  return { note, description: text };
}

/**
 * „#dulezite“ v popisu = důležitá akce pro občany (svoz odpadu…): v seznamu zvýrazněná
 * i jako pravidelná, na stránce otevíracích dob nad přehledem dne.
 */
function extractImportant(description) {
  let important = false;
  const text = String(description || '').replace(/(^|\s)#(dulezite|důležité|important)(?![\p{L}\p{N}_-])/giu, (match, space) => {
    important = true;
    return space;
  });
  return { important, description: text };
}

/**
 * „#bezuvodu“ v popisu = akce se neukáže v nejbližších akcích na úvodu webu obce (embed-upcoming);
 * v kalendáři zůstává. V adminu checkbox „Nezobrazovat v nejbližších akcích“ (overrides upcomingHidden).
 */
function extractUpcomingHidden(description) {
  let upcomingHidden = false;
  const text = String(description || '').replace(/(^|\s)#(bez-?[uú]vodu|no-?upcoming)(?![\p{L}\p{N}_-])/giu, (match, space) => {
    upcomingHidden = true;
    return space;
  });
  return { upcomingHidden, description: text };
}

/** „#long“ v popisu = vícedenní akce se zobrazí jako dlouhodobá (tenká čára), i když je kratší než 8 dní. */
function extractLong(description) {
  let long = false;
  const text = String(description || '').replace(/(^|\s)#long\b/gi, (match, space) => {
    long = true;
    return space;
  });
  return { long, description: text };
}

/** Stáhne chybějící ikony akcí; neexistující ikonu (překlep v názvu) z akce odebere. */
async function ensureIcons(events) {
  await mkdir(ICON_DIR, { recursive: true });
  const missing = new Set();
  for (const name of new Set(events.map((e) => e.icon).filter(Boolean))) {
    const file = path.join(ICON_DIR, `${name}.svg`);
    try {
      await access(file);
    } catch {
      try {
        const svg = await fetchText(ICON_URL(name));
        if (!svg.includes('<svg')) throw new Error('není SVG');
        await writeFile(file, svg);
        log(`  ikona ${name}: stažena`);
      } catch (err) {
        missing.add(name);
        log(`✗ ikona ${name}: ${err.message}`);
      }
    }
  }
  for (const e of events) if (missing.has(e.icon)) delete e.icon;
}

function finalizeEvent(raw, source, rules, tagMap) {
  const noted = extractNote(raw.description);
  const important = extractImportant(noted.description);
  const upcomingTagged = extractUpcomingHidden(important.description);
  const longTagged = extractLong(upcomingTagged.description);
  const iconed = extractIcon(longTagged.description);
  const imaged = extractImage(iconed.description);
  const placed = extractPlace(imaged.description);
  const sourced = extractSource(placed.description);
  const linked = extractLink(sourced.description);
  const tagged = extractTags(linked.description, tagMap);
  const event = {
    id: `${source.id}-${shortHash(raw.uid)}`,
    source: source.id,
    title: raw.title,
    start: raw.start,
    end: raw.end || raw.start,
    allDay: Boolean(raw.allDay),
    location: raw.location || '',
    url: linked.url || raw.url || '',
    description: truncate(tagged.description),
    // obrázek z popisu (#img:) má přednost před obrázkem ze zdroje
    image: imaged.image || raw.image || '',
  };
  if (iconed.icon) event.icon = iconed.icon;
  if (noted.note) event.sourceNote = noted.note; // poznámka z #note: (applySourceRules z ní dělá note)
  if (placed.place !== null) event.placeTag = placed.place; // podnik z #place: (vyhodnotí assignPlaces)
  if (sourced.source !== null) event.sourceTag = sourced.source; // zdroj z #source: (vyhodnotí withSource)
  if (longTagged.long) event.long = true;
  if (important.important) event.important = true;
  if (upcomingTagged.upcomingHidden) event.upcomingHidden = true;
  if (raw.extra) event.extra = raw.extra;
  if (raw.recurring) event.recurring = true;
  if (raw.shortTitle) event.shortTitle = raw.shortTitle;
  // pevné kategorie z adaptéru (např. bohoslužby → Církev) mají stejnou váhu jako #štítky
  const fixed = [...(raw.categories || []), ...tagged.categories];
  if (fixed.length) event.tagCategories = [...new Set(fixed)];
  if (raw.cancelled || /^\W*zruseno\b/.test(normalize(raw.title))) event.cancelled = true;
  return applySourceRules(event, source, rules);
}

/**
 * Pravidla zdroje, která se počítají při každém běhu znovu (i u akcí z archivu):
 * kategorie a skrytí adresy u známých míst (knihovna, hřiště…).
 */
function applySourceRules(event, source, rules) {
  const e = { ...event };
  // archiv obsahuje akce už s ručními úpravami → vrátit původní hodnoty, úpravy se aplikují znovu
  for (const [field, originalField] of Object.entries(OVERRIDABLE)) {
    if (originalField in e) {
      // null = zdroj pole vůbec neměl (např. long)
      if (e[originalField] === null) delete e[field];
      else e[field] = e[originalField];
      delete e[originalField];
    }
  }
  for (const field of OVERRIDE_ONLY) delete e[field];
  if (e.sourceNote) e.note = e.sourceNote;
  // změněný zdroj (admin / #source:) se počítá při každém běhu znovu, viz withSource
  if ('originalSource' in e) {
    e.source = e.originalSource;
    delete e.originalSource;
  }
  if (e.feedTag) {
    delete e.feed;
    delete e.feedTag;
  }
  const hide = source.hideLocations || [];
  if (e.location && hide.some((pattern) => new RegExp(pattern, 'i').test(e.location))) e.location = '';
  e.categories = categorize(e, source, rules);
  return e;
}

// pole, která jde přepsat v overrides.json; původní hodnota se schová pod druhým jménem
const OVERRIDABLE = {
  title: 'originalTitle',
  location: 'originalLocation',
  // Podrobnosti (popis); '' = bez podrobností
  description: 'originalDescription',
  // vlastní obrázek / plakát z adminu ('' = bez obrázku); původní je ze zdroje nebo z #img: v popisu
  image: 'originalImage',
  // odkaz na akci z adminu ('' = bez odkazu); původní je ze zdroje nebo z #link: v popisu
  url: 'originalUrl',
  start: 'originalStart',
  end: 'originalEnd',
  allDay: 'originalAllDay',
  recurring: 'originalRecurring',
  // true = dlouhodobá akce (tenká čára), false = vždy plný pruh; bez pole rozhoduje délka (8+ dní)
  long: 'originalLong',
  // true = nezobrazovat v nejbližších akcích na úvodu webu obce (i z #bezuvodu v popisu)
  upcomingHidden: 'originalUpcomingHidden',
};
// pole, která vznikají jen z ručních úprav (ze zdroje nikdy nepřijdou); poznámka i z #note: (sourceNote);
// imageOffset = posun výřezu náhledu plakátu dolů (% výšky obrázku)
const OVERRIDE_ONLY = ['note', 'hidden', 'imageOffset'];
// razítko úpravy z adminu (zapisuje ho api-server)
const EDIT_STAMP = ['editedBy', 'editedAt'];

/**
 * Ruční úpravy z config/overrides.json:
 *   series["zdroj|Původní název"] — platí pro všechny termíny akce s tímto názvem (i budoucí)
 *   events["id"]                  — platí pro jeden konkrétní termín (má přednost)
 */
function applyOverrides(event, overrides) {
  const changes = {
    ...overrides.series?.[`${event.source}|${event.title}`],
    ...overrides.events?.[event.id],
  };
  // kdo a kdy úpravu udělal (editedBy/editedAt) patří jen do adminu, ne k akci
  for (const field of EDIT_STAMP) delete changes[field];
  if (!Object.keys(changes).length) return event;
  const result = { ...event, ...changes };
  result.source = event.source; // zdroj mění jen withSource (ověří, že cílový zdroj existuje)
  for (const [field, originalField] of Object.entries(OVERRIDABLE)) {
    if (field in changes && changes[field] !== event[field]) result[originalField] = event[field] ?? null;
  }
  if (!result.note) delete result.note;
  // ručně přejmenovaná akce: krátký název ze zdroje by v kalendáři ukazoval ten starý
  if (changes.title && !changes.shortTitle) delete result.shortTitle;
  return result;
}

/** Ruční úpravy akce (série podle původního zdroje a názvu + jeden termín). */
function overrideChanges(e, overrides) {
  return {
    ...overrides.series?.[`${e.originalSource || e.source}|${e.originalTitle || e.title}`],
    ...overrides.events?.[e.id],
  };
}

/**
 * Akce z Nezařazených / Připravovaných, kterou pořádá oficiální zdroj (obec, jen ji nezveřejnila):
 * admin (overrides `source`) nebo „#source: obec“ v popisu ji přesune pod ten zdroj — ikona, název,
 * filtr i .ics jako u jeho akcí. Původní zdroj zůstane v `originalSource` (id akce se nemění).
 * Admin může vybrat i původní zdroj (= ignorovat #source:). Neznámý zdroj se jen zaloguje.
 * „#source:“ s doplňkovým kanálem vlastního zdroje („#source: farnost-troubsko“ u Nezařazených)
 * dá akci jeho ikonu a název (`feed`, `feedTag`) — je zástupná: když kanál stejnou akci (název + den)
 * zveřejní, nahradí ji (dedupe). Pravidelné mše z Google kalendáře tak ustoupí oficiálním s úmyslem.
 */
function withSource(e, overrides, sources) {
  const own = e.source;
  const byId = Object.fromEntries(sources.map((s) => [s.id, s]));
  if (!byId[own]?.unofficial) return e;
  const official = (id) => byId[id] && !byId[id].unofficial && byId[id].enabled !== false && byId[id].display !== 'dayLabel';
  const changes = overrideChanges(e, overrides);
  const manual = 'source' in changes && (changes.source === own || official(changes.source)) ? changes.source : null;
  let tagged = null;
  let feed = null;
  if (e.sourceTag !== undefined) {
    const bare = (id) => id.replace(/-/g, '');
    tagged = sources.find((s) => official(s.id) && bare(s.id) === bare(e.sourceTag))?.id || null;
    if (!tagged && !e.feed) feed = byId[own].extraFeeds?.find((f) => bare(f.id) === bare(e.sourceTag)) || null;
    if (!tagged && !feed) log(`  ! #source: neznámý zdroj „${e.sourceTag}“ (${e.title})`);
  }
  const target = manual ?? tagged ?? own;
  if (target !== own) return { ...e, source: target, originalSource: own };
  return feed && manual === null ? { ...e, feed: feed.id, feedTag: true } : e;
}

/**
 * Akce z neoficiálních zdrojů (Nezařazené, Připravované) v podniku z config/opening-hours.json
 * s `eventPlace: true` (Šenk, Vechtrovna, U Volejníků): podle jeho `eventMatch` (místo, název) dostane
 * `place` → web u akce ukáže podnik s jeho ikonou místo „Nezařazené“ (ve filtrech zůstává pod zdrojem,
 * jako Farnost Troubsko). Oficiální zdroje (např. Klub seniorů u Volejníků) se nemění — pořádá je zdroj.
 * V Google kalendáři „#place: senk“ / „#place: zadny“ (placeTag) má přednost před automatikou.
 * Ručně z adminu (overrides.json `place`): id podniku, nebo '' = žádný (akce zůstane „Nezařazené“);
 * hodnota ze zdroje (#place: nebo automatika) se pak schová do `originalPlace` (null = žádná).
 * Vrací podniky pro events.json: [{ id, name, icon, link }].
 */
async function assignPlaces(events, sources, overrides) {
  const config = JSON.parse(await readFile(path.join(ROOT, 'config', 'opening-hours.json'), 'utf8'));
  const places = config.places.filter((p) => p.eventPlace && p.eventMatch)
    .map((p) => ({ ...p, match: eventMatcher(p.eventMatch) }));
  const unofficial = new Set(sources.filter((s) => s.unofficial).map((s) => s.id));
  for (const e of events) {
    delete e.place;
    delete e.originalPlace;
    if (!unofficial.has(e.source) || e.feed) continue;
    const auto = (e.placeTag !== undefined ? placeFromTag(e.placeTag, e.title) : null) ?? (places.find((p) => p.match(e))?.id || '');
    const changes = overrideChanges(e, overrides);
    const manual = 'place' in changes && (changes.place === '' || places.some((p) => p.id === changes.place));
    const place = manual ? changes.place : auto;
    if (place) e.place = place;
    if (manual && place !== auto) e.originalPlace = auto || null;
  }
  return places.map((p) => ({ id: p.id, name: p.name, icon: p.icon, link: p.web || null }));

  /** #place: → id podniku (bez ohledu na pomlčky: uvolejniku = u-volejniku), žádný = '', překlep = null (automatika). */
  function placeFromTag(tag, title) {
    if (['zadny', 'none', 'nezarazene', '-'].includes(tag)) return '';
    const bare = (id) => id.replace(/-/g, '');
    const found = places.find((p) => bare(p.id) === bare(tag));
    if (!found) log(`  ! #place: neznámý podnik „${tag}“ (${title})`);
    return found?.id ?? null;
  }
}

/** Klíč pro hledání stejné akce v různých zdrojích: název bez diakritiky a interpunkce + den. */
function dedupeKey(e) {
  return `${normalize(e.title).replace(/[^a-z0-9]+/g, ' ').trim()}|${e.allDay ? e.start : pragueDay(new Date(e.start))}`;
}

/** Stejná akce ve dvou zdrojích (stejný název a den) → necháme první podle pořadí zdrojů. */
function dedupe(events, sourceOrder) {
  const byKey = new Map();
  const sorted = [...events].sort((a, b) => sourceOrder[a.source] - sourceOrder[b.source]);
  const result = [];
  for (const e of sorted) {
    if (e.hidden) {
      result.push(e);
      continue;
    }
    const key = dedupeKey(e);
    const existing = byKey.get(key);
    // zástupná akce převedená pod kanál (#source: farnost-troubsko) ustoupí stejné akci z kanálu
    if (existing && existing.source === e.source && existing.feed && existing.feed === e.feed
      && Boolean(existing.feedTag) !== Boolean(e.feedTag)) {
      if (existing.feedTag) {
        result[result.indexOf(existing)] = e;
        byKey.set(key, e);
      }
      continue;
    }
    if (existing && existing.source !== e.source) {
      existing.alsoIn = [...new Set([...(existing.alsoIn || []), e.source])];
      continue;
    }
    byKey.set(key, e);
    result.push(e);
  }
  return result;
}

/**
 * Kdy se akce u nás poprvé objevila (pole `added`). Nový termín už známé opakované akce
 * (rozbalení řady o další měsíc) není nová akce — dostane čas, kdy přibyla celá řada.
 * Vrací akce, které jsou opravdu nové.
 */
function markAdded(events, previousEvents, now) {
  const prevById = new Map(previousEvents.map((e) => [e.id, e]));
  const seriesKey = (e) => `${e.source}|${e.originalTitle || e.title}`;
  const seriesAdded = new Map();
  for (const e of previousEvents) {
    if (!(e.originalRecurring ?? e.recurring) || !e.added) continue;
    const key = seriesKey(e);
    if (!seriesAdded.has(key) || e.added < seriesAdded.get(key)) seriesAdded.set(key, e.added);
  }
  const added = [];
  for (const e of events) {
    const prev = prevById.get(e.id);
    if (prev) {
      if (prev.added) e.added = prev.added;
    } else if ((e.originalRecurring ?? e.recurring) && seriesAdded.has(seriesKey(e))) {
      e.added = seriesAdded.get(seriesKey(e));
    } else {
      e.added = now.toISOString();
      added.push(e);
    }
  }
  return added;
}

const dayFormat = new Intl.DateTimeFormat('cs-CZ', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('cs-CZ', { timeZone: 'Europe/Prague', hour: 'numeric', minute: '2-digit' });

/**
 * Nová akce z oficiálního zdroje, která nahrazuje už dřív zobrazenou akci z neoficiálního zdroje
 * (Nezařazené, Připravované akce — `unofficial` v sources.json) → jména těch zdrojů, jinak [].
 */
function replacedSources(e, previousEvents, sourcesById) {
  if (sourcesById[e.source]?.unofficial) return [];
  const key = dedupeKey(e);
  const replaced = previousEvents
    .filter((p) => sourcesById[p.source]?.unofficial && !p.hidden && dedupeKey(p) === key)
    .map((p) => sourcesById[p.source].name);
  return [...new Set(replaced)];
}

/** Text upozornění na nové akce (Markdown pro komentář v GitHub issue). */
function addedReport(events, sourcesById, previousEvents = []) {
  const when = (e) => {
    if (e.allDay) {
      const [y, m, d] = e.start.split('-').map(Number);
      return dayFormat.format(new Date(Date.UTC(y, m - 1, d, 12)));
    }
    const start = new Date(e.start);
    const day = pragueDay(start).split('-').map(Number);
    return `${dayFormat.format(new Date(Date.UTC(day[0], day[1] - 1, day[2], 12)))} ${timeFormat.format(start)}`;
  };
  const lines = events.map((e) => {
    const title = e.url ? `[${e.title}](${e.url})` : e.title;
    const source = sourcesById[e.source]?.fullName || sourcesById[e.source]?.name || e.source;
    const replaced = replacedSources(e, previousEvents, sourcesById);
    const replaces = replaced.length ? ` – ⚠️ **nahrazuje akci ze zdroje ${replaced.join(', ')}**` : '';
    return `- **${when(e)}** – ${title} (${source}${e.recurring ? ', pravidelná' : ''})${replaces}`;
  });
  const replacedCount = events.filter((e) => replacedSources(e, previousEvents, sourcesById).length).length;
  const replacedNote = replacedCount
    ? `\n\n⚠️ ${replacedCount === 1 ? 'Jedna akce byla importována' : `Importované akce (${replacedCount}) jsou`} z oficiálního zdroje`
      + ` a ${replacedCount === 1 ? 'nahrazuje akci' : 'nahrazují akce'} z Nezařazených / Připravovaných akcí`
      + ' – zkontrolujte, zda neoficiální akci není potřeba upravit nebo smazat.'
    : '';
  return `Nově přidané akce (${events.length}):\n\n${lines.join('\n')}${replacedNote}\n\n${SITE_URL}\n`;
}

function problemsReport(failing, recovered, sourcesById) {
  const name = (st) => sourcesById[st.id]?.fullName || sourcesById[st.id]?.name || st.id;
  const time = (iso) => new Date(iso).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' });
  const parts = [];
  if (failing.length) {
    parts.push(`Zdroje, které se nedaří stáhnout déle než ${REPORT_AFTER_HOURS} h:`, '',
      ...failing.map((st) => `- **${name(st)}** – od ${time(st.failingSince)}${st.lastSuccess ? `, naposledy staženo ${time(st.lastSuccess)}` : ''}: ${st.error}`), '');
  }
  if (recovered.length) parts.push('Zase funguje:', '', ...recovered.map((st) => `- **${name(st)}**`), '');
  return `${parts.join('\n')}\n${SITE_URL}\n`;
}

const sortKey = (e) => {
  if (!e.allDay) return new Date(e.start).toISOString();
  const [y, m, d] = e.start.split('-').map(Number);
  return fromPragueTime(y, m, d).toISOString();
};

async function main() {
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
  const noFetch = process.argv.includes('--no-fetch');
  const { sources } = await readJson(path.join(ROOT, 'config', 'sources.json'));
  const categoriesConfig = await readJson(path.join(ROOT, 'config', 'categories.json'));
  const overrides = await readJson(path.join(ROOT, 'config', 'overrides.json'), { events: {}, series: {} });
  const previous = await readJson(EVENTS_FILE, { events: [], sources: [] });
  // stav zdrojů z minulého běhu; dřív byl přímo v events.json (fallback pro první běh)
  const previousStatus = (await readJson(STATUS_FILE, null))?.sources || previous.sources || [];
  const rules = buildRules(categoriesConfig);
  const tagMap = buildTagMap(categoriesConfig);

  const now = new Date();
  const today = pragueDay(now);
  const window = {
    from: new Date(now.getTime() - PAST_DAYS * 864e5),
    to: new Date(now.getTime() + FUTURE_DAYS * 864e5),
  };
  const oldestKept = addDays(today, -PAST_DAYS);

  const allEvents = [];
  const sourceStatus = [];
  let failures = 0;

  for (const source of sources) {
    if (source.enabled === false) continue;
    // i akce přesunuté pod jiný zdroj (originalSource) — patří sem a přesunou se znovu
    const prevEvents = previous.events.filter((e) => (e.originalSource || e.source) === source.id);
    const prevStatus = previousStatus.find((s) => s.id === source.id) || {};
    const status = { id: source.id, lastSuccess: prevStatus.lastSuccess || null, ok: true, error: null, count: 0 };
    let fresh = null;

    if (!noFetch && (!only || only === source.id)) {
      const adapter = ADAPTERS[source.type];
      try {
        if (!adapter) throw new Error(`Neznámý typ zdroje: ${source.type}`);
        const raw = await adapter.fetchEvents(source, { ...window, log });
        const prevFuture = prevEvents.filter((e) => eventLastDay(e) >= today).length;
        if (!raw.length && prevFuture > 0 && !source.allowEmpty) {
          throw new Error('Zdroj nevrátil žádné akce, i když dřív nějaké měl (změnil se web?)');
        }
        fresh = raw.map((r) => finalizeEvent(r, source, rules, tagMap));
        status.lastSuccess = now.toISOString();
      } catch (err) {
        failures += 1;
        status.ok = false;
        status.error = err.message;
        log(`✗ ${source.id}: ${err.message}`);
      }

      // doplňkové zdroje, jejichž akce patří pod tento zdroj (např. bohoslužby v kapli pod „Nezařazené“)
      if (fresh) {
        for (const feed of source.extraFeeds || []) {
          try {
            const adapter = ADAPTERS[feed.type];
            if (!adapter) throw new Error(`Neznámý typ zdroje: ${feed.type}`);
            const raw = await adapter.fetchEvents(feed, { ...window, log });
            fresh.push(...raw.map((r) => ({ ...finalizeEvent(r, source, rules, tagMap), feed: feed.id })));
            log(`  + ${feed.id}: ${raw.length}`);
          } catch (err) {
            // selhání doplňku nesmí smazat jeho akce: necháme poslední stažené (proběhlé řeší archiv níž)
            fresh.push(...prevEvents.filter((e) => e.feed === feed.id && eventLastDay(e) >= today));
            status.ok = false;
            status.error = `${feed.name || feed.id}: ${err.message}`;
            log(`✗ ${source.id} / ${feed.id}: ${err.message}`);
          }
        }
      }
    } else {
      status.ok = prevStatus.ok ?? true;
      status.error = prevStatus.error ?? null;
    }
    // od kdy zdroj nepřetržitě selhává a jestli už o tom šlo upozornění
    if (!status.ok) {
      status.failingSince = prevStatus.failingSince || now.toISOString();
      status.reported = Boolean(prevStatus.reported);
    }
    if (status.ok && prevStatus.reported) status.recovered = true;

    let events;
    if (fresh) {
      // nově stažené + proběhlé akce z archivu, které už zdroj nevypisuje
      const freshIds = new Set(fresh.map((e) => e.id));
      const archived = prevEvents.filter((e) => !freshIds.has(e.id) && eventLastDay(e) < today);
      events = [...fresh, ...archived.map((e) => applySourceRules(e, source, rules))];
      log(`✓ ${source.id}: ${fresh.length} ze zdroje, ${archived.length} z archivu`);
    } else {
      events = prevEvents.map((e) => applySourceRules(e, source, rules));
    }

    events = events
      .filter((e) => eventLastDay(e) >= oldestKept)
      .map((e) => withSource(applyOverrides(e, overrides), overrides, sources));
    // skryté akce zůstávají v datech (admin je musí umět znovu zobrazit), web a .ics je vynechají
    status.count = events.length;
    sourceStatus.push(status);
    allEvents.push(...events);
  }

  const sourceOrder = Object.fromEntries(sources.map((s, i) => [s.id, i]));
  const events = dedupe(allEvents, sourceOrder).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const newlyAdded = markAdded(events, previous.events, now);
  await ensureIcons(events);
  const eventPlaces = await assignPlaces(events, sources, overrides);

  const publicSources = sources
    .filter((s) => s.enabled !== false)
    .map(({ id, name, fullName, shortName, village, icon, color, link, type, display, adminRefresh, extraFeeds, icsLocation, unofficial }) => ({
      id, name, fullName: fullName || name, shortName: shortName || name, village, icon, color, link: link || null, type, display: display || 'events', adminRefresh: Boolean(adminRefresh), icsLocation: icsLocation || null,
      // neoficiální zdroj (Nezařazené, Připravované): u akce z oficiálního zdroje se „(i …)“ neukazuje
      unofficial: Boolean(unofficial),
      // doplňkové zdroje (jen pro patičku webu)
      feeds: (extraFeeds || []).map((f) => ({ id: f.id, fullName: f.fullName || f.name, icon: f.icon || null, link: f.link || f.url || null })),
    }));

  const output = {
    calendarName: CALENDAR_NAME,
    sources: publicSources,
    categories: categoriesConfig.categories.map(({ id, label, shortLabel, color, icon }) => ({ id, label, shortLabel: shortLabel || label, color, icon })),
    // podniky s vlastní ikonou u akcí (Nezařazené / Připravované v Šenku, Vechtrovně…), viz assignPlaces
    places: eventPlaces,
    events,
  };

  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(EVENTS_FILE, JSON.stringify(output, null, 1) + '\n');

  const sourcesById = Object.fromEntries(sources.map((s) => [s.id, s]));
  await buildOpeningHours({ root: ROOT, outFile: OPENING_HOURS_FILE, events, sourcesById, today, log });
  const reportBefore = now.getTime() - REPORT_AFTER_HOURS * 3600e3;
  const failing = sourceStatus.filter((st) => !st.ok && !st.reported && Date.parse(st.failingSince) < reportBefore);
  const recovered = sourceStatus.filter((st) => st.recovered);
  failing.forEach((st) => { st.reported = true; });
  await rm(PROBLEMS_FILE, { force: true });
  if (failing.length || recovered.length) {
    await writeFile(PROBLEMS_FILE, problemsReport(failing, recovered, sourcesById));
    log(`Upozornění na zdroje: ${failing.length} nefunkčních, ${recovered.length} zase funguje (${path.basename(PROBLEMS_FILE)})`);
  }
  await writeFile(STATUS_FILE, JSON.stringify({
    generatedAt: now.toISOString(),
    sources: sourceStatus.map(({ recovered: _, ...st }) => st),
  }, null, 1) + '\n');
  const categoryLabels = Object.fromEntries(categoriesConfig.categories.map((c) => [c.id, c.label]));
  // do .ics jen akce (ne svátky) a jen nedávné a budoucí — kalendáře v telefonu nepotřebují rok historie
  const icsFrom = addDays(today, -ICS_PAST_DAYS);
  const icsEvents = events.filter((e) => !e.hidden && sourcesById[e.source]?.display !== 'dayLabel' && eventLastDay(e) >= icsFrom);
  await writeFile(ICS_FILE, buildIcs(icsEvents, { name: CALENDAR_NAME, sourcesById, categoryLabels }));
  // samostatný kalendář pro každou kategorii (kdo chce jen „Pro děti“, odebírá jen ten)
  for (const category of categoriesConfig.categories) {
    const list = icsEvents.filter((e) => e.categories.includes(category.id));
    await writeFile(path.join(DATA_DIR, `akce-${category.id}.ics`),
      buildIcs(list, { name: `${CALENDAR_NAME} – ${category.label}`, sourcesById, categoryLabels }));
  }

  // upozornění jen na viditelné nadcházející akce; při prvním běhu (bez předchozích dat) nic
  const notify = newlyAdded.filter((e) => !e.hidden && sourcesById[e.source]?.display !== 'dayLabel' && eventLastDay(e) >= today);
  await rm(ADDED_FILE, { force: true });
  if (notify.length && previous.events.length) {
    await writeFile(ADDED_FILE, addedReport(notify, sourcesById, previous.events));
    log(`Nové akce: ${notify.length} (${path.basename(ADDED_FILE)})`);
  }

  log(`Hotovo: ${events.length} akcí, ${failures} zdrojů selhalo.`);
  // Selhání jednoho zdroje nemá shodit celé nasazení; jen když selžou všechny.
  if (failures && failures === sourceStatus.filter((s) => !only || s.id === only).length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
