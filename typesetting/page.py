"""The web page of a published article, and its place in the archive, homepage and sitemap."""
import html, json, re, shutil, subprocess
from pathlib import Path
import typeset

SITE = "https://microspherejournal.org/"
e = lambda s: html.escape(str(s), quote=True)


class Refused(Exception):
    """Something the office can put right. The message is shown to them."""


def safe(x):
    """Links may only lead to web pages and email addresses."""
    if isinstance(x, list): return [safe(i) for i in x]
    if not isinstance(x, dict): return x
    if x.get("t") in ("RawInline",): return {"t": "Str", "c": ""}
    if x.get("t") == "Link" and not re.match(r"(https?://|mailto:)", x["c"][2][0], re.I): return {"t": "Span", "c": [["", [], []], safe(x["c"][1])]}
    return {k: safe(v) for k, v in x.items()}


def to_html(blocks):
    blocks = safe(blocks)
    doc = {"pandoc-api-version": typeset.API, "meta": {}, "blocks": blocks}
    r = subprocess.run(["pandoc", "-f", "json", "-t", "html5", "--mathml", "--wrap=none"], input=json.dumps(doc), capture_output=True, text=True, check=True)
    return r.stdout.strip()


def title_html(t): return re.sub(r"\*(.+?)\*", r"<i>\1</i>", e(t))


def article_html(site, m, info):
    raw = lambda h: {"t": "RawBlock", "c": ["html", h]}
    top = min([b["c"][0] for b in info["flow"] if b["t"] == "Header"] + [9]); out = []; toc = []; done = set()
    floats = info["floats"]

    def cap(kind, n, inl): return f"<b>{kind} {n}.</b> " + re.sub(r"^<p>|</p>$", "", to_html([{"t": "Para", "c": inl}]))

    def emit(key):
        kind, n = key; done.add(key)
        if kind == "fig":
            src = Path(floats[key][0][0]); name = f"{m['id']}-fig{n}{src.suffix.lower()}"
            shutil.copy(src, site / "articles" / name); w, h = typeset.Image.open(src).size
            out.append(raw(f'<figure id="fig-{n}"><a href="{name}"><img src="{name}" width="{w}" height="{h}" loading="lazy" alt="Figure {n}"></a><figcaption>{cap("Figure", n, floats[key][1])}</figcaption></figure>'))
        else:
            t, c, notes = floats[key]
            out.extend([raw(f'<figure id="tab-{n}" class="tab"><figcaption>{cap("Table", n, c)}</figcaption><div class="scroll">'), t, raw("</div>"),
                        *[{"t": "Para", "c": x} for x in notes], raw("</figure>")])

    for b in info["flow"]:
        if b["t"] == "Header":
            lvl = min(b["c"][0] - top + 2, 4); text = typeset.plain(b["c"][2]).strip().rstrip(":")
            ident = re.sub(r"\W+", "-", text.lower()).strip("-")
            if lvl == 2: toc.append((ident, text))
            out.append(raw(f'<h{lvl} id="{e(ident)}">{e(text)}</h{lvl}>')); continue
        out.append(b)
        for x in re.finditer(r"\b(Fig(?:ure|s)?\.?|Tables?)\s*(\d+)", typeset.plain(b["c"]), re.I):
            key = ("tab" if x[1][0] in "Tt" else "fig", int(x[2]))
            if key in floats and key not in done:
                for k in sorted(k for k in floats if k[0] == key[0] and k[1] <= key[1] and k not in done): emit(k)
    for k in sorted(set(floats) - done): emit(k)
    body = to_html(out)
    if info["numbered"]:
        n = len(info["refs"])
        def cite(x):
            if any(not 1 <= int(k) <= n for k in re.findall(r"\d+", x[2])): return x[0]
            return x[1] + re.sub(r"\d+", lambda k: f'<a href="#ref-{int(k[0])}">{k[0]}</a>', x[2]) + x[3]
        body = re.sub(r"([(\[])(\d{1,3}(?:\s?[,–-]\s?\d{1,3})*)([)\]])", cite, body)
    toc.append(("references", "References"))
    items = "".join(f'<li id="ref-{i}">{re.sub(r"^<p>|</p>$", "", to_html([{"t": "Para", "c": r}]))}</li>' for i, r in enumerate(info["refs"], 1))
    items = re.sub(r"(?<![\"'>/])(https?://[^\s<]+[^\s<.,;)])", r'<a href="\1">\1</a>', items)
    refs = f'<h2 id="references">References</h2><ol class="refs{"" if info["numbered"] else " plain"}">{items}</ol>'
    return to_html(info["abstract"]), body + refs, toc


def shell(site):
    """Head, header and footer of the site, taken from a page that has them, with links that work one folder down."""
    s = (site / "status.html").read_text()
    s = re.sub(r'(href|src)="(?!https?:|#|mailto:|data:|\.\./)([^"]+)"', r'\1="../\2"', s)
    return s[s.index('<link rel="icon"'):s.index('<link rel="stylesheet" href="../style.css')], s[s.index("<header>"):s.index("<main>")], s[s.index("<footer"):s.index("</footer>") + 9]


def publish(site, m, info, pdf):
    site = Path(site); doi = f"https://doi.org/{m['doi']}"; name = f"microsphere-{m['id']}.pdf"; url = f"{SITE}articles/{m['id']}.html"
    arch = (site / "archive.html").read_text(); index = (site / "index.html").read_text(); smap = (site / "sitemap.xml").read_text()
    here = f'href="articles/{m["id"]}.html"' in arch          # an earlier run got this far: write the same again
    if not here and doi in arch: raise Refused(f"The DOI {m['doi']} already belongs to another article on the website.")
    if not here and (site / "papers" / name).exists(): raise Refused(f"There is already an article in volume {m['volume']}, issue {m['issue']} that starts on page {m['firstpage']}.")
    (site / "articles").mkdir(exist_ok=True); shutil.copy(pdf, site / "papers" / name)
    abstract, body, toc = article_html(site, m, info); head, header, footer = shell(site)
    plain = m["title"].replace("*", ""); names = [a["name"] for a in m["authors"]]
    affs = {a["mark"]: a["text"] for a in m["affiliations"]}
    tags = [("citation_journal_title", "Microsphere"), ("citation_issn", "2583-5327"), ("citation_publisher", "INSCR and Phixgen Pvt Ltd"), ("citation_title", plain)]
    for a in m["authors"]:
        tags.append(("citation_author", a["name"]))
        tags += [("citation_author_institution", affs[k]) for k in (a["marks"].split(",") if len(affs) > 1 else [""]) if k in affs]
        if a.get("orcid"): tags.append(("citation_author_orcid", "https://orcid.org/" + a["orcid"]))
    tags += [("citation_publication_date", m["dates"]["published"].replace("-", "/")), ("citation_volume", m["volume"]), ("citation_issue", m["issue"]),
             ("citation_firstpage", m["firstpage"]), ("citation_lastpage", m["lastpage"]), ("citation_doi", m["doi"]),
             ("citation_pdf_url", f"{SITE}papers/{name}"), ("citation_fulltext_html_url", url), ("citation_language", "en")]
    tags += [("citation_keywords", k) for k in m["keywords"]]
    desc = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", abstract)); desc = html.unescape(desc)[:155].rsplit(" ", 1)[0] + "…"
    sup = lambda s: f"<sup>{e(s)}</sup>" if s else ""
    au = ", ".join(f'<span>{e(a["name"])}{sup(a["marks"])}' + (f' <a href="https://orcid.org/{a["orcid"]}" title="ORCID iD"><img src="../typesetting/logo/orcid.svg" width="16" height="16" alt="ORCID"></a>' if a.get("orcid") else "") + "</span>" for a in m["authors"])
    cite = f"{', '.join(names)} ({m['year']}). {title_html(m['title'])}. Microsphere {m['volume']}({m['issue']}), {m['pages']}. "
    where = f"Volume {m['volume']}, Issue {m['issue']}, {m['year']} · Pages {m['pages']}"
    (site / "articles" / f"{m['id']}.html").write_text(f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{e(plain)} · Microsphere</title>
<meta name="description" content="{e(desc)}">
<link rel="canonical" href="{url}">
{chr(10).join(f'<meta name="{k}" content="{e(v)}">' for k, v in tags)}
<meta property="og:type" content="article">
<meta property="og:site_name" content="Microsphere">
<meta property="og:title" content="{e(plain)}">
<meta property="og:url" content="{url}">
{head}<link rel="stylesheet" href="../style.css">
<link rel="stylesheet" href="../article.css">
</head>
<body>
{header}<main>
<section class="band ptitle"><div class="wrap"><p class="where">{e(m['kind'])} · {where} · Open access</p><h1>{title_html(m['title'])}</h1><p class="by">{au}</p>
<div class="acts"><a class="btn" href="../papers/{name}">Download PDF</a><a class="btn ghost" href="{doi}">{doi}</a></div></div></section>
<section class="band two art"><div class="wrap">
<article class="prose">
<h2 id="abstract">Abstract</h2>
{abstract}
<p><b>Keywords:</b> {e('; '.join(m['keywords']))}</p>
{body}
</article>
<aside><h3>On this page</h3><ul><li><a href="#abstract">Abstract</a></li>{''.join(f'<li><a href="#{e(i)}">{e(t)}</a></li>' for i, t in toc)}</ul>
<h3>About this article</h3><dl>
{''.join(f'<dt>{e(a)}</dt><dd>{e(b)}</dd>' for a, b in m['history'])}
<dt>Affiliations</dt><dd>{'<br>'.join(sup(a['mark']) + e(a['text']) for a in m['affiliations'])}{''.join('<br>' + sup(n['mark']) + e(n['text']) for n in m['authornotes'])}</dd>
<dt>Correspondence</dt><dd>{e(m['correspondence'])}</dd>
<dt>How to cite</dt><dd>{cite}<a href="{doi}">{doi}</a></dd>
<dt>Licence</dt><dd>© The Author(s) {m['year']}. <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></dd></dl></aside>
</div></section>
</main>
{footer}
</body>
</html>
""")
    m = {**m, "authors": [a if a["corresp"] else {k: v for k, v in a.items() if k != "email"} for a in m["authors"]]}   # only this address is printed
    (site / "articles" / f"{m['id']}.json").write_text(json.dumps({k: v for k, v in m.items() if k != "status"}, ensure_ascii=False, indent=1) + "\n")
    if here: return
    entry = (f'<article><div class="kind">{e(m["kind"])} · {where} · Open access</div><h3><a href="articles/{m["id"]}.html">{title_html(m["title"])}</a></h3>'
             f'<div class="au">{e(", ".join(names))}</div><div class="links"><a href="articles/{m["id"]}.html">Read online</a><a href="papers/{name}">PDF</a><a href="{doi}">{doi}</a></div></article>')
    vid = f"v-{m['volume']}-{m['issue']}"; vol = f"<h2>Volume {m['volume']}, Issue {m['issue']}</h2>"
    count = lambda n: f"{n} article" + ("" if n == 1 else "s")
    if vol in arch:       # after the articles already in this issue
        i = arch.index(vol); nxt = arch.find('<div class="vol"', i); end = nxt if nxt > 0 else arch.index("</article></div>", arch.rfind("<article>")) + 16
        j = arch.rindex("</div>", i, end); block = arch[i:j] + entry
        block = re.sub(r"(<span>\d{4} · )\d+ articles?", lambda x: x[1] + count(block.count("<article>")), block, count=1)
        arch = arch[:i] + block + arch[j:]
    else:                 # a new issue, at the top
        i = arch.index('<div class="vol"')
        arch = arch[:i] + f'<div class="vol" id="{vid}"><div class="head">{vol}<span>{m["year"]} · {count(1)}</span></div>{entry}</div>' + arch[i:]
        arch = re.sub(r'(<nav class="toc" aria-label="Issues">)', lambda x: x[1] + f'<a href="#{vid}">Volume {m["volume"]}, Issue {m["issue"]}, {m["year"]}</a>', arch, count=1)
    arch = re.sub(r"All \d+ articles", lambda x: f"All {len(re.findall('<article>', arch))} articles", arch, count=1)
    # the homepage lists the current issue
    a = index.index('<div id="arts">') + len('<div id="arts">'); z = index.rindex("</article>", a, index.index("</section>", a)) + len("</article>")
    label = f"Volume {m['volume']}, Issue {m['issue']}, {m['year']}"; h = index.rindex("<h2>Current issue</h2><span>", 0, a)
    now = re.match(r"<h2>Current issue</h2><span>([^<]*)</span>", index[h:])[1]
    if now == label: index = index[:z] + entry + index[z:]
    elif tuple(map(int, re.findall(r"\d+", label)[:2])) > tuple(map(int, re.findall(r"\d+", now)[:2])):
        index = index[:h] + f"<h2>Current issue</h2><span>{label}</span>" + index[h + len(f"<h2>Current issue</h2><span>{now}</span>"):a] + entry + index[z:]
    smap = smap.replace("</urlset>", f"  <url><loc>{url}</loc></url>\n  <url><loc>{SITE}papers/{name}</loc></url>\n</urlset>")
    (site / "archive.html").write_text(arch); (site / "index.html").write_text(index); (site / "sitemap.xml").write_text(smap)
