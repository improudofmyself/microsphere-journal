#!/usr/bin/env python3
"""Typeset an accepted Word manuscript as a Microsphere PDF.

    python3 typeset.py manuscript.docx article.json out.pdf [--logo site|emblem]

The Word file supplies the text; article.json supplies what the submission
system already knows (authors, dates, DOI, pages). Problems that a person has
to look at are printed, one per line, starting with CHECK, or STOP when the
proof should not go to the authors as it is.
"""
import argparse, collections, copy, json, re, shutil, subprocess, sys, tempfile, unicodedata
from pathlib import Path
import pymupdf, typst
from PIL import Image

HERE = Path(__file__).resolve().parent
COL, FULL = 84.5 / 25.4 * 72, 176 / 25.4 * 72
FONT = pymupdf.Font(fontfile=str(HERE / "fonts/SourceSans3-Regular.ttf"))
WIDE = set()
problems = []
stops = []


def check(m, stop=False):
    """Something for a person to look at. With stop, the proof should not go to the authors as it is."""
    if m not in problems: problems.append(m)
    if stop and m not in stops: stops.append(m)


class Unusable(Exception):
    """The Word file cannot be typeset at all. The message is for the authors."""


def esc(s):
    return re.sub(r"([\\#$*_`<>@\[\]~=/+\-\"'])", r"\\\1", s).replace("\\-", "-").replace("\\'", "'").replace('\\"', '"')


def plain(x):
    if isinstance(x, list):
        return "".join(plain(i) for i in x)
    if isinstance(x, dict):
        t, c = x.get("t"), x.get("c")
        if t == "Str": return c
        if t in ("Space", "SoftBreak", "LineBreak"): return " "
        if t in ("Link", "Span", "Image"): return plain(c[1])
        if t == "Quoted": return "“" + plain(c[1]) + "”" if c[0]["t"] == "DoubleQuote" else "‘" + plain(c[1]) + "’"
        if t in ("Code", "Math"): return c[1]
        return plain(c) if c is not None else ""
    return ""


def math(x):
    """A Word equation, by way of pandoc's own converter."""
    r = subprocess.run(["pandoc", "-f", "json", "-t", "typst"], capture_output=True, text=True, check=True,
                       input=json.dumps({"pandoc-api-version": API, "meta": {}, "blocks": [{"t": "Para", "c": [x]}]}))
    return r.stdout.strip()


API = [1, 23]


class Doc:
    def __init__(self, nrefs): self.nrefs, self.figs, self.tabs = nrefs, set(), set()

    def text(self, s, links=True):
        """Escape a run of text, turning URLs and numbered citations into links."""
        if not links: return esc(s)
        out, pos = [], 0
        pat = r"https?://[^\s)\]]+[^\s)\].,;]|(?<=[(\[])\d{1,3}(?:\s?[,–-]\s?\d{1,3})*(?=[)\]])|\b(?:[Ff]ig(?:ure|s)?\.?|Tables?) \d+"
        for m in re.finditer(pat, s):
            out.append(esc(s[pos:m.start()])); t = m[0]; pos = m.end()
            if t.startswith("http"): out.append(f'#link("{t}")[{esc(t)}];')
            elif t[0].isdigit():
                if self.nrefs and all(1 <= int(n) <= self.nrefs for n in re.findall(r"\d+", t)):
                    out.append(re.sub(r"\d+", lambda k: f"#link(<ref-{int(k[0])}>)[{k[0]}];", t))
                else: out.append(esc(t))
            else:
                kind = "tab" if t.startswith("T") else "fig"; n = int(re.search(r"\d+$", t)[0])
                known = self.tabs if kind == "tab" else self.figs
                out.append(f"#link(<{kind}-{n}>)[{esc(t).replace(' ', '~')}];" if n in known else esc(t))
        out.append(esc(s[pos:]))
        return "".join(out)

    def inl(self, xs, links=True):
        out, buf = [], []
        def flush():
            if buf: out.append(self.text("".join(buf), links)); buf.clear()
        for x in xs:
            t, c = x["t"], x.get("c")
            if t == "Str": buf.append(c)
            elif t in ("Space", "SoftBreak"): buf.append(" ")
            else:
                flush()
                if t == "LineBreak": out.append(" ")
                elif t == "Emph": out.append(f"#emph[{self.inl(c, links)}];")
                elif t == "Strong": out.append(f"#strong[{self.inl(c, links)}];")
                elif t == "Superscript":
                    out.append("°" if plain(c) == "°" else f"#super[{self.inl(c, False)}];")
                elif t == "Subscript": out.append(f"#sub[{self.inl(c, False)}];")
                elif t == "Link": out.append(f"#link({json.dumps(c[2][0], ensure_ascii=False)})[{self.inl(c[1], False)}];")
                elif t in ("Span", "SmallCaps", "Underline"): out.append(self.inl(c[1] if t == "Span" else c, links))
                elif t == "Quoted": out.append(esc(plain(x)))
                elif t == "Math": out.append(math(x))
                elif t == "Note": out.append("#footnote[" + " ".join(self.inl(b["c"]) for b in c if b["t"] in ("Para", "Plain")) + "];")
                elif t != "Image": check(f"something in the text could not be read ({t})", True); out.append(esc(plain(x)))
        flush()
        # typesetting only: a multiplication sign in powers of ten
        return re.sub(r"(?<=\d) ?x ?10(?=#super)", " × 10", "".join(out))


def images(x):
    if isinstance(x, list): return [i for y in x for i in images(y)]
    if isinstance(x, dict):
        if x.get("t") == "Image": return [x["c"][2][0]]
        return images(x.get("c"))
    return []


# A caption has a full stop or colon after its number; "Table 1 shows that" is ordinary text.
CAP = re.compile(r"^\s*(Supplementary )?(Fig(?:ure)?\.?|Table)\s*(\d+)\s*[.:]\s*", re.I)


def tokens(t):
    t = unicodedata.normalize("NFKC", t); t = re.sub(r"(?<=\d)\s*[x×]\s*(?=10)", " ", t)
    return re.findall(r"[^\W_]+", re.sub(r"[-‐‑‒–—−\u00ad]\s*", "", t))


def spaced(x):
    """All the words of a document, with equations left out and blocks kept apart."""
    if isinstance(x, list): return "".join(spaced(i) for i in x)
    if not isinstance(x, dict): return ""
    t, c = x.get("t"), x.get("c")
    if t in ("Math", "RawInline", "RawBlock", "Image"): return "" if t != "Image" else ""
    if t in ("Str", "Space", "SoftBreak", "LineBreak", "Code"): return plain(x)
    if t == "Note": return " " + spaced(c) + " "
    if t in ("Para", "Plain", "Header", "CodeBlock"): return "\n" + (c[1] if t == "CodeBlock" else spaced(c)) + "\n"
    return spaced(c) if c is not None else ""


def lost_words(blocks, main, opt):
    """Words of the Word file that are not in the PDF. Set again without hyphens, so that line ends do not matter."""
    tpl = main.parent / "template.typ"; keep = tpl.read_text(); pdf = main.parent / "check.pdf"
    tpl.write_text(keep.replace('region: "GB",', 'region: "GB", hyphenate: false,', 1).replace("calc.rem(n, 5) == 0", "false"))
    try: typst.compile(str(main), output=str(pdf), **opt)
    finally: tpl.write_text(keep)
    text = "\n".join(p.get_text() for p in pymupdf.open(pdf))
    have = collections.Counter(tokens(text)); solid = "".join(tokens(text))      # a web address can be broken anywhere
    notes = json.dumps(blocks).count('"t": "Note"')
    for w in list(have):      # the number of a footnote touches its first word
        m = re.match(r"(\d{1,2})(\D.*)", w)
        if m and 1 <= int(m[1]) <= notes: have[m[2]] += 1
    return [w for w in (collections.Counter(tokens(spaced(blocks))) - have).elements() if not (len(w) > 11 and w in solid)]


def drop(inl, n):
    """The same text without its first n characters, whatever formatting they have."""
    out = []
    for x in inl:
        k = len(plain(x))
        if n >= k: n -= k; continue
        if n > 0:
            if x["t"] == "Str": x = {"t": "Str", "c": x["c"][n:]}
            elif x["t"] in ("Strong", "Emph", "Underline", "Superscript", "Subscript", "SmallCaps", "Strikeout"): x = {"t": x["t"], "c": drop(x["c"], n)}
            elif x["t"] in ("Span", "Link"): x = {"t": x["t"], "c": [x["c"][0], drop(x["c"][1], n), *x["c"][2:]]}
            n = 0
        out.append(x)
    return out


def split_caption(inl):
    """Drop the 'Table 1:' label from a caption."""
    return drop(inl, len(CAP.match(plain(inl))[0]))


def table(doc, node, caption, notes, num):
    _, _, specs, head, bodies, foot = node["c"]
    ncol = len(specs)
    heads = list(head[1]); rows = [r for b in bodies for r in b[2] + b[3]] + list(foot[1])
    if not heads: heads, rows = rows[:1], rows[1:]
    def lay(rs):
        """Cells with their true column, allowing for merged cells."""
        hold = [0] * ncol; out = []
        for r in rs:
            line = []; col = 0
            for c in r[1]:
                while col < ncol and hold[col]: col += 1
                _, _, rs_, cs, blocks = c
                line.append((col, rs_, cs, [b for b in blocks if b["t"] in ("Para", "Plain")]))
                for k in range(col, min(col + cs, ncol)): hold[k] = rs_
                col += cs
            hold = [max(0, h - 1) for h in hold]; out.append(line)
        return out
    H, B = lay(heads), lay(rows)
    size = 7.7
    natural, longest, numeric = [0] * ncol, [0] * ncol, [0] * ncol
    NUM = r"[-–+±.,×x\d\s⁻¹%]+(\s*x?\s*10.*)?"
    for part, L in (("h", H), ("b", B)):
        for r in L:
            for col, _, cs, bl in r:
                t = " ".join(plain(b["c"]) for b in bl).strip()
                if cs > 1 or not t: continue
                w = lambda s: FONT.text_length(s, fontsize=size) * (1.05 if part == "h" else 1)
                longest[col] = max(longest[col], *(w(x) for x in ([t] if re.fullmatch(NUM, t) else t.split())))
                natural[col] = max(natural[col], w(t) if part == "b" else 0)
                if part == "b" and re.fullmatch(NUM, t): numeric[col] += 1
    natural = [max(n, l) for n, l in zip(natural, longest)]
    pad = 5.6 * ncol + 2
    wide = sum(natural) + pad > COL
    if wide and len(B) <= 12 and ncol <= 6 and sum(longest) * 7.2 / size + pad <= COL:
        # a small table fits one column if its words may wrap
        k = 7.2 / size; size = 7.2; wide = False; longest = [l * k for l in longest]; natural = [n * k for n in natural]
        spare = COL - pad - sum(longest); want = sum(n - l for n, l in zip(natural, longest)) or 1
        natural = [l + (n - l) * min(1, spare / want) for n, l in zip(natural, longest)]
    if sum(longest) + pad > FULL: check(f"Table {num} is too wide for the page; it needs a person to look at it", True)
    if wide and sum(natural) + pad < FULL:
        cols = "(" + ", ".join(f"{max(n + 5.6, 10):.1f}fr" for n in natural) + ",)"
    elif wide: cols = "(" + ", ".join(f"{l + 5.6 + 0.25 * min(n - l, 200):.1f}fr" for n, l in zip(natural, longest)) + ",)"
    else: cols = "(" + ", ".join(f"{n + 5.6:.1f}fr" for n in natural) + ",)"
    if wide: WIDE.add(("Table", num))
    al = "(" + ", ".join(("center" if numeric[c] > len(B) / 2 else "left") + " + horizon" for c in range(ncol)) + ",)"
    def cell(col, rs, cs, bl, header=False, group=False, rs_left=None):
        body = " \\ ".join(doc.inl(b["c"], links=False) for b in bl)
        if header: body = re.sub(r"^#strong\[(.*)\];$", r"\1", body); body = f'#text(weight: "semibold", fill: teal)[{body}]'
        if group: return f'table.cell(colspan: {cs}, fill: mist, align: left)[#text(weight: "semibold")[{body}]]'
        a = [f"rowspan: {rs}"] if rs > 1 else []
        if cs > 1: a += [f"colspan: {cs}", "align: center"]
        return (f"table.cell({', '.join(a)})" if a else "") + f"[{body}]"
    header = []
    for i, r in enumerate(H):
        header += [cell(*c, header=True) for c in r]
        for col, _, cs, _ in r:
            if cs > 1 and i < len(H) - 1 and cs < ncol:
                header.append(f"table.hline(y: {i + 1}, start: {col}, end: {col + cs}, stroke: 0.4pt + line-c)")
    # long tables run on over several pages, with the heading repeated
    per = 40 if len(B) > 48 else len(B) or 1
    if len(B) > 48: per = -(-len(B) // -(-len(B) // 44))
    out = []
    for part, s in enumerate(range(0, len(B), per)):
        chunk = B[s:s + per]; cells = []; first = True
        # merged cells that started before this part carry on into it
        carry = {}
        if s:
            for i, r in enumerate(B[:s]):
                for col, rs, cs, bl in r:
                    if i + rs > s and rs > 1: carry[col] = (col, i + rs - s, cs, bl)
        for i, r in enumerate(chunk):
            line = list(r) + (list(carry.values()) if i == 0 else [])
            line.sort(key=lambda c: c[0]); grp = len(line) == 1 and line[0][2] == ncol
            if any(rs > 1 for _, rs, _, _ in line) and i:
                cells.append(f"table.hline(stroke: 0.4pt + line-c)")
            for col, rs, cs, bl in line: cells.append(cell(col, min(rs, len(chunk) - i), cs, bl, group=grp))
        last = s + per >= len(B)
        note = "[" + " \\ ".join(doc.inl(n) for n in notes) + "]" if notes and last else "none"
        cont = "true" if part else "false"
        lab = f"<tab-{num}>" if not part else ""
        out.append(f"#tab({str(wide).lower()}, {cols}, {al}, ({', '.join(header)},), ({', '.join(cells)},), {note}, "
                   f"cap([Table], {num}, [{doc.inl(caption)}], continued: {cont}), size: {size}pt, place-at: AT-Table-{num}-) {lab}")
    return "\n".join(out)


SECTIONS = {"abstract", "introduction", "background", "materials and methods", "methods", "material and methods", "methodology", "results",
            "results and discussion", "discussion", "conclusion", "conclusions", "references", "declarations", "acknowledgements",
            "acknowledgments", "funding", "author contributions", "conflict of interest", "conflicts of interest", "competing interests",
            "data availability", "data availability statement", "ethics approval", "supplementary material", "supplementary information"}
name = lambda b: re.sub(r"^[\d.\s]+|[\s:.]+$", "", plain(b["c"][2] if b["t"] == "Header" else b["c"])).lower()


def headings(blocks):
    """Many authors make headings bold instead of using Word's styles. Recognise those, if the styles are missing."""
    if {"abstract", "references"} <= {name(b) for b in blocks if b["t"] == "Header"}: return blocks
    out, made = [], 0
    for b in blocks:
        if b["t"] in ("Para", "Plain"):
            t = plain(b["c"]).strip(); solid = bool(t) and all(x["t"] in ("Strong", "Space", "SoftBreak") or not plain(x).strip(" :") for x in b["c"])
            if name(b) in SECTIONS or solid and len(t) < 160 and not CAP.match(t) and not images(b):
                inl = [y for x in b["c"] for y in (x["c"] if x["t"] == "Strong" else [x])]
                b = {"t": "Header", "c": [1 if name(b) in SECTIONS else 2, ["", [], []], inl]}; made += 1
        elif b["t"] == "Header": b = {"t": "Header", "c": [1 if name(b) in SECTIONS else 2, *b["c"][1:]]}
        out.append(b)
    if made: check(f"{made} headings were recognised by their bold text, not by Word's heading styles; check that each heading in the proof is right")
    return out


def build(docx, meta, out, logo="emblem"):
    """Write the PDF to out and return what page.py needs for the web page."""
    problems.clear(); stops.clear(); WIDE.clear()
    work = Path(tempfile.mkdtemp()); (work / "media").mkdir()
    run = subprocess.run(["pandoc", str(docx), "-f", "docx", "-t", "json", f"--extract-media={work}"], capture_output=True, text=True)
    if run.returncode: raise Unusable("The file could not be read as a Word document (.docx).")
    ast = json.loads(run.stdout)
    blocks = ast["blocks"]
    while any(b["t"] == "Div" for b in blocks):
        blocks = [x for b in blocks for x in (b["c"][1] if b["t"] == "Div" else [b])]
    blocks = headings(blocks)
    # Any heading level the author used is fine as long as it is consistent.
    heads = [b["c"][0] for b in blocks if b["t"] == "Header"]
    if not heads: raise Unusable("The Word file has no Heading styles, so its sections cannot be recognised. Please apply Word's Heading 1 and Heading 2 styles to the headings.")
    top = min(heads); secs = []
    for b in blocks:
        if b["t"] == "Header" and b["c"][0] == top: secs.append((plain(b["c"][2]).strip().rstrip(":"), b, []))
        elif secs: secs[-1][2].append(b)
        elif plain(b.get("c")).strip():
            t = " ".join(plain(b["c"]).split())
            if tokens(t.lower()) != tokens(meta["title"].lower()): check(f"text before the first heading was left out: {t[:60]}")
    names = [s[0].lower() for s in secs]
    for need in ("abstract", "references"):
        if need not in names: check(f"there is no heading called {need.capitalize()}", True)
    source = copy.deepcopy(blocks[next(i for i, b in enumerate(blocks) if b["t"] == "Header" and b["c"][0] == top):])
    # references, one per paragraph or list item
    refs = []; tail = []; auto = 0      # auto: references numbered by Word itself, so the numbers are not in their text
    for n, _, bl in secs:
        if n.lower() != "references": continue
        for b in bl:
            if b["t"] == "OrderedList":
                if b["c"][0][0] != len(refs) + 1: check("the numbers of the reference list start again or skip; compare them with the citations in the text")
                refs += [i[0]["c"] for i in b["c"][1]]; auto += len(b["c"][1])
            elif b["t"] in ("Para", "Plain"):
                (tail if tail or images(b) or CAP.match(plain(b["c"])) else refs).append(b["c"] if not (tail or images(b) or CAP.match(plain(b["c"]))) else b)
            else: tail.append(b)
    numbered = bool(refs) and all(re.match(r"\s*\d+[.)]", plain(r)) for r in refs)
    if numbered:
        for i, r in enumerate(refs, 1):
            m = re.match(r"\s*(\d+)[.)]\s*", plain(r))
            if int(m[1]) != i: check(f"reference {m[1]} is out of order")
            r[:] = drop(r, len(m[0]))
    elif refs and auto == len(refs): numbered = True
    doc = Doc(len(refs) if numbered else 0)
    # pull figures and tables out of the running text, wherever the author put them
    floats = {}; flow = []; pend_img = None; pend_cap = None; last = None
    def scan(bl, sink):
        nonlocal pend_img, pend_cap, last
        for b in bl:
            if b["t"] == "Figure": b = {"t": "Para", "c": b["c"][2][0]["c"]}
            im = images(b) if b["t"] in ("Para", "Plain") else []
            m = CAP.match(plain(b["c"])) if b["t"] in ("Para", "Plain") and not im else None
            if pend_cap and b["t"] != "Table":
                check(f"the caption of Table {pend_cap[0]} is not followed by a table made in Word", True); pend_cap = None
            if im:
                if pend_img: check("a picture has no caption that starts with Figure and its number", True)
                if plain(b["c"]).strip(): check(f"a picture shares its paragraph with text: {plain(b['c']).strip()[:60]}", True)
                pend_img = im; last = None
            elif m and m[2].lower().startswith("fig") and not pend_img:
                check(f"the caption of Figure {m[3]} has no picture just above it", True); last = None
            elif m and m[2].lower().startswith("fig") and pend_img:
                floats["fig", int(m[3])] = (pend_img, split_caption(b["c"])); pend_img = None; last = ("fig", int(m[3]))
            elif m and m[2].lower() == "table": pend_cap = (int(m[3]), split_caption(b["c"])); last = None
            elif b["t"] == "Table":
                if not pend_cap: check("a table has no caption above it that starts with Table and its number", True); pend_cap = (max([k[1] for k in floats if k[0] == "tab"] + [0]) + 1, [])
                last = ("tab", pend_cap[0]); floats[last] = (b, pend_cap[1], []); pend_cap = None
            elif last and last[0] == "fig" and b["t"] in ("Para", "Plain") and re.match(r"\s*(\([A-Za-z]\)|[A-Z][.:)])\s", plain(b["c"])):
                floats[last][1].extend([{"t": "Space"}] + b["c"])      # "(A) ..." below a figure belongs to its caption
            elif last and last[0] == "tab" and b["t"] in ("Para", "Plain") and (sink is None or plain(b["c"]).lstrip().startswith(("*", "Note"))):
                floats[last][2].append(b["c"])
            elif sink is None: check(f"text after the references was left out: {plain(b.get('c'))[:60]}")
            else: last = None; sink.append(b)
    for s in secs:
        if s[0].lower() in ("abstract", "references"): continue
        flow.append(s[1]); scan(s[2], flow)
    scan(tail, None)
    if pend_img: check("a picture has no caption that starts with Figure and its number", True)
    if pend_cap: check(f"the caption of Table {pend_cap[0]} is not followed by a table made in Word", True)
    doc.figs = {n for k, n in floats if k == "fig"}; doc.tabs = {n for k, n in floats if k == "tab"}
    def emit(key):
        kind, n = key
        if kind == "tab": return table(doc, *floats[key], n)
        out = []; ims, capt = floats[key]
        if len(ims) > 1: check(f"Figure {n} is made of {len(ims)} pictures; only the first is used", True)
        src = Path(ims[0])
        if src.suffix.lower() not in (".png", ".jpg", ".jpeg", ".gif"):
            check(f"Figure {n} is in the {src.suffix or 'unknown'} format; please supply it as PNG, JPEG or TIFF", True); return ""
        dst = f"media/fig-{n}{src.suffix}"; shutil.copy(src, work / dst)
        w, h = Image.open(src).size; wide = w / h > 1.8 or (w >= 1800 and w / h > 0.9)
        width = (FULL if wide else COL)
        if wide: WIDE.add(("Figure", n))
        frac = 1.0
        if h / w * width > 560: frac = 560 / (h / w * width)
        dpi = w / (width * frac / 72)
        if dpi < 300: check(f"Figure {n} is only {dpi:.0f} dpi at its printed size; a sharper picture (300 dpi or more) would print better")
        return f'#fig({n}, "{dst}", {str(wide).lower()}, {frac*100:.0f}%, cap([Figure], {n}, [{doc.inl(capt)}]), place-at: AT-Figure-{n}-) <fig-{n}>'
    # first pass: text; each figure or table follows the paragraph that first cites it
    done = set(); body = []
    def cited(p):
        for m in re.finditer(r"\b(Fig(?:ure|s)?\.?|Tables?)\s*(\d+)", p, re.I): yield ("tab" if m[1][0] in "Tt" else "fig", int(m[2]))
    for b in flow:
        t = b["t"]
        if t == "Header":
            lvl = min(b["c"][0] - top + 1, 3); h = doc.inl(b["c"][2], links=False).rstrip().rstrip(":")
            body.append("=" * lvl + " " + h); continue
        if t in ("Para", "Plain"): body.append(doc.inl(b["c"]))
        elif t in ("BulletList", "OrderedList"):
            items = b["c"] if t == "BulletList" else b["c"][1]; mark = "-" if t == "BulletList" else "+"
            body.append("\n".join(f"{mark} " + " ".join(doc.inl(x["c"]) for x in i if x["t"] in ("Para", "Plain")) for i in items))
        elif t == "BlockQuote": body.append("#quote(block: true)[" + " ".join(doc.inl(x["c"]) for x in b["c"] if x["t"] in ("Para", "Plain")) + "]")
        else: check(f"part of the text could not be read ({t})", True); continue
        for key in cited(plain(b["c"])):
            if key in floats and key not in done:
                # earlier-numbered ones first, so the order on the page never jumps
                for k in sorted(x for x in floats if x[0] == key[0] and x[1] <= key[1] and x not in done): body.append(emit(k)); done.add(k)
            elif key not in floats: check(f"the text cites {'Table' if key[0]=='tab' else 'Figure'} {key[1]}, which is not in the file", True)
    for k in sorted(set(floats) - done): check(f"{'Table' if k[0]=='tab' else 'Figure'} {k[1]} is never cited in the text"); body.append(emit(k))
    # abstract and keywords
    ab, kw = [], ""; kwl = []; abstract = []
    for n, _, bl in secs:
        if n.lower() == "abstract":
            for b in bl:
                p = plain(b["c"]); m = re.match(r"\s*key\s?words?\s*[:-]?\s*", p, re.I)
                if m: kwl = [k.strip(" .") for k in re.split(r"[,;]", p[m.end():])]; kw = " \\ ".join(esc(k) for k in kwl)
                else: ab.append(doc.inl(b["c"])); abstract.append(b)
    words = len(" ".join(plain(b["c"]) for n, _, bl in secs if n.lower() == "abstract" for b in bl).split())
    if words > 260: check(f"the abstract is {words} words; the limit is 250")
    if not kwl: check("no keywords found")
    meta = dict(meta); meta["keywordlist"] = kwl
    meta["plaintitle"] = meta["title"].replace("*", "")
    shutil.copytree(HERE / "logo", work / "logo"); shutil.copy(HERE / "template.typ", work)
    meta["logo"] = {"site": "logo/site-mark.svg", "emblem": "logo/emblem.png"}[logo]
    title = re.sub(r"\\\*(.+?)\\\*", r"#emph[\1];", esc(meta.pop("title"))); (work / "meta.json").write_text(json.dumps(meta, ensure_ascii=False))
    src = ['#import "template.typ": *', '#let meta = json("meta.json")', f"#meta.insert(\"title\", [{title}])",
           "#show: article.with(meta, abstract: [" + "\n\n".join(ab) + f"], keywords: [{kw}])", *body,
           "= References", "#refs((" + "".join(f"[{doc.inl(r, links=True)}]," for r in refs) + f"), numbered: {str(numbered).lower()})",
           "#endnote[#strong[Publisher's note.] The publishers remain neutral with regard to jurisdictional claims in published maps and institutional affiliations.]"]
    opt = dict(font_paths=[str(HERE / "fonts")], ignore_system_fonts=True)
    main = work / "main.typ"; at = {}
    for attempt in range(8):
        main.write_text(re.sub(r"AT-(\w+-\d+)-", lambda m: at.get(m[1], "auto"), "\n\n".join(src)))
        typst.compile(str(main), output=str(out), **opt)
        pos = [q["value"] for q in json.loads(typst.query(str(main), "<pos>", **opt))]
        jumps = []
        def place(q):
            """Reading order: page-wide at the top, left column, right column, page-wide at the foot."""
            col = (3 if q["y"] > 400 else 0) if (q["kind"].strip("[]"), q["n"]) in WIDE else 2 if q["x"] > 290 else 1
            return q["page"], col, q["y"]
        for kind in ("Figure", "Table"):
            seq = sorted((q for q in pos if q["kind"] == f"[{kind}]"), key=place)
            ns = [q["n"] for q in seq]
            jumps += [(kind, n) for i, n in enumerate(ns) if any(m < n for m in ns[i + 1:])]
        # one that has jumped ahead of its predecessor goes to the foot of the page instead
        todo = [j for j in jumps if f"{j[0]}-{j[1]}" not in at]
        if not todo: break
        at["%s-%d" % todo[0]] = "bottom"
    for k, n in jumps: check(f"{k} {n} appears before a lower-numbered one; it needs moving by hand", True)
    lost = lost_words(source, main, opt)
    if lost: check(f"{len(lost)} words of the Word file are missing from the proof: {', '.join(lost[:12])}", True)
    return dict(work=work, meta=meta, abstract=abstract, flow=flow, floats=floats, refs=refs, numbered=numbered, title=meta["plaintitle"])


if __name__ == "__main__":
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("docx", type=Path); a.add_argument("meta", type=Path); a.add_argument("out", type=Path)
    a.add_argument("--logo", choices=("site", "emblem"), default="emblem")
    o = a.parse_args()
    try: w = build(o.docx, json.loads(o.meta.read_text()), o.out, o.logo)
    except Unusable as e: sys.exit(f"STOP {e}")
    for p in problems: print("STOP" if p in stops else "CHECK", p)
    print("source in", w["work"])
