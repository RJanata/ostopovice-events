'use strict';

// Výpočet otevírací doby v konkrétní den — společné pro stránku otevíracích dob (opening-hours.js)
// a pro náhled ve správě výjimek (admin-hours.js). Dny jako "YYYY-MM-DD", časy "HH:MM".
window.OpeningHours = (function () {
  const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const DAY_SHORT = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];

  const keyToDate = (key) => new Date(`${key}T00:00:00Z`);
  const addDays = (key, n) => { const d = keyToDate(key); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const weekdayIndex = (key) => (keyToDate(key).getUTCDay() + 6) % 7; // pondělí = 0
  const formatShort = (key) => `${Number(key.slice(8))}. ${Number(key.slice(5, 7))}.`;
  const toMinutes = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
  const formatTime = (hhmm) => hhmm.replace(/^0(?=\d)/, '');

  /** ISO číslo týdne (sudý / lichý týden u sběrného dvora). */
  function isoWeek(key) {
    const d = keyToDate(key);
    d.setUTCDate(d.getUTCDate() + 3 - weekdayIndex(key)); // čtvrtek téhož týdne určuje rok i číslo týdne
    const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
    return Math.ceil(((d - yearStart) / 864e5 + 1) / 7);
  }

  /** Pravidelná doba platná v daný den (sezóny „duben–říjen“ apod., i přes Nový rok). */
  function regularHours(place, day) {
    if (!place.seasons) return { hours: place.hours, season: null };
    const md = day.slice(5);
    const season = place.seasons.find((s) => (s.from <= s.to ? md >= s.from && md <= s.to : md >= s.from || md <= s.to));
    return { hours: season?.hours || {}, season };
  }

  /** Položky pravidelné doby platné v daný den (sudý/lichý týden), null = neznámé. */
  function regularItems(place, day) {
    const { hours } = regularHours(place, day);
    if (!hours) return null;
    const week = isoWeek(day);
    return (hours[DAYS[weekdayIndex(day)]] || [])
      .map((item) => (typeof item === 'string' ? { time: item } : item))
      .filter((item) => !item.weeks || (item.weeks === 'even') === (week % 2 === 0));
  }

  /** Pravidelné intervaly v daný den: [{ from, to, note }], prázdné = zavřeno, null = neznámé. */
  function regularIntervals(place, day) {
    const items = regularItems(place, day);
    return items && items.filter((item) => item.time)
      .map((item) => ({ from: item.time.split('-')[0], to: item.time.split('-')[1], note: item.note || '' }));
  }

  /** Poznámka k běžně zavřenému dni: položka bez `time` ({ "weeks": "odd", "note": "(lichý týden)" }). */
  function closedNote(place, day) {
    const items = regularItems(place, day);
    if (!items || items.some((item) => item.time)) return '';
    return items.map((item) => item.note).filter(Boolean).join(' ');
  }

  /** Výjimka platná pro místo v daný den (exceptions s places, starší tvar s place). */
  function exceptionOn(exceptions, place, day) {
    return exceptions.find((x) => (x.places || [x.place]).includes(place.id) && day >= x.from && day <= (x.to || x.from)) || null;
  }

  const exceptionIntervals = (exception) => exception.hours.map((t) => ({ from: t.split('-')[0], to: t.split('-')[1] }));

  const sameIntervals = (a, b) => Boolean(a && b) && a.length === b.length
    && a.every((i, n) => i.from === b[n].from && i.to === b[n].to);

  /**
   * Intervaly v daný den včetně výjimky: { exception, intervals }. Výjimka, která nic nemění
   * (hromadné „zavřeno“ o Vánocích u místa, které má ten den zavřeno i běžně), se nepočítá.
   */
  function hoursOn(exceptions, place, day) {
    const regular = regularIntervals(place, day);
    const exception = exceptions.find((x) => (x.places || [x.place]).includes(place.id)
      && day >= x.from && day <= (x.to || x.from) && !sameIntervals(exceptionIntervals(x), regular));
    return exception
      ? { exception, intervals: exceptionIntervals(exception) }
      : { exception: null, intervals: regular };
  }

  /** Mění výjimka u místa v některém dni od–do (včetně) otevírací dobu? */
  function exceptionChanges(exception, place, from = exception.from, to = exception.to || exception.from) {
    for (let day = from; day <= to; day = addDays(day, 1)) {
      if (hoursOn([exception], place, day).exception) return true;
    }
    return false;
  }

  /**
   * Prodejny nad 200 m² o státních svátcích (zákon č. 223/2016 Sb., o prodejní době):
   * zavřeno 1. 1., Velikonoční pondělí, 8. 5., 28. 9., 28. 10., 25. a 26. 12.; Štědrý den jen do 12:00;
   * ostatní svátky (Velký pátek, 1. 5., 5. a 6. 7., 17. 11.) otevřeno.
   * holiday = názvy svátků toho dne (null = není svátek) → { closed, notice, text } nebo null;
   * notice = zkrácená doba (Štědrý den) → žlutě jako Silvestr.
   */
  const SHOPS_CLOSED = ['01-01', '05-08', '09-28', '10-28', '12-25', '12-26'];
  function bigShops(day, holiday) {
    if (!holiday?.length) return null;
    const md = day.slice(5);
    if (md === '12-24') return { closed: false, notice: true, text: 'Prodejny nad 200 m² otevřeny jen do 12:00' };
    if (SHOPS_CLOSED.includes(md) || holiday.some((name) => /velikono[cč]n[ií] pond[eě]l[ií]/i.test(name))) {
      return { closed: true, text: 'Prodejny nad 200 m² zavřeny' };
    }
    return { closed: false, text: 'Prodejny nad 200 m² otevřeny' };
  }

  /**
   * Upozornění ke dni, který není státní svátek, ale prodejny mají jinou dobu (žlutě):
   * Silvestr — obchody obvykle zavírají dříve. → { label, text } nebo null.
   */
  function dayNotice(day) {
    if (day.slice(5) === '12-31') return { label: 'Silvestr', text: 'Prodejny mají zkrácenou otevírací dobu' };
    return null;
  }

  return {
    bigShops, dayNotice, DAYS, DAY_SHORT, keyToDate, addDays, weekdayIndex, formatShort, toMinutes, formatTime,
    isoWeek, regularHours, regularIntervals, closedNote, exceptionOn, exceptionIntervals, hoursOn, exceptionChanges,
  };
})();
