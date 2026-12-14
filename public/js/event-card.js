'use strict';

// Karta akce a pomocné funkce k ní — společné pro kalendář (js/app.js) i správu akcí (js/admin.js),
// aby se akce v editoru správy vykreslila přesně jako na webu. Data (zdroje, kategorie, dnešek…)
// dodá stránka přes EventCard.configure(); hodnoty se čtou až při vykreslení.

(() => {
  const TIME_ZONE = 'Europe/Prague';
  const LONG_EVENT_DAYS = 8; // od této délky je akce „dlouhodobá“ (výstavy): v měsíci tenká čára, ve výpisu zvlášť

  let ctx = { sourcesById: {}, placesById: {}, categoriesById: {}, today: '', isEmbed: false, icsLinks: false };
  const configure = (next) => { ctx = next; };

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

  /**
   * Zdroj akce pro zobrazení: akce z doplňkového zdroje (extraFeeds, např. bohoslužby farnosti
   * Troubsko u Nezařazených) má jeho ikonu a název, jinak zdroj, pod který patří.
   */
  function eventSource(e, fallback = {}) {
    const source = ctx.sourcesById[e.source] || fallback;
    const feed = e.feed && source.feeds?.find((f) => f.id === e.feed);
    if (feed) return { ...source, name: feed.fullName || source.name, icon: feed.icon || source.icon };
    // podnik (Šenk, Vechtrovna…) u neoficiální akce: jeho název a ikona místo „Nezařazené“
    const place = e.place && ctx.placesById[e.place];
    return place ? { ...source, name: place.name, icon: place.icon || source.icon } : source;
  }

  function sourceIcon(source, small = false) {
    return `<span class="source-icon${small ? ' source-icon--small' : ''}"><img src="icons/${escapeHtml(source.icon)}" alt=""></span>`;
  }

  /** Barva akce = barva první kategorie (kromě Ostatní), jinak zdroje. */
  function eventColor(e) {
    const category = ctx.categoriesById[e.categories.find((id) => id !== 'ostatni')];
    return category?.color || ctx.sourcesById[e.source]?.color || '#888';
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
    const day = e._first < ctx.today && e._last >= ctx.today ? ctx.today : e._first; // probíhající vícedenní akce: dnešek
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
    const classes = ['event-strip', e.cancelled && 'event--cancelled', e._last < ctx.today && 'event--past'].filter(Boolean).join(' ');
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
   * edit: karta v editoru správy akcí (js/admin.js) — části mají data-edit="pole", název není odkaz
   * (odkaz má vlastní tlačítko), podrobnosti jsou rozbalené a chybějící části nabídne řádek „+ …“.
   */
  function eventCard(e, day, { withDate = false, calendarLink = false, edit = false } = {}) {
    if (e.important && !withDate && !edit) return importantCard(e, day);
    const field = (name) => (edit ? ` data-edit="${name}"` : '');
    const source = eventSource(e, { name: e.source, color: '#888', icon: 'test.svg' });
    const tags = e.categories
      .map((id) => ctx.categoriesById[id])
      .filter(Boolean)
      .map((c) => `<span class="tag" style="--chip-color:${escapeHtml(c.color)}">${categoryIcon(c)}${escapeHtml(c.label)}</span>`)
      .join('');
    // calendarLink: bez webu u zdroje vede název do kalendáře, jinak (i na úvodu obce) na web pořadatele;
    // ve vložených verzích (kalendář i úvod obce) bez ikony odkazu
    const title = edit
      ? `<span${field('title')}>${escapeHtml(e.title)}</span>${e.url ? `<button type="button" class="event__edit-link"${field('url')} title="Odkaz: ${escapeHtml(e.url)}" aria-label="Upravit odkaz">${ICON_LINK}</button>` : ''}`
      : e.url
        ? `<a href="${escapeHtml(e.url)}" target="_blank" rel="noopener">${escapeHtml(e.title)}${calendarLink || ctx.isEmbed ? '' : `⁠${ICON_LINK}`}</a>`
        : calendarLink
          ? `<a href="./#d=${escapeHtml(day)}" title="Zobrazit v kalendáři akcí">${escapeHtml(e.title)}</a>`
          : escapeHtml(e.title);
    // akce z oficiálního zdroje: „(i Nezařazené / Připravované)“ nepsat, neoficiální akci nahradila
    const alsoIn = (e.alsoIn || [])
      .filter((id) => isUnofficial(source) || !isUnofficial(ctx.sourcesById[id]))
      .map((id) => ctx.sourcesById[id]?.name).filter(Boolean);
    // podrobnosti stejné jako název web neukazuje; v editoru ano, ať jdou upravit
    const hasDescription = e.description && (edit || normalize(e.description) !== normalize(e.title));
    const description = hasDescription
      ? `<details class="event__details"${edit ? ' open' : ''}><summary>Podrobnosti</summary><p${field('description')}>${linkify(e.description)}</p></details>` : '';
    const classes = ['event', e.important && 'event--important', e.cancelled && 'event--cancelled', e._last < ctx.today && 'event--past', withDate && 'event--dated', e.image && 'event--image', edit && 'event--edit'].filter(Boolean).join(' ');
    // editor: celodenní jednodenní akce čas nemá → aspoň popisek, ať je na co kliknout
    const time = timeLabel(e, day) || (edit ? '<span class="when"><span class="when__from event__edit-empty">celý den</span></span>' : '');
    const missing = edit ? [
      !e.location && ['location', 'místo'],
      !e.url && ['url', 'odkaz'],
      !e.image && ['image', 'obrázek'],
      !e.note && ['note', 'poznámka'],
      !e.description && ['description', 'podrobnosti'],
    ].filter(Boolean) : [];

    return `
      <article class="${classes}" style="--icon-color:${escapeHtml(source.color)}">
        <div class="event__time"${field('when')}>${withDate ? dateBadge(e) : ''}${time}</div>
        <div class="event__body">
          ${ctx.icsLinks && !edit ? `<div class="event__aside">
            <button type="button" class="event__ics" data-ics-event="${escapeHtml(e.id)}" title="Stáhnout akci do kalendáře" aria-label="Stáhnout akci do kalendáře">
              <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4M12 12.5v5M9.5 15l2.5 2.5 2.5-2.5"/></svg>
            </button>
          </div>` : ''}
          <h3 class="event__title">${eventIcon(e)}${title}</h3>
          ${edit ? `<div class="event__when"${field('when')}>${time}</div>` : mobileWhen(e, day)}
          <div class="event__meta">
            <span class="event__source"${field('source')}>${sourceIcon(source, true)}${escapeHtml(source.name)}${alsoIn.length ? ` (i ${escapeHtml(alsoIn.join(', '))})` : ''}</span>
            ${e.location ? `<span class="event__location"${field('location')}>${ICON_PIN}${escapeHtml(e.location)}</span>` : ''}
            <span class="event__tags"${field('categories')}>${tags}</span>
          </div>
          ${e.note ? `<p class="event__note"${field('note')}>${linkify(e.note)}</p>` : ''}
          ${description}
          ${missing.length ? `<div class="event__edit-add">${missing.map(([name, label]) => `<button type="button"${field(name)}>+ ${label}</button>`).join('')}</div>` : ''}
        </div>
        ${imageThumb(e, ctx.isEmbed ? 400 : 200, edit)}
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

  // size: zmenšenina náhledu (Wix); ve vložené verzi je náhled 200 px široký a vysoký jako řádek → větší
  // edit: v editoru správy klik na náhled obrázek upravuje (data-edit), neotevírá
  function imageThumb(e, size = 200, edit = false) {
    if (!e.image) return '';
    if (edit) {
      return `<button type="button" class="event__image" data-edit="image" title="Upravit obrázek" aria-label="Upravit obrázek">`
        + `<img src="${escapeHtml(imageUrl(e.image, size))}" alt="" decoding="async" referrerpolicy="no-referrer"></button>`;
    }
    return `<button type="button" class="event__image" data-image="${escapeHtml(imageUrl(e.image, 1600))}" data-image-title="${escapeHtml(e.title)}" title="Zobrazit obrázek" aria-label="Zobrazit obrázek k akci">`
      + `<img src="${escapeHtml(imageUrl(e.image, size))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>`;
  }

  // malá ikonka za odkazem v nadpisu akce (vidět, že jde kliknout); spojovač \u2060 ji drží u posledního slova
  // ikona místa: klasický „pin“ (obrácená kapka) místo emoji 📍
  const ICON_PIN = '<svg class="pin-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M12 21.5s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
  const ICON_LINK = '<svg class="link-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>';

  window.EventCard = {
    configure,
    dayKey,
    addDays,
    keyToDate,
    formatDay,
    formatShortDate,
    timeFormatter,
    normalize,
    escapeHtml,
    linkify,
    prepareEvent,
    eventDays,
    eventSource,
    sourceIcon,
    eventColor,
    eventIcon,
    categoryIcon,
    mobileWhen,
    timeLabel,
    dateBadge,
    importantCard,
    isUnofficial,
    eventCard,
    imageUrl,
    fitThumb,
    dropThumb,
    imageThumb,
    ICON_PIN,
    ICON_LINK,
    LONG_EVENT_DAYS,
  };
})();
