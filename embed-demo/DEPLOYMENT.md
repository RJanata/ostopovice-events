# Nasazení kalendáře na www.ostopovice.cz – co dojednat

Ukázka, jak to bude vypadat: složka `embed_demo_craz.cz3` (úvod `uvod.html`, `index.html` = Kalendář akcí,
`oteviraci-doby.html`). Kalendář i data běží dál u nás na kalendar.prolidiostopovice.cz. Do webu obce
se vkládá jen kód s rámečkem (iframe), obsah se aktualizuje sám.

## 1. Vložené kódy (snippety)

Každý kód se vkládá jako HTML (ne jako text) do obsahu stránky, místo stávajícího obsahu.
Redakční systém nesmí kód upravit: musí zůstat `<iframe>`, `<script>` a u úvodu i `<style>`.

| Stránka webu obce | Soubor s kódem | Co nahradí |
|---|---|---|
| Kalendář akcí (`/kalendar-akci`) | `snippet-calendar.html` | celý obsah stránky včetně modulu „Měsíční přehled akcí“ |
| Otevírací doby (**nová stránka** `/oteviraci-doby`) | `snippet-hours.html` | – (nová stránka) |
| Úvodní stránka, sekce „Kalendář akcí“ | `snippet-upcoming.html` | seznam akcí (karty) a odstavec „Termíny a časy akcí se mohou měnit…“ |

Dojednat:
- **Zda IPO dovolí vložit `<script>` a `<iframe>` do obsahu.** Bez skriptu rámeček nezná výšku obsahu
  (bude mít pevnou výšku s posuvníkem) a odkazy mezi kalendářem a otevíracími dobami povedou na
  kalendar.prolidiostopovice.cz místo na web obce.
- **Adresy stránek.** Kódy počítají s `/kalendar-akci` a `/oteviraci-doby`
  (`data-calendar-page`, `data-hours-page`). Při jiné adrese stačí změnit tyto dva atributy ve všech
  třech kódech.
- **Úvodní stránka:** sekce „Kalendář akcí“ je šablona IPO (ne obsah stránky). Dá se v ní vyměnit
  výpis akcí za vlastní kód? Pokud ne, musí to udělat dodavatel webu. Kromě vložení kódu ještě:
  - text tlačítka „všechny události“ → **„všechny akce“** (odkaz dál na `/kalendar-akci`),
  - odstavec vpravo od tlačítka → „Ostatní drobné a opakující se akce naleznete v
    [Kalendáři akcí](/kalendar-akci).“
  - `<style>` v kódu jen srovná nadpis a tlačítko sekce (pro šířku nad 1024 px). Kdyby ho systém
    zahodil, dá se to samé dát do stylu webu.
- **Modul „Měsíční přehled akcí“** na stránce Kalendář akcí vypnout (v ukázce je odstraněný).
- **⚠ Kalendář akcí v IPO musí dál fungovat, jen nebude vidět.** Akce obce bereme z jeho feedu
  `https://www.ostopovice.cz/kalendar-akci?action=atom` a odkazy u akcí obce vedou na jejich detaily
  v IPO (`/kalendar-akci/<akce>`). Obec v něm tedy akce zadává dál jako dnes. Nahrazením obsahu
  stránky `/kalendar-akci` naším kódem se feed ani detaily nesmí rozbít. Pokud se to v IPO nedá
  oddělit, musí modul akcí běžet pod jinou, skrytou adresou (např. `/akce-obce`) a my změníme adresu
  feedu ve zdrojích. **Ověřit hned po nasazení,** že feed dál vrací akce.

## 2. Úpravy menu (jako v ukázce)

- **Pravé červené menu (rychlé odkazy):**
  - „Kalendář akcí“ → odkaz na `/kalendar-akci` (dnes vede na kotvu modulu
    `#data-aggregator-calendar-…`, ten zmizí),
  - hned pod něj nová položka **„Otevírací doby“** → `/oteviraci-doby`,
  - v ukázce jsou kvůli místu vyřazené „Svoz odpadu“ a „Krizový portál“. Jestli něco ubrat
    a co, ať rozhodne obec. Ikony v tomto menu web přiřazuje **podle pořadí** odkazů, takže po
    přidání nebo ubrání položky se posunou. Dodavatel musí ikony přiřadit znovu (pro Otevírací
    doby ikonu hodin).
  - pozor na skript webu, který přepisuje text **7. odkazu** na „Infokanál KT“ (taky podle pořadí).
    Po změně počtu položek by přepsal jinou položku.
- **Horní menu Život v obci → Informace:** na konec nová položka **„Otevírací doby“**.
- (Jen pro ukázku, na web ne: vyřazená položka „Infokanál KT“ v horním menu, menší mezera pod
  drobečkovou navigací, schovaná cookie lišta.)

## 3. Písmo Sofia Pro

Bez dalšího kroku bude kalendář v rámečku v systémovém písmu (Segoe UI / Roboto / San Francisco).
Na funkci to nemá vliv, jen se písmo trochu liší od zbytku webu.

Sofia Pro je placené písmo, licenci má obec (nebo dodavatel webu). Proto ho nesmíme dát do našeho
repozitáře, který je veřejný. Rámeček je ale jiná stránka (naše doména), takže si písmo musí stáhnout
sám. Kód je na to připravený (`data-sofia-fonts`): rámeček si písmo vezme ze serveru obce.

Dojednat s obcí / dodavatelem IPO:
1. **Licence:** smí se Sofia Pro použít i v rámečku z kalendar.prolidiostopovice.cz? Webové licence
   bývají vázané na doménu. Rozhodnutí patří držiteli licence, ne nám.
2. **Technicky:** server www.ostopovice.cz musí u souborů písma posílat hlavičku
   `Access-Control-Allow-Origin: https://kalendar.prolidiostopovice.cz`, jinak je prohlížeč rámečku
   nepustí. Dnes ji neposílá. Ideálně ve stylu webu přímo u souborů `/file.php?nid=18899&oid=…`,
   případně ve zvláštní složce s písmem.
3. Pak do kódů přidáme `data-sofia-fonts` s adresou písma. Na naší straně je potřeba drobná úprava
   `embed.js`: dnes čeká složku se soubory `300.woff2`, `400.woff2`…, IPO je ale má pod adresami
   `file.php?oid=…`.

Když licence projde, ale CORS hlavičku nepovolí (písmo pak musíme servírovat sami, s jejich
souhlasem i z naší domény):
- **A) Stáhnout písmo při nasazení:** krok v `update.yml` stáhne soubory písma z www.ostopovice.cz
  (stahování ze serveru na server CORS nepotřebuje) a přidá je jen do nasazovaného webu. V repozitáři
  nebudou, kalendář zůstane na GitHub Pages. Riziko: když obec soubory přejmenuje, sestavení písmo
  nenajde (kontrola v kroku, pak zůstane systémové písmo).
- **B) Písmo na NASu** (`craz.cz`, jako ukázka 3 s `.htaccess`): funguje už dnes, ale písmo pak
  závisí na domácím NASu.

Jiné písmo nechceme. Systémové zůstane jen jako záloha, když se písmo nenačte.
