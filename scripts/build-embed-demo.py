# Ukázka vložení kalendáře a otevíracích dob do webu obce (www.ostopovice.cz).
# Ze stažené stránky kalendáře obce (embed-demo/raw/page.html) udělá dvě stránky:
#   embed-demo/index.html           – kalendář akcí (iframe /embed)
#   embed-demo/oteviraci-doby.html  – otevírací doby (iframe /embed-oteviraci-doby)
# Sekce .ipopagetext (a „Měsíční přehled akcí“) jde pryč, místo ní kód z embed-demo/snippet-*.html.
# Je-li stažená i úvodní stránka obce (embed-demo/raw/home.html), vznikne navíc
#   embed-demo/uvod.html            – úvodní stránka, v sekci „Kalendář akcí“ nejbližší akce (iframe /embed-upcoming)
# Odkazy na kalendář, otevírací doby a úvod vedou na tyto lokální stránky (relativně → složka jde nasadit
# kamkoli), ostatní odkazy, styly a obrázky na živý web obce.
#
# Spuštění: C:\Utilities\Python\python.exe -I scripts/build-embed-demo.py [adresa kalendáře] [výstupní složka] [--bundle]
#   bez adresy: http://localhost:4173 (npm run serve); pro nasazení https://kalendar.prolidiostopovice.cz
#   --bundle: kalendář a nejbližší akce z TÉTO větve přibalit do <výstup>/kalendar/ (ještě nejsou
#   nasazené); data (events.json…) se berou z adresy kalendáře (GitHub Pages posílá CORS *).
#   Bez --bundle vedou rámečky rovnou na adresu kalendáře → ukázka se sama drží vydané verze
#   (vzhled i data), jen se jednou nahraje:
#     … build-embed-demo.py https://kalendar.prolidiostopovice.cz embed-demo/embed_demo_craz.cz3-live
import re
import shutil
import sys
from pathlib import Path

ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
BUNDLE = '--bundle' in sys.argv[1:]
ROOT = Path(__file__).resolve().parent.parent / 'embed-demo'
PUBLIC = ROOT.parent / 'public'
RAW = ROOT / 'raw'
OBEC = 'https://www.ostopovice.cz'
CALENDAR_URL = (ARGS[0] if ARGS else 'http://localhost:4173').rstrip('/')
# výstup: lokální ukázka → embed-demo/embed_demo/, s ostrým kalendářem → embed-demo/embed_demo_craz.cz/
# (k nahrání na craz.cz/dev/ostopovice.cz); druhý argument složku přepíše
LOCAL = CALENDAR_URL.startswith('http://localhost')
OUT = Path(ARGS[1]).resolve() if len(ARGS) > 1 else ROOT / ('embed_demo' if LOCAL else 'embed_demo_craz.cz')
OUT.mkdir(parents=True, exist_ok=True)
PAGES = {'calendar': 'index.html', 'hours': 'oteviraci-doby.html', 'home': 'uvod.html'}
HAS_HOME = (RAW / 'home.html').exists()


def div_span(html, opening):
    """Začátek a konec <div> (včetně vnořených) od daného otevíracího tagu."""
    start = html.index(opening)
    depth = 0
    for m in re.finditer(r'<div\b|</div>', html[start:]):
        depth += 1 if m.group(0) == '<div' else -1
        if depth == 0:
            return start, start + m.end()
    sys.exit(f'konec {opening} nenalezen')


def cut(html, opening):
    start, end = div_span(html, opening)
    return html[:start] + html[end:]


# ---------- styl a fonty ----------
# Fonty web obce cizí adrese nepustí (CORS) → lokálně (raw/fonts/<oid>, stažené curl);
# ostatní adresy ve stylu absolutně na živý web.
fonts = {p.name for p in (RAW / 'fonts').iterdir() if p.read_bytes()[:4] in (b'wOF2', b'wOFF')}
(OUT / 'fonts').mkdir(exist_ok=True)
for name in fonts:
    (OUT / 'fonts' / f'{name}.woff2').write_bytes((RAW / 'fonts' / name).read_bytes())

# Sofia Pro i pro vložený kalendář (?font=sofia) — JEN pro lokální ukázku: placené písmo obce,
# public/fonts/sofia-pro/ je v .gitignore, takže se na kalendar.prolidiostopovice.cz nedostane.
# (řez 600 má web obce jako woff2 omylem PostScript Type 1 → použitý jeho záložní .woff)
SOFIA = {'300.woff2': '8115825', '400.woff2': '8115826', '400-italic.woff2': '8115827', '500.woff2': '8117773',
         '600.woff': '8116138', '700.woff2': '8115823'}
SOFIA_DIR = ROOT.parent / 'public' / 'fonts' / 'sofia-pro'
SOFIA_DIR.mkdir(parents=True, exist_ok=True)
for name, oid in SOFIA.items():
    (SOFIA_DIR / name).write_bytes((RAW / 'fonts' / oid).read_bytes())
# Ukázka na craz.cz: Sofia Pro pro iframe leží u ukázky (fonts/sofia-pro/), iframe si ji vezme podle
# data-sofia-fonts; .htaccess (Apache ve Web Station na NASu) ji povolí ostrému kalendáři (CORS).
if not LOCAL:
    (OUT / 'fonts' / 'sofia-pro').mkdir(parents=True, exist_ok=True)
    for name, oid in SOFIA.items():
        (OUT / 'fonts' / 'sofia-pro' / name).write_bytes((RAW / 'fonts' / oid).read_bytes())
    (OUT / 'fonts' / 'sofia-pro' / '.htaccess').write_text(
        '# písmo smí načíst vložený kalendář (iframe z kalendar.prolidiostopovice.cz)\n'
        '<IfModule mod_headers.c>\n'
        f'  Header set Access-Control-Allow-Origin "{CALENDAR_URL}"\n'
        '</IfModule>\n', encoding='utf-8', newline='\n')

FONT_URL = re.compile(r'/file\.php\?nid=18899&(amp;)?oid=(\d+)')


def font_to(prefix):
    return lambda m: f'{prefix}{m.group(2)}.woff2' if m.group(2) in fonts else m.group(0)


css = (RAW / 'style.css').read_text(encoding='utf-8')
css = FONT_URL.sub(font_to('fonts/'), css)
css = re.sub(r"url\((['\"]?)/(?!/)", rf'url(\1{OBEC}/', css)
(OUT / 'style.css').write_text(css, encoding='utf-8')

# Úpravy jen pro ukázku: menší mezera pod drobečkovou navigací, bez cookie lišty,
# ikony pravého menu (web je přiřazuje podle pořadí odkazů, to se změnilo).
CLOCK = ("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' "
         "stroke='white' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E"
         "%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M12 7v5l3 2'/%3E%3C/svg%3E")
ICONS = ['/file.php?nid=18899&oid=8360621', '/file.php?nid=18899&oid=8360620', '/image.php?nid=18899&oid=10467651',
         '/file.php?nid=18899&oid=8360627', '/image.php?nid=18899&oid=8955502', '/file.php?nid=18899&oid=9000139',
         '/image.php?nid=18899&oid=10792843', CLOCK]
icon_css = '\n'.join(
    f'.row.fix-links > div > a:nth-of-type({i}):before {{ background-image: url("{OBEC + u if u.startswith("/") else u}") !important; }}'
    for i, u in enumerate(ICONS, 1))
DEMO_STYLE = f'''<style>
#iponavigation {{ margin-bottom: 15px; }}
{icon_css}
</style>
'''

# ---------- stránky ----------


def prepare(src):
    """Společné úpravy stažené stránky obce (kalendář i úvod)."""
    # „Měsíční přehled akcí“ je v HTML jinde, do .ipopagetext ho přesouvá až skript webu → pryč taky
    if '<div class="data-aggregator-calendar"' in src:
        src = cut(src, '<div class="data-aggregator-calendar"')
    if '<div id="snippet-cookiesConfirmation-euCookiesSnp">' in src:
        src = cut(src, '<div id="snippet-cookiesConfirmation-euCookiesSnp">')
    # ukázka nemá být ve vyhledávačích
    src = src.replace('<meta name="robots" content="index,follow" />', '<meta name="robots" content="noindex,nofollow" />')
    src = re.sub(r"<script src='https://www\.google\.com/recaptcha[^>]*></script>", '', src)
    src = re.sub(r'href="/style\.php[^"]*"', 'href="style.css"', src, count=1)
    src = src.replace('</head>', DEMO_STYLE + '</head>', 1)
    src = FONT_URL.sub(font_to('fonts/'), src)

    # pravé červené menu: bez Svozu odpadu a Krizového portálu, pod Kalendář akcí Otevírací doby
    src = re.sub(r'\s*<a href="/odpadove-hospodarstvi">Svoz odpadu</a>', '', src)
    src = re.sub(r'\s*<a href="https://www\.krizport\.cz/">Krizový portál</a>', '', src)
    src = src.replace('<a href="https://www.ostopovice.cz/kalendar-akci#data-aggregator-calendar-10767427">Kalendář akcí</a>',
                      f'<a href="{PAGES["calendar"]}">Kalendář akcí</a>\n\t\t<a href="{PAGES["hours"]}">Otevírací doby</a>')
    src = src.replace('href="/kalendar-akci"', f'href="{PAGES["calendar"]}"')
    # horní menu Život v obci → Informace: na konec Otevírací doby
    src = src.replace('<li class="topmenuitem3" id="ipomenu8356382"><a href="/dulezite-kontakty">Důležité kontakty</a></li></ul>',
                      '<li class="topmenuitem3" id="ipomenu8356382"><a href="/dulezite-kontakty">Důležité kontakty</a></li>'
                      f'<li class="topmenuitem3"><a href="{PAGES["hours"]}">Otevírací doby</a></li></ul>', 1)
    # horní menu: bez 4. položky Infokanál KT (pro ukázku zbytečná)
    src = src.replace('<li class="topmenuitem1" id="ipomenu13976580"><a href="/infokanal-kt">Infokanál KT</a></li>', '')
    # skript webu přepisuje text 7. odkazu menu na „Infokanál KT“ (podle pořadí) → po odebrání položek by trefil jiný
    src = src.replace('$(el).find(".row.fix-links > div > a:nth-child(7)").text("Infokanál KT");',
                      '// (ukázka) přepis textu 7. odkazu na „Infokanál KT“ vypnutý, pořadí položek se změnilo')
    # logo, „Úvod“ v drobečkové navigaci a v menu → lokální úvodní stránka (je-li)
    if HAS_HOME:
        src = re.sub(r'(\shref=["\'])(?:/|https://www\.ostopovice\.cz/)(["\'])', rf'\1{PAGES["home"]}\2', src)

    # ostatní adresy od kořene webu obce → absolutně na živý web (místo <base>, ať fungují lokální odkazy);
    # i obrázky v inline stylu (fotka v záhlaví úvodu)
    src = re.sub(r"url\((['\"]?)/(?!/)", rf'url(\1{OBEC}/', src)
    return re.sub(r'(\s(?:href|src|action)=["\'])/(?!/)', rf'\1{OBEC}/', src)


# přibalený kalendář (--bundle): stránky z public/ v <výstup>/kalendar/
BUNDLED = {'embed': 'kalendar/embed.html', 'embed-upcoming': 'kalendar/embed-upcoming.html',
           'embed-oteviraci-doby': 'kalendar/embed-oteviraci-doby.html'} if BUNDLE else {}


def snippet_code(snippet_file):
    snippet = (ROOT / snippet_file).read_text(encoding='utf-8')
    for path, local in BUNDLED.items():
        snippet = snippet.replace(f'src="https://kalendar.prolidiostopovice.cz/{path}"', f'src="{local}"')
    snippet = snippet.replace('https://kalendar.prolidiostopovice.cz', CALENDAR_URL)
    if LOCAL:  # písmo webu obce i v iframe (soubory jen lokálně)
        snippet = re.sub(r'(src="[^"]*/embed[^"?]*)"', r'\1?font=sofia"', snippet)
    else:  # písmo z ukázky na craz.cz (viz .htaccess výš)
        snippet = snippet.replace('<iframe class="ostopovice-embed"', '<iframe class="ostopovice-embed" data-sofia-fonts="fonts/sofia-pro/"')
    snippet = snippet.replace('data-calendar-page="/kalendar-akci"', f'data-calendar-page="{PAGES["calendar"]}"')
    return snippet.replace('data-hours-page="/oteviraci-doby"', f'data-hours-page="{PAGES["hours"]}"')


def page(html, snippet_file, title):
    start, end = div_span(html, '<div class="ipopagetext">')
    html = html[:start] + snippet_code(snippet_file) + html[end:]
    if title != 'Kalendář akcí':
        html = html.replace('<title>Kalendář akcí |', f'<title>{title} |', 1)
        html = html.replace('<span class="currentPage">Kalendář akcí</span>', f'<span class="currentPage">{title}</span>')
        html = html.replace('<li class="topmenuitem2 active" id="ipomenu8078135">', '<li class="topmenuitem2" id="ipomenu8078135">')
    return html


def home(html):
    """Úvod: v sekci „Kalendář akcí“ místo akcí obce a textu „Termíny a časy…“ nejbližší akce z kalendáře;
    nadpis a tlačítko „všechny události“ zůstávají."""
    start, end = div_span(html, '<div class="kalendar-neprehlednete">')
    html = html[:start] + html[end:]
    start, end = div_span(html, '<div class="kalendar-more">')
    html = html[:start] + snippet_code('snippet-upcoming.html') + html[end:]
    html = html.replace('>všechny události</a>', '>všechny akce</a>', 1)
    # text vpravo od tlačítka: odkaz na kalendář (drobné a opakující se akce v nejbližších nejsou)
    more = f'<p>Ostatní drobné a opakující se akce naleznete v <a href="{PAGES["calendar"]}">Kalendáři akcí</a>.</p>'
    return re.sub(r'<p>Termíny a časy akcí se mohou měnit[.].*?</p>', lambda m: more, html, count=1, flags=re.S)


src = prepare((RAW / 'page.html').read_text(encoding='utf-8'))
outputs = [('calendar', page(src, 'snippet-calendar.html', 'Kalendář akcí')),
           ('hours', page(src, 'snippet-hours.html', 'Otevírací doby'))]
if HAS_HOME:
    outputs.append(('home', home(prepare((RAW / 'home.html').read_text(encoding='utf-8')))))
for name, html in outputs:
    (OUT / PAGES[name]).write_text(html, encoding='utf-8')
    print(f'{OUT / PAGES[name]} ({len(html)} B)')

# ---------- přibalený kalendář (--bundle) ----------
if BUNDLE:
    target = OUT / 'kalendar'
    for rel in ('embed.html', 'embed-upcoming.html', 'embed-oteviraci-doby.html', 'favicon.ico', 'css/style.css',
                'css/opening-hours.css', 'js/event-card.js', 'js/app.js', 'js/embed.js', 'js/ics-export.js', 'js/opening-hours-core.js',
                'js/opening-hours.js'):
        (target / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(PUBLIC / rel, target / rel)
    shutil.rmtree(target / 'icons', ignore_errors=True)
    shutil.copytree(PUBLIC / 'icons', target / 'icons')
    # data z adresy kalendáře (ostrý web), ne z přibalené složky
    for script in ('app.js', 'opening-hours.js'):
        code = (target / 'js' / script).read_text(encoding='utf-8')
        code = code.replace("fetch('data/", f"fetch('{CALENDAR_URL}/data/").replace("'data/status.json'", f"'{CALENDAR_URL}/data/status.json'")
        (target / 'js' / script).write_text(code, encoding='utf-8', newline='\n')
    print(f'{target} (kalendář z této větve, data z {CALENDAR_URL})')
