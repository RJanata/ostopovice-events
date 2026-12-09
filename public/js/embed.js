// Vložený kalendář / otevírací doby (embed*.html) na cizí stránce:
// 1) Rámeček se neumí sám natáhnout podle obsahu, proto po každé změně výšky (načtení, filtry,
//    přepnutí měsíce, změna šířky) pošle rodičovské stránce zprávu a ta si iframe nastaví.
// 2) Odkazy mezi kalendářem a otevíracími dobami (např. „Změna otevírací doby“) vedou na stránky
//    webu, do kterého jsme vložení — jejich adresy pošle rodičovská stránka ve zprávě „ping“.
//    Bez ní se odkazy otevřou na kalendar.prolidiostopovice.cz v novém okně.
// Kód pro rodičovskou stránku je v embed-demo/snippet-*.html.
(function () {
  // písmo na zkoušku: ?font=sofia (jen lokální ukázka), jinak systémové (css/style.css)
  var font = new URLSearchParams(location.search).get('font');
  if (font === 'sofia') document.documentElement.dataset.font = font;
  if (window.parent === window) return; // otevřeno samostatně, ne v rámečku
  var last = 0;
  var pages = null; // { calendar: 'https://…/kalendar-akci', hours: 'https://…/oteviraci-doby' }

  function report() {
    var height = Math.ceil(document.body.getBoundingClientRect().height);
    if (height === last) return;
    last = height;
    window.parent.postMessage({ type: 'ostopovice-calendar:height', height: height }, '*');
  }

  document.addEventListener('DOMContentLoaded', function () {
    new ResizeObserver(report).observe(document.body);
    report();
  });
  // Pojistka: v rámečku z JINÉHO webu (kalendar.prolidiostopovice.cz na www.ostopovice.cz) Chrome
  // ResizeObserver po prvním hlášení nedoručoval → výšku navíc kontrolovat v intervalu
  // (zpráva odejde jen při změně, takže to nic nestojí).
  window.addEventListener('load', report);
  setInterval(function () { if (document.body) report(); }, 500);

  // Písmo Sofia Pro (web obce) z adresy, kterou pošle rodičovská stránka (data-sofia-fonts): placené
  // písmo u nás být nesmí, rodič ho má. Jeho server musí pro naši doménu poslat
  // Access-Control-Allow-Origin, jinak prohlížeč písmo nepustí a zůstane systémové.
  var SOFIA = [['300', '', '300.woff2'], ['400', '', '400.woff2'], ['400', 'italic', '400-italic.woff2'],
    ['500', '', '500.woff2'], ['600', '', '600.woff'], ['700', '', '700.woff2']];
  function useSofia(base) {
    var url;
    try { url = new URL(base); } catch (e) { return; }
    // https, nebo lokální ukázka: localhost, adresa v domácí síti (tablet na 192.168.x.x),
    // případně stejná adresa jako rámeček (ukázka s přibaleným kalendářem)
    var local = url.hostname === 'localhost' || /^(192\.168|10)\./.test(url.hostname) || url.origin === location.origin;
    if (url.protocol !== 'https:' && !local) return;
    if (document.getElementById('sofia-fonts')) return;
    var css = SOFIA.map(function (f) {
      var href = new URL(f[2], url).href.replace(/["\\]/g, '');
      return '@font-face{font-family:"Sofia Pro";font-weight:' + f[0] + (f[1] ? ';font-style:' + f[1] : '')
        + ';font-display:swap;src:url("' + href + '") format("' + (/\.woff2$/.test(f[2]) ? 'woff2' : 'woff') + '")}';
    }).join('\n');
    var style = document.createElement('style');
    style.id = 'sofia-fonts';
    style.textContent = css;
    document.head.append(style);
    document.documentElement.dataset.font = 'sofia';
  }

  // otevřený obrázek akce: rámeček si ztmaví sám sebe (::backdrop), zbytek stránky ztmaví rodič;
  // klepnutí do jeho ztmavení obrázek zavře (zpráva close-image)
  document.addEventListener('embed:shade', function (ev) {
    window.parent.postMessage({ type: 'ostopovice-calendar:shade', on: !!ev.detail }, '*');
  });

  // Novější snippet (ping s lightbox: true) ukáže obrázek akce sám přes celé okno stránky obce;
  // dialog v rámečku by byl jen tak velký, jak velká část rámečku je zrovna vidět (app.js openImage).
  // Starý snippet lightbox nehlásí → dialog v rámečku + ztmavení výše.
  document.addEventListener('embed:image', function (ev) {
    var d = ev.detail;
    window.parent.postMessage({ type: 'ostopovice-calendar:image', src: d.src, title: d.title,
      placeholder: d.placeholder, ratio: d.ratio }, '*');
  });
  // zvětšený náhled plakátu přesahuje dole obsah rámečku o `below` px → rodič rámeček na tu chvíli
  // prodlouží (0 = zpět); starý snippet zprávu nezná a přesah zůstane oříznutý
  document.addEventListener('embed:overflow', function (ev) {
    window.parent.postMessage({ type: 'ostopovice-calendar:overflow', below: ev.detail || 0 }, '*');
  });
  // Esc stisknutý, když je fokus ještě v rámečku (po klepnutí na náhled) → rodič obrázek zavře
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && window.embedLightbox) window.parent.postMessage({ type: 'ostopovice-calendar:image-close' }, '*');
  });

  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent || !ev.data) return;
    if (ev.data.type === 'ostopovice-calendar:close-image') {
      document.querySelectorAll('dialog[open]').forEach(function (d) { d.close(); });
      return;
    }
    if (ev.data.type !== 'ostopovice-calendar:ping') return;
    if (ev.data.pages) pages = ev.data.pages;
    if (ev.data.lightbox === true) window.embedLightbox = true;
    // rodič hlásí, zda má stránka rozložení pro počítač (velikost písma jako jeho boxy)
    if (typeof ev.data.wide === 'boolean') document.documentElement.classList.toggle('embed--wide', ev.data.wide);
    if (typeof ev.data.sofiaFonts === 'string') useSofia(ev.data.sofiaFonts);
    last = 0;
    report();
  });

  // odkaz na naši stránku → stejná stránka na webu rodiče (celé okno, ne rámeček)
  document.addEventListener('click', function (ev) {
    var link = ev.target.closest && ev.target.closest('a[href]');
    if (!link || !pages) return;
    var url = new URL(link.href);
    if (url.origin !== location.origin) return;
    var path = url.pathname.replace(/\.html$/, '');
    var page = /\/(embed-)?oteviraci-doby$/.test(path) ? pages.hours
      : /\/(index|embed)?$/.test(path) ? pages.calendar : null;
    if (!page) return;
    link.href = page.split('#')[0] + url.hash;
    link.target = '_top';
  }, true);
})();
