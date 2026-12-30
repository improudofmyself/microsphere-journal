#!/usr/bin/env python3
"""PubMed Central package (JATS XML, TIFF figures, PDF) for an article that has been typeset.

Called by typesetting/worker.py when an article is published. By hand, for an article already on the website:

    python3 tools/jats/pmc.py word.docx articles/v4i1-p1.json papers/microsphere-v4i1-p1.pdf outdir

The text comes from the same reading of the Word file as the PDF and the web page (typeset.build), so the three agree.
Anything a person should look at is returned, or printed as CHECK, and is written into check.txt in the package's folder.
"""
import collections, json, re, shutil, subprocess, sys, tempfile, zipfile
from pathlib import Path
from xml.sax.saxutils import escape
from lxml import etree
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "typesetting"))
import typeset

PUBLIC = "-//NLM//DTD JATS (Z39.96) Journal Publishing DTD v1.3 20210610//EN"
PUBLISHER = "Indian Network for Soil Contamination Research and Phixgen Pvt Ltd"
LICENCE = "https://creativecommons.org/licenses/by/4.0/"
KINDS = {"research article": "research-article", "review": "review-article", "short communication": "brief-report",
         "methods": "methods-article", "editorial": "editorial"}
esc = lambda s: escape(str(s), {'"': "&quot;"})


# ---- text runs: [text, formats, 0]. Finds citations, web addresses and the parts of a reference.
txt = lambda runs: re.sub(r"\s+", " ", "".join(r[0] for r in runs)).strip()


def segs(runs):
    out=[]
    for t,f,z in runs:
        t=re.sub(r'\s+',' ',t)
        if not t: continue
        if not t.strip(): f=out[-1][1] if out else frozenset()
        if out and out[-1][0].endswith(' ') and t.startswith(' '): t=t[1:]
        if not t: continue
        if out and out[-1][1]==f: out[-1][0]+=t
        else: out.append([t,f])
    if out: out[0][0]=out[0][0].lstrip(); out[-1][0]=out[-1][0].rstrip()
    return [x for x in out if x[0]]
def fmt(t,f,drop=()):
    if not t.strip(): return esc(t)
    lead=t[:len(t)-len(t.lstrip())]; tail=t[len(t.rstrip()):]; s=esc(t.strip())
    for k,e in (('sup','sup'),('sub','sub'),('i','italic'),('b','bold')):
        if k in f and k not in drop: s=f'<{e}>{s}</{e}>'
    return esc(lead)+s+esc(tail)
URL=re.compile(r'(?:https?://|www\.)[^\s<>"“”]+[^\s<>"“”.,;:)\]]')


class Links:
    def __init__(s): s.floats={}; s.refs={}; s.numref=False; s.style='['; s.auth={}
    def find(s,t,incite=True):
        L=[]
        for m in URL.finditer(t):
            u=m[0]
            L.append((m.start(),m.end(),'<ext-link ext-link-type="uri" xlink:href="%s">'%esc(u if u.startswith('http') else 'http://'+u),'</ext-link>'))
        if not incite: return L
        def free(a,b): return all(b<=x[0] or a>=x[1] for x in L)
        for m in re.finditer(r'\b(Suppl(?:ementary|\.)?\s+)?(Fig(?:ure)?s?\.?|Tables?\.?)\s*[-–]?\s*(S?\d+)\s?([A-Za-z](?![A-Za-z]))?((?:\s*(?:,|and|&|–|-|to)\s*\d+[A-Za-z]?(?![\w.%]*\w))*)',t,re.I):
            k='table' if m[2].lower().startswith('table') else 'fig'; q='s' if m[1] and not m[3].lower().startswith('s') else ''
            def look(n,l): return s.floats.get(k+q+n.lower()+(l or '').lower()) or s.floats.get(k+q+n.lower())
            i=look(m[3],m[4])
            e=m.end(4) if m[4] else m.end(3)
            if i and free(m.start(),e): L.append((m.start(),e,f'<xref ref-type="{"table" if k=="table" else "fig"}" rid="{i}">','</xref>'))
            for n in re.finditer(r'(\d+)([A-Za-z]?)',m[5]):
                i=look(n[1],n[2]); a=m.start(5)+n.start(); b=m.start(5)+n.end()
                if i and free(a,b): L.append((a,b,f'<xref ref-type="{"table" if k=="table" else "fig"}" rid="{i}">','</xref>'))
        if s.numref and s.style:
            op,cl=('\\[','\\]') if s.style=='[' else ('\\(','\\)')
            for m in re.finditer(op+r'\s*(\d{1,3}(?:\s*[,;–\-]\s*\d{1,3})*)\s*,?\s*'+cl,t):
                for n in re.finditer(r'\d+',m[1]):
                    a=m.start(1)+n.start(); b=m.start(1)+n.end()
                    if int(n[0]) in s.refs and free(a,b): L.append((a,b,f'<xref ref-type="bibr" rid="{s.refs[int(n[0])]}">','</xref>'))
        if s.auth:
            for m in re.finditer(r"([A-ZÀ-Þ][\w’'À-ÿ\-]+)((?:\s+(?:et\.?\s*al\.?,?|(?:and|&)\s+[A-ZÀ-Þ][\w’'À-ÿ\-]+))?,?\s*\(?)((?:19|20)\d\d)([a-z]?)\)?",t):
                i=s.auth.get((m[1].lower(),m[3]+m[4])) or s.auth.get((m[1].lower(),m[3]))
                e=m.end(4)
                if i and free(m.start(),e): L.append((m.start(),e,f'<xref ref-type="bibr" rid="{i}">','</xref>'))
        return L
def inline(runs,links=None,cite=True,drop=()):
    S=segs(runs); t=''.join(x[0] for x in S)
    L=sorted(links.find(t,cite)) if links else []
    if not L: return ''.join(fmt(a,f,drop) for a,f in S)
    out=''; pos=0; idx=0; cut=[]
    for a,f in S: cut.append((pos,pos+len(a),f)); pos+=len(a)
    def part(a,b): return ''.join(fmt(t[max(a,x):min(b,y)],f,drop) for x,y,f in cut if min(b,y)>max(a,x))
    p=0
    for a,b,o,c in L:
        if a<p: continue
        out+=part(p,a)+o+part(a,b)+c; p=b
    return out+part(p,len(t))


def ref_xml(rid,label,runs):
    t=txt(runs); L=[]
    typ='journal'
    if re.search(r'\b(dissertation|thesis)\b',t,re.I): typ='thesis'
    elif re.search(r'\b(eds?\.\)|\(eds?\.?\)|In:|Springer|Press|Elsevier Inc|Publish(ers|ing)|Academic)\b',t) and not re.search(r'\d+\s*(\(\d+\))?\s*[:,]\s*(pp\.?\s*)?[eA-Z]?\d+',t): typ='book'
    elif URL.search(t) and not re.search(r'doi\.org|doi:',t) and not re.search(r'\d+\s*(\(\d+\))?\s*[:,]\s*\d+',t): typ='other'
    S=segs(runs); full=''.join(x[0] for x in S)
    dm=re.search(r'(?:https?://(?:dx\.)?doi\.org/|doi:?\s*(?:https?://(?:dx\.)?doi\.org/)?)\s*(10\.\d{4,9}/\s?[^\s,;]+)',full,re.I) or re.search(r'\b(10\.\d{4,9}/[^\s,;]+)',full)
    if dm:
        a,b=dm.span(1); 
        while full[b-1] in '.)]' and not (full[b-1]==')' and '(' in full[a:b]): b-=1
        L.append((a,b,'<pub-id pub-id-type="doi">','</pub-id>',True))
    for u in URL.finditer(full):
        if dm and u.start()<=dm.start(1)<=u.end(): continue
        L.append((u.start(),u.end(),'<ext-link ext-link-type="uri" xlink:href="%s">'%esc(u[0] if u[0].startswith('http') else 'http://'+u[0]),'</ext-link>',False))
    ym=re.search(r'\(((?:19|20)\d\d)[a-z]?\b|[,.]\s((?:19|20)\d\d)[a-z]?(?=[.;,:)]|\s*$)|\b((?:19|20)\d\d)(?=[.;:])',full)
    if not ym:
        ym=next((y for y in re.finditer(r'(?<![\d/.\-–])((?:19|20)\d\d)(?![\d\-–/])()()',full) if y.start()>8 and all(not(a<=y.start()<b) for a,b,*_ in L)),None)
    if ym:
        g=next(k for k in (1,2,3) if ym[k]); L.append((ym.start(g),ym.end(g),'<year>','</year>',True))
    vm=re.search(r'(?<![\d./-])(\d{1,4})\s*(?:\((\d[\d\-–/]*|S\d+|Suppl[^)]*)\))?\s*[:,]\s*(?:pp?\.?\s*)?([eA-Z]{0,2}\d+)(?:\s*[-–−]\s*([eA-Z]?\d+))?',full) if typ=='journal' else None
    cands=[v for v in re.finditer(r'(?<![\d./\-–])(\d{1,4})\s*(?:\((\d[\d\-–/]*|S\d+|Suppl[^)]*)\))?\s*[:,]\s*(?:pp?\.?\s*)?([eA-Z]{0,2}\d+)(?:\s*[-–−]\s*([eA-Z]?\d+))?',full) if not re.fullmatch(r'(19|20)\d\d',v[1]) and not re.fullmatch(r'(19|20)\d\d',v[3]) ] if typ=='journal' else []
    if cands:
        v=cands[-1]
        for g,e in ((1,'volume'),(2,'issue'),(3,'fpage'),(4,'lpage')):
            if v[g]: L.append((v.start(g),v.end(g),f'<{e}>',f'</{e}>',True))
    L.sort(); out=''; p=0; pos=0; cut=[]
    for a,f in S: cut.append((pos,pos+len(a),f)); pos+=len(a)
    def part(a,b,pl=False): return esc(full[a:b]) if pl else ''.join(fmt(full[max(a,x):min(b,y)],f) for x,y,f in cut if min(b,y)>max(a,x))
    for a,b,o,c,pl in L:
        if a<p: continue
        out+=part(p,a)+o+(esc(re.sub(r'\s','',full[a:b])) if 'doi' in o else part(a,b,pl))+c; p=b
    out+=part(p,len(full))
    return f'<ref id="{rid}">'+(f'<label>{label}</label>' if label else '')+f'<mixed-citation publication-type="{typ}">{out}</mixed-citation></ref>'

SECT=[('intro',r'^(\d+\.?\s*)?introduction'),('materials|methods',r'materials? (and|&) methods?'),('methods',r'^(\d+\.?\s*)?(methods?|methodology)'),('results|discussion',r'results? (and|&) discussion'),('results',r'^(\d+\.?\s*)?results?\b'),('discussion',r'^(\d+\.?\s*)?discussions?\b'),('conclusions',r'^(\d+\.?\s*)?(conclusions?|summary)\b')]
def sectype(t):
    for k,p in SECT:
        if re.search(p,t.strip(),re.I): return f' sec-type="{k}"'
    return ''


# ---- the Word file, as pandoc reads it
class Article:
    def __init__(self, meta, info, out):
        self.m, self.info, self.out = meta, info, Path(out)
        self.base = f"microsphere-{meta['volume']}-{int(meta['issue']):02d}-p{meta['firstpage']}"
        self.held, self.notes, self.problems, self.links = [], [], [], Links()
        self.figs = self.maths = 0

    def check(self, m):
        if m not in self.problems: self.problems.append(m)

    def hold(self, xml):
        """Finished XML inside running text: one private character stands for it until the end."""
        self.held.append(xml); return chr(0xE000 + len(self.held) - 1)

    def release(self, s):
        while re.search("[\ue000-\uf8ff]", s): s = re.sub("[\ue000-\uf8ff]", lambda m: self.held[ord(m[0]) - 0xE000], s)
        return s

    def runs(self, xs, f=frozenset()):
        out = []; add = lambda t, g=f: out.append((t, g, 0))
        for x in xs:
            t, c = x["t"], x.get("c")
            if t == "Str": add(re.sub("[\ue000-\uf8ff]", self.private, c))
            elif t in ("Space", "SoftBreak", "LineBreak"): add(" ")
            elif t == "Emph": out += self.runs(c, f | {"i"})
            elif t == "Strong": out += self.runs(c, f | {"b"})
            elif t == "Superscript": out += self.runs(c, f if typeset.plain(c) == "°" else f | {"sup"})
            elif t == "Subscript": out += self.runs(c, f | {"sub"})
            elif t in ("Underline", "SmallCaps", "Strikeout"): out += self.runs(c, f)
            elif t == "Span": out += self.runs(c[1], f)
            elif t == "Quoted": add("“" if c[0]["t"] == "DoubleQuote" else "‘"); out += self.runs(c[1], f); add("”" if c[0]["t"] == "DoubleQuote" else "’")
            elif t == "Link":
                url, words = c[2][0], typeset.plain(c[1])
                if re.match(r"https?://", url) and not re.search(r"https?://|www\.|10\.\d{4}", words) and words.strip():
                    add(self.hold(f'<ext-link ext-link-type="uri" xlink:href="{esc(url)}">{inline(self.runs(c[1]))}</ext-link>'))
                else: out += self.runs(c[1], f)
            elif t == "Math": add(self.hold(self.math(x)))
            elif t == "Note":
                n = len(self.notes) + 1; self.notes.append(None)
                self.notes[n - 1] = f'<fn id="fn{n}"><label>{n}</label>{self.paras(c)}</fn>'
                add(self.hold(f'<xref ref-type="fn" rid="fn{n}"><sup>{n}</sup></xref>'))
            elif t == "Code": add(c[1])
            elif t != "Image": self.check(f"something in the text could not be read ({t})"); add(typeset.plain(x))
        return out

    def private(self, m):
        self.check(f"a character from a symbol font (U+{ord(m[0]):04X}) has no meaning outside Word; retype it as an ordinary character"); return "\ufffd"

    def math(self, x):
        doc = {"pandoc-api-version": typeset.API, "meta": {}, "blocks": [{"t": "Para", "c": [x]}]}
        r = subprocess.run(["pandoc", "-f", "json", "-t", "jats"], input=json.dumps(doc), capture_output=True, text=True, check=True).stdout
        kind, body = re.search(r"<(inline|disp)-formula>.*?(<mml:math.*</mml:math>)", r, re.S).groups(); self.maths += 1
        return f'<{kind}-formula>' + re.sub(r"\s*\n\s*", " ", body).replace("<mml:math ", f'<mml:math id="math{self.maths}" ', 1) + f"</{kind}-formula>"

    def text(self, inl, **k): return inline(self.runs(inl), self.links, **k)

    def paras(self, blocks):
        out = ""
        for b in blocks:
            t, c = b["t"], b.get("c")
            if t in ("Para", "Plain"): s = self.text(c); out += f"<p>{s}</p>" if s else ""
            elif t in ("BulletList", "OrderedList"):
                items = c if t == "BulletList" else c[1]
                kind = "bullet" if t == "BulletList" else {"LowerAlpha": "alpha-lower", "UpperAlpha": "alpha-upper", "LowerRoman": "roman-lower", "UpperRoman": "roman-upper"}.get(c[0][1]["t"], "order")
                out += f'<list list-type="{kind}">' + "".join(f"<list-item>{self.paras(i)}</list-item>" for i in items) + "</list>"
            elif t == "BlockQuote": out += f"<disp-quote>{self.paras(c)}</disp-quote>"
            else: self.check(f"part of the text could not be read ({t})"); out += f"<p>{esc(typeset.plain(b))}</p>"
        return out

    def caption(self, inl):
        """The first sentence is the title, the rest the description."""
        r = self.runs(inl); S = segs(r); full = "".join(x[0] for x in S)
        if not full: return ""
        cut = next((m for m in re.finditer(r"(?<=[a-z0-9)\]%])\.\s+(?=[A-Z(])", full) if m.start() > 12 and not re.search(r"\b(sp|spp|Fig|vs|cf|al|etc|No|var|P|S|B|Dr)$", full[:m.start()])), None)
        def part(a, b):
            o, p = [], 0
            for x, f in S:
                q = p + len(x)
                if min(b, q) > max(a, p): o.append((x[max(a, p) - p:min(b, q) - p], f, 0))
                p = q
            return inline(o, self.links, drop=("b",))
        if not cut: return f"<caption><title>{part(0, len(full))}</title></caption>"
        return f"<caption><title>{part(0, cut.start() + 1)}</title><p>{part(cut.end(), len(full))}</p></caption>"

    def table(self, n, node, cap, notes):
        _, _, specs, head, bodies, foot = node["c"]
        heads, rows = list(head[1]), [r for b in bodies for r in b[2] + b[3]] + list(foot[1])
        if not heads: heads, rows = rows[:1], rows[1:]
        def row(r, tag):
            out = ""
            for _, al, rs, cs, bl in r[1]:
                a = {"AlignLeft": ' align="left"', "AlignRight": ' align="right"', "AlignCenter": ' align="center"'}.get(al["t"], "")
                a += (f' colspan="{cs}"' if cs > 1 else "") + (f' rowspan="{rs}"' if rs > 1 else "")
                body = "<break/>".join(filter(None, (self.text(b["c"], drop=("b",) if tag == "th" else ()) for b in bl if b["t"] in ("Para", "Plain"))))
                if any(b["t"] not in ("Para", "Plain") for b in bl): self.check(f"a cell of Table {n} holds something other than text")
                out += f"<{tag}{a}>{body}</{tag}>" if body else f"<{tag}{a}/>"
            return f"<tr>{out}</tr>"
        foot = "".join(f'<fn id="tab{n}fn{i}"><p>{self.text(x)}</p></fn>' for i, x in enumerate(notes, 1))
        return (f'<table-wrap id="tab{n}" position="float"><label>Table {n}</label>{self.caption(cap)}<table frame="hsides" rules="groups"><thead>'
                + "".join(row(r, "th") for r in heads) + "</thead><tbody>" + "".join(row(r, "td") for r in rows) + "</tbody></table>"
                + (f"<table-wrap-foot>{foot}</table-wrap-foot>" if foot else "") + "</table-wrap>")

    def figure(self, n, files, cap):
        if len(files) > 1: self.check(f"Figure {n} is made of {len(files)} pictures")
        g = ""
        for f in files:
            self.figs += 1; name = f"{self.base}-g{self.figs:03d}.tif"; im = Image.open(f)
            if im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info:
                im = im.convert("RGBA"); flat = Image.new("RGB", im.size, "white"); flat.paste(im, mask=im.getchannel("A")); im = flat
            elif im.mode not in ("RGB", "L", "1"): im = im.convert("RGB")
            wide = ("Figure", n) in typeset.WIDE; inches = (typeset.FULL if wide else typeset.COL) / 72; dpi = round(im.width / inches)
            if dpi < 300: self.check(f"Figure {n} is {im.width} by {im.height} pixels, {dpi} dpi at its printed size; PubMed Central asks for at least 300. Ask the authors for a larger file")
            im.save(self.out / name, compression="tiff_lzw", dpi=(max(dpi, 72),) * 2)
            g += f'<graphic xlink:href="{name}" mimetype="image" mime-subtype="tiff"/>'
        return f'<fig id="fig{n}" position="float"><label>Figure {n}</label>{self.caption(cap)}{g}</fig>'

    # ---- sections
    def tree(self):
        flow = self.info["flow"]; top = min([b["c"][0] for b in flow if b["t"] == "Header"] + [1]); root = [0, None, [], []]; path = [root]
        for b in flow:
            if b["t"] != "Header": path[-1][2].append(b); continue
            lvl = b["c"][0] - top + 1
            if re.match(r"[\d.\s]*acknowledge?ments?\W*$", typeset.plain(b["c"][2]), re.I): lvl = 1
            while path[-1][0] >= lvl: path.pop()
            s = [lvl, b["c"][2], [], []]; path[-1][3].append(s); path.append(s)
        return root

    def section(self, s, kind=None):
        self.secs += 1; me = self.secs
        title = self.text(s[1], cite=False, drop=("b",)).rstrip(" :"); num = re.match(r"^(\d+(?:\.\d+)*\.?)\s+(.+)$", title)
        kind = f' sec-type="{kind}"' if kind else sectype(typeset.plain(s[1]))
        return f'<sec id="sec{me}"{kind}>' + (f"<label>{num[1]}</label><title>{num[2]}</title>" if num else f"<title>{title}</title>") + self.content(s) + "</sec>"

    def content(self, s):
        out = ""
        for b in s[2]:
            x = self.paras([b]); out += x
            for i in re.findall(r'ref-type="(?:fig|table)" rid="([^"]+)"', x):
                if i in self.floats: out += self.floats.pop(i)
        return out + "".join(self.section(k) for k in s[3])

    def front(self, coi, kwds):
        m = self.m; A = []
        kind = KINDS.get(m["kind"].lower()) or "research-article"
        if m["kind"].lower() not in KINDS: self.check(f"the article type '{m['kind']}' is new; it was marked as a research article")
        A += [f'<article-id pub-id-type="publisher-id">{m["id"]}</article-id>', f'<article-id pub-id-type="doi">{esc(m["doi"])}</article-id>',
              f'<article-categories><subj-group subj-group-type="heading"><subject>{esc(m["kind"])}</subject></subj-group></article-categories>',
              "<title-group><article-title>" + re.sub(r"\*(.+?)\*", r"<italic>\1</italic>", esc(m["title"])) + "</article-title></title-group>"]
        ids = {a["mark"]: i for i, a in enumerate(m["affiliations"], 1)}; many = len(ids) > 1; c = ""
        corr = [a for a in m["authors"] if a.get("corresp")] or m["authors"][:1]; equal = [a for a in m["authors"] if a.get("equal")]; equal = equal if len(equal) > 1 else []
        for a in m["authors"]:
            c += '<contrib contrib-type="author"' + (' corresp="yes"' if a in corr else "") + (' equal-contrib="yes"' if a in equal else "") + ">"
            if a.get("orcid"): c += f'<contrib-id contrib-id-type="orcid">https://orcid.org/{esc(a["orcid"])}</contrib-id>'
            c += f'<name><surname>{esc(a["surname"])}</surname>' + (f'<given-names>{esc(a["given"])}</given-names>' if a.get("given") else "") + "</name>"
            if not a.get("given"): self.check(f"{a['name']} has one name only; confirm that it is the family name")
            for k in (a["marks"].split(",") if many else [""]):
                if k in ids: c += f'<xref ref-type="aff" rid="aff{ids[k]}">' + (f"<sup>{esc(k)}</sup>" if k else "") + "</xref>"
            if a in corr: c += '<xref ref-type="corresp" rid="cor1">*</xref>'
            if a in equal: c += '<xref ref-type="fn" rid="eq1">#</xref>'
            c += "</contrib>"
        A.append(f"<contrib-group>{c}</contrib-group>")
        for i, a in enumerate(m["affiliations"], 1):
            t = esc(a["text"])
            if a.get("country") and "," in t: h, l = t.rsplit(",", 1); t = f'{h}, <country country="{a["country"]}">{l.strip()}</country>'
            else: self.check(f"the country of affiliation {i} was not recognised")
            A.append(f'<aff id="aff{i}">' + (f'<label>{esc(a["mark"])}</label>' if a["mark"] else "") + t + "</aff>")
        # Only the corresponding authors' addresses are public.
        note = '<corresp id="cor1"><label>*</label>Corresponding author' + ("s" if len(corr) > 1 else "") + ": " + "; ".join(esc(a["name"]) + (f', <email>{esc(a["email"])}</email>' if a.get("email") else "") for a in corr) + "</corresp>"
        if equal: note += '<fn fn-type="equal" id="eq1"><label>#</label><p>These authors contributed equally.</p></fn>'
        if coi: note += f'<fn fn-type="coi-statement" id="coi1">{coi}</fn>'
        else: self.check("there is no conflict of interest statement under a heading of its own")
        A.append(f"<author-notes>{note}</author-notes>")
        def date(iso): y, mo, d = iso.split("-"); return f"<day>{d}</day><month>{mo}</month><year>{y}</year>"
        D = m["dates"]; y = m["year"]
        A += [f'<pub-date date-type="pub" publication-format="electronic" iso-8601-date="{D["published"]}">{date(D["published"])}</pub-date>',
              f'<pub-date date-type="collection" publication-format="electronic"><year>{y}</year></pub-date>',
              f'<volume>{m["volume"]}</volume><issue>{m["issue"]}</issue><fpage>{m["firstpage"]}</fpage><lpage>{m["lastpage"]}</lpage>',
              "<history>" + "".join(f'<date date-type="{k}" iso-8601-date="{D[k]}">{date(D[k])}</date>' for k in ("received", "accepted") if D.get(k)) + "</history>",
              f"<permissions><copyright-statement>© The Author(s) {y}</copyright-statement><copyright-year>{y}</copyright-year><copyright-holder>The Author(s)</copyright-holder>"
              f'<license license-type="open-access"><ali:license_ref>{LICENCE}</ali:license_ref><license-p>This is an open access article distributed under the terms of the <ext-link ext-link-type="uri" xlink:href="{LICENCE}">Creative Commons Attribution 4.0 International License</ext-link>, which permits unrestricted use, distribution, and reproduction in any medium, provided the original work is properly cited.</license-p></license></permissions>',
              f"<abstract>{self.paras(self.info['abstract'])}</abstract>"]
        if kwds: A.append('<kwd-group kwd-group-type="author">' + "".join(f"<kwd>{esc(k)}</kwd>" for k in kwds) + "</kwd-group>")
        fund = [f for f in m.get("funding") or [] if f.get("source") and not re.match(r"(none|nil|no|not applicable|n/?a)\b", f["source"].strip(), re.I)]
        if fund: A.append("<funding-group>" + "".join(f'<award-group><funding-source>{esc(f["source"])}</funding-source>' + (f'<award-id>{esc(f["award"])}</award-id>' if f.get("award") else "") + "</award-group>" for f in fund) + "</funding-group>")
        return kind, A

    def write(self, pdf):
        self.out.mkdir(parents=True, exist_ok=True); info = self.info; self.secs = 0
        # what can be cited
        refs = [self.runs(r) for r in info["refs"]]
        body = " ".join(typeset.plain(b.get("c")) for b in info["flow"]); numbered = bool(info["numbered"])
        if not numbered:      # a list numbered by Word itself has no numbers in its text
            cited = [int(n) for g in re.findall(r"\[(\d{1,3}(?:\s*[,;–-]\s*\d{1,3})*)\]", body) for n in re.findall(r"\d+", g)]
            numbered = len(cited) > 2 and 1 <= min(cited) and max(cited) <= len(refs)
        for kind, n in info["floats"]: self.links.floats[("table" if kind == "tab" else "fig") + str(n)] = f"{kind}{n}"
        self.links.numref = numbered
        for i, r in enumerate(refs, 1):
            t = txt(r); a, y = re.match(r"\W*([A-ZÀ-Þa-z][\w’'À-ÿ\-]+)", t), re.search(r"\b((?:19|20)\d\d[a-z]?)\b", t)
            if numbered: self.links.refs[i] = f"ref{i}"
            elif a and y: self.links.auth.setdefault((a[1].lower(), y[1]), f"ref{i}")
        if numbered:
            count = lambda o, c: len(re.findall(o + r"\d{1,3}(?:\s*[,;–-]\s*\d{1,3})*" + c, body))
            self.links.style = "[" if count(r"\[", r"\]") >= count(r"\(", r"\)") else "("
        self.floats = {f"{k}{n}": self.table(n, *v) if k == "tab" else self.figure(n, *v) for (k, n), v in sorted(info["floats"].items(), key=lambda x: x[0])}
        # body and back matter
        root = self.tree(); main = ack = coi = back = ""
        for b in root[2]: main += self.paras([b])
        for s in root[3]:
            t = re.sub(r"^[\d.\s]+", "", typeset.plain(s[1])).strip(" :.").lower()
            if t.startswith("acknowledg"): ack += self.content(s)
            elif re.search(r"^(conflicts?|competing|declaration of (competing|conflict)).*interest", t) and not s[3]: coi += self.content(s)
            elif re.match(r"(declarations?|statements? and decl|funding|authors?\W*s?\W* contrib|data |availab|ethic|abbrev|informed consent|consent|credit|supplementary)", t):
                for k in [k for k in s[3] if re.search(r"^(conflicts?|competing).*interest", typeset.plain(k[1]).strip().lower())]: coi += self.content(k); s[3].remove(k)
                if s[2] or s[3]: back += self.section(s, "data-availability" if "availab" in t else "ethics-statement" if t.startswith("ethic") else "supplementary-material" if t.startswith("suppl") else None)
            else: main += self.section(s)
        rest = "".join(self.floats.values())
        for i in self.floats: self.check(f"{'Table' if i[:3] == 'tab' else 'Figure'} {i[3:]} is never cited in the text")
        lst = "".join(ref_xml(f"ref{i}", f"{i}." if numbered else "", r) for i, r in enumerate(refs, 1))
        kind, A = self.front(coi, self.m.get("keywords") or info["meta"]["keywordlist"])
        whole = main + rest + back
        A.append(f'<counts><fig-count count="{whole.count("<fig ")}"/><table-count count="{whole.count("<table-wrap ")}"/><ref-count count="{len(refs)}"/><page-count count="{self.m["lastpage"] - self.m["firstpage"] + 1}"/></counts>')
        notes = f"<fn-group>{''.join(self.notes)}</fn-group>" if self.notes else ""
        xml = (f'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE article PUBLIC "{PUBLIC}" "JATS-journalpublishing1-3.dtd">\n<article xmlns:mml="http://www.w3.org/1998/Math/MathML" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:ali="http://www.niso.org/schemas/ali/1.0/" article-type="{kind}" dtd-version="1.3" xml:lang="en">'
               f'<front><journal-meta><journal-id journal-id-type="publisher-id">microsphere</journal-id><journal-title-group><journal-title>Microsphere</journal-title></journal-title-group><issn pub-type="epub">2583-5327</issn><publisher><publisher-name>{PUBLISHER}</publisher-name></publisher></journal-meta>'
               f'<article-meta>{"".join(A)}</article-meta></front><body>{main}</body><back>' + (f"<ack><title>Acknowledgements</title>{ack}</ack>" if ack else "") + back + notes
               + f"<ref-list><title>References</title>{lst}</ref-list></back>" + (f"<floats-group>{rest}</floats-group>" if rest else "") + "</article>\n")
        xml = re.sub(r"<title><(italic|bold)>([^<]*)</\1></title>", r"<title>\2</title>", self.release(xml)); name = self.out / f"{self.base}.xml"
        name.write_text(xml, encoding="utf-8"); shutil.copy(pdf, self.out / f"{self.base}.pdf")
        for e in valid(xml): self.check(e)
        self.words(xml)
        return self.base

    def words(self, xml):
        """Every word of the Word file has to be in the XML."""
        src = self.info["abstract"] + self.info["flow"] + [{"t": "Para", "c": r} for r in self.info["refs"]]
        for k, v in self.info["floats"].items(): src += [{"t": "Para", "c": v[1]}] + ([v[0]] + [{"t": "Para", "c": n} for n in v[2]] if k[0] == "tab" else [])
        plain = re.sub(r"<(inline|disp)-formula>.*?</\1-formula>", " ", xml.split("?>", 1)[1], flags=re.S)
        plain = re.sub(r"</?(italic|bold|sup|sub|xref|ext-link|year|volume|issue|fpage|lpage|pub-id|email|country)\b[^>]*>", "", plain); plain = re.sub(r"<[^>]+>", "\n", plain)
        import html
        have = collections.Counter(typeset.tokens(html.unescape(plain))); lost = [w for w in (collections.Counter(typeset.tokens(typeset.spaced(src))) - have).elements() if len(w) > 1]
        lost = [w for w in lost if w.lower() not in ("acknowledgements", "acknowledgments", "acknowledgement", "acknowledgment", "conflict", "conflicts", "competing", "interest", "interests", "of")]
        if lost: self.check(f"{len(lost)} words of the Word file are missing from the XML: {', '.join(lost[:12])}")


def valid(xml):
    """Errors against the JATS 1.3 rules, and links that lead nowhere."""
    with tempfile.TemporaryDirectory() as t:
        with zipfile.ZipFile(HERE / "jats-1.3-dtd.zip") as z: z.extractall(t)
        dtd = etree.DTD(str(Path(t) / "JATS-journalpublishing1-3.dtd"))
    doc = etree.fromstring(xml.encode(), etree.XMLParser(load_dtd=False, no_network=True, resolve_entities=False)); out = []
    if not dtd.validate(doc): out += [f"the XML breaks a JATS rule: {e.message}" for e in dtd.error_log.filter_from_errors()][:10]
    ids = collections.Counter(doc.xpath("//@id"))
    out += [f"the XML uses the id {i} twice" for i, n in ids.items() if n > 1] + [f"the XML links to {i}, which is not there" for i in sorted(set(doc.xpath("//@rid"))) if i not in ids]
    return out


def package(info, meta, pdf, folder):
    """Write folder/<name>.zip, ready for PubMed Central, and folder/<name>-check.txt. Returns the name and what to check."""
    folder = Path(folder); folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as t:
        a = Article(meta, info, t); name = a.write(pdf)
        with zipfile.ZipFile(folder / f"{name}.zip", "w", zipfile.ZIP_DEFLATED) as z:
            for f in sorted(Path(t).iterdir()): z.write(f, f.name)
        shutil.copy(Path(t) / f"{name}.xml", folder)
    (folder / f"{name}-check.txt").write_text("".join(f"- {p}\n" for p in a.problems) or "Nothing to check.\n", encoding="utf-8")
    return name, a.problems


if __name__ == "__main__":
    if len(sys.argv) != 5: sys.exit(__doc__)
    word, meta, pdf, out = sys.argv[1:]; meta = json.loads(Path(meta).read_text())
    with tempfile.TemporaryDirectory() as t: info = typeset.build(Path(word), meta, Path(t) / "again.pdf")
    name, problems = package(info, meta, pdf, out)
    for p in problems: print("CHECK", p)
    print(Path(out) / f"{name}.zip")
