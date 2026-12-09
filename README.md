# Kalendář akcí v Ostopovicích

Souhrnný kalendář obecních, kulturních a sportovních akcí z více zdrojů na jednom místě.
Statický web (HTML + CSS + JS) na GitHub Pages, data přegeneruje GitHub Action třikrát denně.
Běží na https://kalendar.prolidiostopovice.cz.

```
zdroje (RSS, Wix, rozpis hřiště, Google iCal)
   → scripts/collect.js  (Node, GitHub Action 3× denně)
   → public/data/events.json + public/data/akce.ics
   → statický web public/ (filtry podle zdroje a typu akce, seznam a měsíc)
```

## Zdroje

| Zdroj | Typ adaptéru | Jak se čte |
|---|---|---|
| Obec Ostopovice | `ipo-rss` | RSS kalendáře akcí (redakční systém IPO). Jen datum, bez času → celodenní akce. Feed má jen nadcházející akce, proběhlé drží náš archiv. |
| Knihovna Ostopovice | `wix-events` | Veřejné Wix Events API (token návštěvníka z `/_api/v1/access-tokens`). Vrací i všechny termíny opakovaných akcí a proběhlé akce. Záloha: seznam vložený ve stránce (omezený). |
| Klub seniorů | `text-program` | Program jako prostý text: řádek s datem („31. ledna 2026 \| sobota“, i rozsahy) a pod ním položky s pomlčkou. Čas („od 16:00“) a známá místa (`options.places`) se vytáhnou zvlášť. Položky bez data se přeskočí. **Každý rok je potřeba přepsat `url` na `program-<rok>.html`.** |
| MŠ/ZŠ Ostopovice | `canva-poster` | Měsíční plakát akcí ZŠ v Canvě. Odkaz se při každém běhu hledá na stránce Aktuality podle textu „akce ZŠ“ (škola může plakát vyměnit). Z dat vložených ve stránce Canvy se berou jen akce s ikonkou „pro veřejnost“ (`options.markerImage`), párují se podle polohy ikonky u řádku s datem. Rok z nadpisu stránky („říjen 2026“), čas z popisu („od 17.00“, „13:30 do 14:00“). `latestPageOnly: true` = jen nejnovější měsíc plakátu. Kategorie vždy Pro děti. |
| TJ Sokol Ostopovice | `nhjmop` | Rozpis hřiště z nhjmop.cz (domácí utkání národní házené, celá sezóna). |
| Státní svátky | `ical` | Google iCal; jen „Státní svátek“, zobrazují se jako popisek dne (`display: dayLabel`). |
| Nezařazené | `ical` | Vlastní Google kalendář (opakované události jen na tento a příští měsíc, `recurringMonths`) pro akce v obci, které nepatří pod žádný jiný zdroj (`allowEmpty`, `adminRefresh`). Navíc doplňkový zdroj (`extraFeeds`) **Farnost Troubsko** (`parish-schedule`): z týdenního pořadu bohoslužeb jen ty v kapli Ostopovice, kategorie Církev. Selhání doplňku nesmaže jeho poslední akce. |
| Připravované akce | `ical` | Vlastní Google kalendář se zástupnými akcemi; skutečný zdroj se stejnou akcí má přednost. |

## Konfigurace

- **`config/sources.json`** — seznam zdrojů. Nový Google kalendář = zkopírovat blok `pripravovane`,
  změnit `id`, `name`, `url` (veřejná adresa ve formátu iCal), `icon` a `color`.
  - `categories` — kategorie, které dostane každá akce zdroje (Sokol → Pohyb)
  - `fallbackCategories` — jen když pravidla nic nenajdou (obec → Obec, knihovna → Kultura)
  - `skipRules: true` — pravidla podle klíčových slov se nepoužijí
  - `village` — obec; až budou zdroje z víc obcí, objeví se na webu filtr „Obec“
  - `hideLocations` — regexy „domácích“ adres zdroje (knihovna, hřiště); ty se nezobrazují,
    adresa se ukáže jen u akcí, které jsou jinde
  - `icsLocation` — místo, které se do .ics (odběr i stažení akce) doplní u akcí bez zobrazeného
    místa: skrytá domácí adresa (knihovna), nebo zdroj místo vůbec neuvádí (škola, Sokol)
  - `enabled: false` — zdroj dočasně vypnout
  - `fullName` — plný název do patičky webu (Obec Ostopovice…); doplňkové zdroje (`extraFeeds`)
    mají v patičce vlastní položku s `fullName`, `icon` a `link`. Svátky se v patičce
    nevypisují, vlastní Google kalendáře souhrnně jako „vlastní Google kalendáře“.
  - `options.recurringMonths` (iCal) — opakované události jen do konce (n-1). dalšího měsíce
    (2 = tento a příští), ať pravidelné akce nezahltí kalendář na rok dopředu
- **`config/categories.json`** — kategorie a klíčová slova (regulární výrazy bez diakritiky,
  porovnávají se s názvem a popisem akce).
- **Kategorie přímo v popisu akce** (hlavně pro vlastní Google kalendáře): do popisu události
  stačí napsat `#deti #kultura`, nebo samostatný řádek `Kategorie: Pro děti, Kultura`.
  Platí id i název kategorie, bez ohledu na diakritiku (`#vzdelavani` = `#Vzdělávání`).
  Štítky mají přednost před pravidly a z popisu na webu zmizí.
  Odkaz na akci jde zapsat samostatným řádkem `#link: https://…` — stane se z něj odkaz
  v názvu akce a v popisu se nezobrazí. Přednost má pole „Odkaz na akci“ v adminu (overrides `url`,
  '' = bez odkazu; původní je v `originalUrl`) — jde tak doplnit i akci z kteréhokoli zdroje.
  Vlastní ikona akce: `#icon:ball-football` (kdekoli v popisu, hlavně u pravidelných akcí
  z Google kalendáře). Název je z [Tabler Icons](https://tabler.io/icons); sběr ikonu stáhne
  do `public/icons/tabler/` (commituje se s daty), neexistující název jen zaloguje a ignoruje.
  Ikona se ukáže v kalendáři (místo ikony zdroje) i před názvem akce, v barvě její kategorie. Další aliasy jdou přidat
  do kategorie jako `"tags": ["deticky"]`.
  Obrázek k akci (plakát, upoutávka): `#img: https://…` (kdekoli v popisu, adresa obrázku
  na webu) — v seznamu akcí se ukáže jako náhled vpravo, klepnutím celý. Má přednost před
  obrázkem ze zdroje (obec a knihovna obrázky dodávají samy) a z popisu zmizí.
  Vlastní obrázek jde v adminu i nahrát (tlačítko „Nahrát…“ u obrázku): prohlížeč ho zmenší
  (nejvýš 2000 px, WebP) a uloží přes api-server na NAS (`https://api.craz.cz/ostopovice-events/images/…`),
  adresa se doplní do pole. Do gitu se obrázky nedávají.
  Podnik akce (Šenk, Vechtrovna, U Volejníků — místa s `"eventPlace": true` v
  `config/opening-hours.json`): u akce z Nezařazených / Připravovaných se místo „Nezařazené“
  ukáže název a ikona podniku. Automaticky podle jeho `eventMatch` (místo, název akce); ručně
  `#place: senk` (`vechtrovna`, `u-volejniku` i `uvolejniku`), `#place: zadny` = žádný podnik
  (akci v podniku pořádá někdo jiný). Neznámý název se jen zaloguje (platí automatika). Přednost
  má volba „Podnik“ v adminu (overrides `place`, '' = žádný). Ve filtrech zůstává akce pod zdrojem.
  Poznámka u akce (jen důležité: změna místa, času…): `#note: Koná se v sokolovně` v popisu (do konce
  řádku, uloží se jako `sourceNote`) nebo pole „Poznámka“ v adminu (overrides `note`, přednost;
  '' = bez poznámky). Podrobnosti (popis) jdou v adminu přepsat nebo doplnit (overrides `description`).
  Pořadatel = oficiální zdroj: akci z Nezařazených / Připravovaných, kterou pořádá např. obec (jen ji
  nezveřejnila), přesune pod zdroj `#source: obec` (id zdroje: `obec`, `knihovna`, `skola`, `sokol`,
  `seniori`) nebo pole „Zdroj (pořadatel)“ v adminu (overrides `source`, přednost; lze vybrat i původní
  zdroj = ignorovat `#source:`). Akce pak vypadá i filtruje se jako akce toho zdroje; původní zdroj je
  v `originalSource`, id akce i série úprav v adminu se řídí původním zdrojem. Neznámý zdroj se zaloguje.
  `#source:` uzná i doplňkový kanál vlastního zdroje (`#source: farnost-troubsko` u Nezařazených):
  akce má ikonu a název farnosti (`feed` + `feedTag`) a je jen zástupná — jakmile farnost zveřejní
  stejnou akci (název + den), zobrazí se jen ta oficiální (s úmyslem, BEZ štítku pravidelné → je
  i v nejbližších akcích na úvodu obce). Admin „Zdroj (pořadatel)“ kanály nenabízí.
  Důležitá akce pro občany (svoz odpadu): `#dulezite` v popisu — v seznamu akcí žlutá karta
  na začátku dne (i pravidelná, ne ve skupině „Pravidelné“), na stránce otevíracích dob
  žlutý pruh nad přehledem Dnes/Zítra a v týdnu ikonka u míst s `"showImportant": true`
  (sběrný dvůr).
  Dlouhodobá akce: `#long` v popisu = akce se v měsíci zobrazí jako tenká čára u čísel dnů
  a v seznamu mezi dlouhodobými, i když je kratší než 8 dní (i jednodenní) (bez štítku rozhoduje délka 8+ dní).
- **`config/overrides.json`** — ruční opravy jednotlivých akcí podle `id` (najdeš ho
  v `public/data/events.json`), např.:
  ```json
  { "events": { "obec-fjsj2r": { "title": "Komunální volby 2026" }, "obec-xyz": { "hidden": true } } }
  ```
  Původní název zdroje zůstává v datech jako `originalTitle`.
  `long: true` / `false` = akce vždy jako tenká čára (i jednodenní) / vždy jako pruh (v adminu
  „Zobrazení akce“); `long: null` vrací automatiku i proti `#long` ze zdroje.
  Akce, která se nemá ukázat v nejbližších akcích na úvodu webu obce (embed-upcoming), ale v kalendáři
  zůstane: `#bezuvodu` (i `#bez-úvodu`) v popisu, nebo v adminu „Nezobrazovat v nejbližších akcích“
  (overrides `upcomingHidden`; `false` ruší `#bezuvodu` ze zdroje).
- Ikony zdrojů: `public/icons/` (loga a favicony organizací, PNG/SVG). Ikony kategorií: `public/icons/categories/` (jednobarevné SVG, obarví se barvou kategorie).

## Správa akcí (admin.html)

Stránka `admin.html` (odkaz je jen u toho, kdo ji už otevřel) umí u akce
změnit název, místo/adresu, datum a čas (jen u jednoho termínu), přidat poznámku
(na webu se zobrazí vždy u akce pod zdrojem, typem a adresou), nastavit vlastní kategorie nebo ji skrýt — u opakovaných akcí buď jeden termín,
nebo všechny termíny naráz (i budoucí). Ukládá do `config/overrides.json` přes GitHub API
s `[skip ci]`, takže jednotlivé úpravy web nepřegenerují. Úpravy se posbírají a na web je
pošle tlačítko „Přegenerovat web“, které zčervená, jakmile v repu jsou úpravy novější než
data na webu (případně je promítne nejbližší automatická aktualizace).

Tlačítkem „Znovu načíst“ spustí workflow ručně — buď pro všechny zdroje, nebo jen pro
zdroje s `adminRefresh: true` (workflow má vstup `only`, který předá `--only=<id>`).

Přihlášení je jen heslem přes náš server **api.craz.cz** (projekt [api-server](../api-server)):
editoři jsou dva (Radek, Michaela), server podle hesla pozná, kdo to je, a přihlášení vydrží
v prohlížeči půl roku. Do repozitáře zapisuje server jako GitHub App (nic nevyprší) s editorem
jako autorem commitu a ke každé změněné úpravě v `overrides.json` připíše `editedBy` (křestní jméno)
a `editedAt`; admin to ukazuje u akce („upraveno: Michaela, 12. 10. 2026“), do dat webu se to nedostane.
Bez přihlášení jde admin jen prohlížet. Kdo jednou otevřel `admin.html`, má v kalendáři vpravo
nahoře ikonku správy (`localStorage`, `adminLink`).

Lokálně proti lokálnímu serveru: `admin.html?api=http://localhost:3999/ostopovice-events` (jen z localhostu).

## Otevírací doby (oteviraci-doby.html)

Samostatná stránka `/oteviraci-doby` (odkaz tlačítkem v záhlaví kalendáře). Záložky **Dnes / Zítra / Celý týden**:
denní přehled má řádek na místo (stav otevřeno / zavřeno / „ještě 25 min“, doba, akce z kalendáře pod řádkem),
celý týden ukazuje panely míst se šipkami týdnů. Filtr Obec / Pohostinství / Služby (v adrese `#k=…`) platí pro obojí;
`#d=YYYY-MM-DD` (odkaz z kalendáře) otevře Dnes, Zítra, nebo týden toho dne.

- **`config/opening-hours.json`** — místa a pravidelná otevírací doba (upravuje se v gitu).
  `hours` = dny `mon`–`sun`, interval `"08:00-12:00"` nebo `{ "time", "weeks": "even"|"odd", "note" }`
  (sudý/lichý ISO týden — sběrný dvůr v zimě); položka bez `time`, jen s `note` (a `weeks`) = ten den
  zavřeno s poznámkou pod pomlčkou; chybějící den = zavřeno, `hours: null` = zatím neznámé.
  `seasons` = jiná doba podle části roku (`from`/`to` jako `MM-DD`). `checked` = odkud a kdy je údaj
  převzatý (jen pro nás, na web nejde).
  Dál u místa: `address` (na webu jen číslo orientační, odkaz na mapu s celou adresou), `phone`, `web`,
  `map` (odkaz na Mapy.com), `social` (`facebook`, `instagram` → ikony v zápatí), `icon` (soubor v `public/icons`,
  PNG jako obrázek, SVG jako jednobarevná ikona), `note`, `hoursLabel` (podřádek, např. Úřední hodiny).
- **`config/opening-hours-exceptions.json`** — výjimky (dovolená, svátky, zkrácený provoz). Upravují se
  v **`admin-hours.html`** (stejné přihlášení jako správa akcí; jedna výjimka může platit pro víc míst naráz, `places`); server po uložení sám spustí
  přegenerování webu jen s promítnutím (`only=none`), takže výjimka je venku do pár minut.
  Na webu je výjimka zvýrazněná oranžově u dne, budoucí výjimky (60 dní) jsou vidět pod týdnem.
- **Propojení s kalendářem:** `eventMatch` u místa určí, které akce k němu patří (`sources` = akce zdroje bez
  uvedeného místa, `locations` = místo akce, `titles` = název; regulární výrazy bez diakritiky). Takové akce
  (kromě dlouhodobých) jsou v panelu jako ikonka kalendáře u dne. Naopak kalendář akcí ukazuje u dne se změněnou
  otevírací dobou ikonku (i) a v seznamu souhrn „Změněné otevírací doby“ (čte `data/opening-hours.json`).
- **Prodejny nad 200 m² o svátcích** (zákon č. 223/2016 Sb.): u každého státního svátku kalendář (u nadpisu dne)
  i otevírací doby (pruh se svátky týdne nad panely) ukazují, zda mají otevřeno. Zavřeno 1. 1., Velikonoční pondělí,
  8. 5., 28. 9., 28. 10., 25. a 26. 12., Štědrý den do 12:00; pravidlo je v `bigShops()` v `js/opening-hours-core.js`.
- Sběr z obou souborů a ze státních svátků skládá `public/data/opening-hours.json`
  (`scripts/lib/opening-hours.js`, běží i při `--no-fetch`). Proběhlé výjimky starší 14 dní na web nejdou.

## Chování sběru

- Zdroj, který selže, nesmaže svá data: zůstanou poslední úspěšně stažená. Web ukáže upozornění, až když se zdroj nedaří načíst déle než 24 hodin (`STALE_HOURS` v `js/app.js`); chybu vždy vidíš v `data/status.json` (`ok`, `error`, `failingSince`). Při chybě sítě se stahování zkouší znovu po 5, 15 a 30 s a nakonec přes náš server na NASu (`api.craz.cz/ostopovice-events/fetch`, stáhne jen weby ze `config/sources.json`; `FETCH_RELAY=off` zálohu vypne) — malé české hostingy občas celé hodiny nepustí GitHub. Když zdroj nejde stáhnout déle než 12 h, robot napíše komentář do issue „Nefunkční zdroje (upozornění)“ (a znovu, až zase funguje).
- Čas běhu a stav zdrojů jsou v `public/data/status.json`, který není v gitu (workflow si ho před sběrem stáhne z webu) — diff `events.json` a `.ics` tak ukazuje jen skutečné změny akcí.
- Zdroj, který najednou vrátí 0 akcí, i když dřív nějaké měl, se bere jako chyba (nejspíš se změnil web).
- Proběhlé akce se drží 400 dní.
- Kategorie se počítají při každém běhu znovu, takže úprava pravidel platí i zpětně.
- Akce s názvem začínajícím „ZRUŠENO“ se zobrazí přeškrtnuté.
- Státní svátky nejsou ve filtru zdrojů — zobrazují se vždy (u čísla dne v měsíci, v seznamu i dny bez akcí).
- Skryté akce zůstávají v `events.json` (s `hidden: true`), aby je šlo v adminu znovu zobrazit.
- Kromě `akce.ics` vzniká i `akce-<kategorie>.ics` pro každou kategorii (odběr jen „Pro děti“ apod.);
  v .ics jsou akce od 60 dní zpět. Pro libovolnou kombinaci filtrů nabízí web jednorázové
  stažení .ics vytvořeného přímo v prohlížeči (`js/ics-export.js`).
- Odkaz na odběr na webu vede přes náš server: `https://api.craz.cz/ostopovice-events/ics/akce.ics`
  (projekt api-server soubor jen přepošle z `data/` a zapíše stažení do logu, protože GitHub Pages
  logy nemá). Kalendář v telefonu se stahuje znovu každých pár hodin, takže z logu je vidět,
  kolik zařízení ho odebírá. Stará adresa `data/akce.ics` dál funguje.
- Stejná akce ve dvou zdrojích (stejný název a den) se zobrazí jen jednou.
- Každá akce má `added` = kdy se u nás poprvé objevila. Nový termín už známé opakované akce
  (řada se rozbalí o další měsíc) novou akcí není. Web z toho ukazuje „Nedávno přidané události“
  (posledních 7 dní, ne dřív než 8. 10. 2026 12:00 — do té doby se zdroje teprve plnily).
- **Upozornění e-mailem:** když běh najde nové nadcházející akce, zapíše je do `added-events.md`
  a workflow je přidá jako komentář do issue „Nově přidané akce (upozornění)“ se zmínkou vlastníka
  repa → GitHub pošle e-mail. Issue workflow založí sám; nezavírat.
- „Zobrazit proběhlé akce (N)“ je jen v aktuálním měsíci a ukáže proběhlé akce od 1. dne měsíce.
- Seznam pod kalendářem ukazuje jen akce vybraného měsíce (aktuální měsíc od dneška); „Zobrazit další akce – <měsíc> (N)“ přidá vždy jeden další měsíc; když za seznamem zbývá méně než 30 akcí (bez pravidelných), je místo něj „Zobrazit všechny další akce (N)“ a ukáže je naráz. Při hledání se ukážou všechny nalezené akce.

## Vložení do jiného webu (embed.html, embed-oteviraci-doby.html)

`/embed` (kalendář) a `/embed-oteviraci-doby` jsou odlehčené stránky pro iframe (např. na
www.ostopovice.cz): bez záhlaví, patičky a tmavého režimu, pozadí `rgb(236, 236, 236)` jako web
obce, šířku i okraje dává rodičovská stránka. Písmo systémové jako u nás; na zkoušku
`?font=sofia` = Sofia Pro jako web obce, JEN lokální ukázka (placené písmo, web obce ho jiné
adrese nepustí; soubory kopíruje build ukázky do `public/fonts/sofia-pro/`, ta je v `.gitignore`).
Odkazy se otevírají v novém okně. Obrázek akce ukáže přes celé okno rodičovská stránka (viz níže);
bez novějšího snippetu se otevře ve stejném dialogu jako na webu, jen usazeném do části rámečku,
která je právě vidět (`visibleArea()` v app.js, IntersectionObserver) — plakát je pak menší.

Spolupráce s rodičovskou stránkou (`js/embed.js` + skript v `embed-demo/snippet-*.html`):
- iframe se sám natáhnout neumí → embed posílá výšku obsahu zprávou `ostopovice-calendar:height`;
  bez skriptu zůstane pevná výška z atributu `style` a obsah pod ní se uřízne,
- rodič po načtení pošle `ostopovice-calendar:ping` s adresami svých stránek (`data-calendar-page`,
  `data-hours-page`) → odkazy kalendář ↔ otevírací doby („Změna otevírací doby“, akce u místa)
  vedou na stránky rodiče v celém okně, ne na kalendar.prolidiostopovice.cz,
- `#d=…` / filtry z adresy rodičovské stránky skript předá do iframe,
- obrázek akce: rodič v „ping“ pošle `lightbox: true` → embed místo dialogu pošle
  `ostopovice-calendar:image` (`src`, `title`, `placeholder` = už stažený náhled, `ratio`) a rodič
  obrázek ukáže sám přes celé okno (75 % okna, na mobilu 94 %, šířka nejvýš 1100 px); Esc v rámečku
  pošle `ostopovice-calendar:image-close`. Starší snippet (bez `lightbox`) dál dostává ztmavení:
- otevřený obrázek akce (starší snippet): embed pošle `ostopovice-calendar:shade` (`on: true/false`), rodič ztmaví
  celou stránku a iframe (ztmavený zevnitř) vyzvedne nad ztmavení (z-index; jinak by světlá zůstala
  lišta menu a plovoucí bublina Munipolis, které leží přes rámeček). Když iframe vyzvednout nejde,
  ztmaví se jen okolí rámečku stínem. Klepnutím vedle pošle zpět `ostopovice-calendar:close-image`.
  Bez skriptu se ztmaví jen rámeček.

Ukázka na kopii stránky obce (`embed-demo/`): stáhnout `https://www.ostopovice.cz/kalendar-akci`
do `embed-demo/raw/page.html`, styl `style.php` do `raw/style.css` a fonty do `raw/fonts/<oid>`
(web obce je cizí adrese nepustí, CORS), pak `python -I scripts/build-embed-demo.py [adresa kalendáře]`
(bez adresy `http://localhost:4173`, pro nasazení `https://kalendar.prolidiostopovice.cz`)
a `node scripts/serve.js embed-demo/embed_demo 4174`. Výstup jde do `embed-demo/embed_demo/` (lokální
ukázka, iframe na localhost a písmo Sofia Pro), s ostrou adresou kalendáře do
`embed-demo/embed_demo_craz.cz/` (k nahrání na craz.cz/dev/ostopovice.cz; bez Sofia Pro v iframe).
Varianta 2 (větev `embed-municipal-events`, obecní akce nahoře) není nasazená, proto má vlastní ukázku `embed-demo/embed_demo_craz.cz2/`; `embed-demo/embed_demo_craz.cz3/` z větve `embed-combined` (kombinace variant, port 4176) postaví skript sám: `python -I scripts/build-embed-demo.py https://kalendar.prolidiostopovice.cz embed-demo/embed_demo_craz.cz3 --bundle` (`--bundle` přibalí kalendář z větve do `kalendar/`, data bere z ostrého webu). Je-li stažená i úvodní stránka obce (`https://www.ostopovice.cz/` → `embed-demo/raw/home.html`), vznikne `uvod.html`: v sekci „Kalendář akcí“ zůstane nadpis a tlačítko „všechny události“, místo akcí obce a textu „Termíny a časy…“ je iframe `/embed-upcoming` (kód `embed-demo/snippet-upcoming.html`; dnes a zítra všechny akce, doplněné celými dalšími dny do nejvýš 5 (den, který se nevejde celý, se vynechá), bez pravidelných a ze Sokola jen muži), logo a „Úvod“ vedou na `uvod.html`. Ruční postup u varianty 2: build s ostrou adresou do této složky, do `kalendar/` kopie `embed.html`, `css/style.css`, čtyř skriptů z `js/`, `icons/` a `favicon.ico` z větve; v kopii `app.js` vedou `data/…` na `https://kalendar.prolidiostopovice.cz/data/…` (GitHub Pages posílá CORS `*`) a iframe kalendáře v `index.html` míří na `kalendar/embed.html`; otevírací doby zůstávají z ostrého webu. V obou jsou `index.html` (kalendář) a `oteviraci-doby.html` s relativními odkazy mezi sebou. Pravé červené menu: bez Svozu odpadu
a Krizového portálu, nově Otevírací doby; web obce přiřazuje ikony menu (a jeden přepis textu)
podle POŘADÍ odkazů, ukázka to přebíjí vlastním stylem — při úpravě menu v IPO na to myslet.
Stažené soubory obce se necommitují (`.gitignore`).

## Návštěvnost

Stránka při otevření pošle jeden požadavek na `https://stats.craz.cz/hit/ostopovice-events`
(cesta stránky a odkud návštěvník přišel; bez cookies, jen na ostrém webu — `countVisit()`
v `js/app.js`). Zapisuje ho projekt **hit-counter** na NASu, report GoAccess je v **nas-stats**
(`http://nas:3102`, jen z domácí sítě).

## Lokálně

```bash
npm install
npm run collect          # stáhne data do public/data
npm run collect -- --only=knihovna
npm run serve            # náhled na http://localhost:4173 (vypíše i adresy v síti)
```

Náhled poslouchá na všech rozhraních, z jiného PC v síti tedy `http://<IP tohoto PC>:4173`.
Firewall (na Radkově PC ESET) ale příchozí spojení blokuje — jednou povolit příchozí TCP
na port 4173 z místní sítě. Pro samotný firewall Windows (PowerShell jako správce):

```powershell
New-NetFirewallRule -DisplayName "Dev náhled 4173 (ostopovice-events)" -Direction Inbound -Protocol TCP -LocalPort 4173 -Profile Private -RemoteAddress LocalSubnet -Action Allow
```

## Nasazení (GitHub Pages)

1. Repozitář musí být veřejný (Pages zdarma).
2. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. Workflow `.github/workflows/update.yml` běží 3× denně, po každém pushi do `main`
   a ručně (Actions → Aktualizace a nasazení → Run workflow).
4. Data se commitují jen tehdy, když se změnily akce. Když se 45 dní nic nezmění,
   workflow udělá prázdný commit, aby GitHub plánované spouštění nevypnul.

### Vlastní doména (volitelně)

Teď `kalendar.prolidiostopovice.cz` (soubor `CNAME`). Postup: v DNS přidat `CNAME kalendar → <účet>.github.io`,
pak Settings → Pages → Custom domain a zaškrtnout Enforce HTTPS. Hosting zůstává na GitHubu.

## Filtry v URL

Stav filtrů je v adrese za `#`, takže jde poslat odkaz, např.
`#t=deti` (jen akce pro děti), `#m=2026-11&z=sokol` (listopad, jen Sokol), `#q=jóga`.
Dvojklik na štítek filtru vybere jen tuto položku.
Zaškrtávátko „Pravidelné“ (vedle kategorií) skryje pravidelné akce, v adrese `#r=0`.
Ve filtru kategorií jsou jen kategorie, které mají nějakou nadcházející akci
(„Ostatní“ se tak ukáže, až do ní něco spadne).
