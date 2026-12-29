// Microsphere article template. typeset.py fills in the content; the look lives here.
#let deep = rgb("#06343a")
#let teal = rgb("#0b4a52")
#let mist = rgb("#eef5f4")
#let line-c = rgb("#b9d0cd")
#let coral = rgb("#c4362b")
#let soft = rgb("#4b6266")
#let serif = "Source Serif 4"
#let sans = "Source Sans 3"

#let article(meta, abstract: [], keywords: [], body) = {
  let proof = meta.at("proof", default: "")
  let ref-line = if proof != "" [Microsphere · proof of #proof] else [Microsphere #meta.volume\(#meta.issue\) (#meta.year) #meta.pages]
  set document(title: meta.plaintitle, author: meta.authors.map(a => a.name), keywords: meta.keywordlist)
  set text(font: serif, size: 9.4pt, lang: "en", region: "GB", fill: rgb("#12272a"))
  set par(justify: true, leading: 0.56em, spacing: 0.56em, first-line-indent: 1.1em)
  set page(
    paper: "a4",
    columns: 2,
    margin: (top: 23mm, bottom: 20mm, x: 17mm),
    header-ascent: 7mm,
    header: context {
      if here().page() == 1 { return }
      set text(font: sans, size: 8pt, fill: soft)
      grid(columns: (1fr, auto), align: (left, right),
        [#meta.running], ref-line)
      v(4pt, weak: true)
      line(length: 100%, stroke: 0.5pt + line-c)
    },
    footer-descent: 7mm,
    footer: context {
      set text(font: sans, size: 8pt, fill: soft)
      grid(columns: (1fr, auto, 1fr), align: (left, center, right),
        [#meta.at("status", default: "")],
        text(weight: "semibold", fill: teal, counter(page).display()),
        [E-ISSN 2583-5327])
    },
  )
  set columns(gutter: 7mm)
  counter(page).update(meta.firstpage)
  // a proof has line numbers, so that corrections can point to a line
  set par.line(numbering: n => if proof != "" and calc.rem(n, 5) == 0 { text(font: sans, size: 6.5pt, fill: soft)[#n] }, number-clearance: 5pt)
  set par.line(numbering-scope: "page")

  show link: set text(fill: rgb("#0f6a70"))
  show ref: set text(fill: rgb("#0f6a70"))

  show heading: set text(font: sans, fill: teal, hyphenate: false)
  show heading: set par(justify: false, first-line-indent: 0pt)
  show heading.where(level: 1): it => block(above: 1.5em, below: 0.7em, sticky: true, text(size: 11.5pt, weight: "bold", it.body))
  show heading.where(level: 2): it => block(above: 1.25em, below: 0.75em, sticky: true, text(size: 9.6pt, weight: "semibold", it.body))
  show heading.where(level: 3): it => block(above: 1.1em, below: 0.55em, sticky: true, text(size: 9.4pt, weight: "regular", style: "italic", it.body))

  set figure(gap: 6pt)
  set place(clearance: 14pt)
  show figure: set par(first-line-indent: 0pt)
  show figure.caption: it => block(width: 100%, {
    set align(left)
    set par(justify: false, leading: 0.5em)
    set text(font: sans, size: 8.1pt)
    it.body
  })
  show figure.where(kind: table): set figure.caption(position: top)

  // ---- first page ----
  place(top + center, scope: "parent", float: true, clearance: 9mm, block(width: 100%, {
    set align(left)
    set par(first-line-indent: 0pt, justify: false)
    v(-9mm)
    grid(columns: (auto, 1fr, auto), column-gutter: 4mm, align: (horizon, horizon, right + horizon),
      image(meta.logo, height: meta.at("logoheight", default: 17) * 1mm),
      {
        block(below: 3.2mm, text(size: 25pt, weight: "semibold", fill: deep, top-edge: "cap-height", bottom-edge: "baseline")[Microsphere])
        text(font: sans, size: 8pt, fill: soft)[Open access · Peer reviewed · #link("https://microspherejournal.org")[microspherejournal.org]]
      },
      {
        set text(font: sans, size: 8.3pt, fill: soft)
        set par(leading: 0.55em)
        if proof != "" [#text(weight: "bold", size: 10pt, fill: coral)[PROOF] \ #proof \ Not for distribution] else [Volume #meta.volume, Issue #meta.issue, #meta.year \ Pages #meta.pages \ #link("https://doi.org/" + meta.doi)]
      })
    v(2.5mm)
    line(length: 100%, stroke: 1.4pt + deep)
    v(5mm)
    block(below: 3.4mm, text(font: sans, size: 9.5pt, weight: "semibold", fill: coral, meta.kind))
    block(below: 4mm, text(size: 19pt, weight: "semibold", fill: deep, hyphenate: false, par(leading: 0.42em, meta.title)))
    block(below: 3mm, text(size: 11pt, meta.authors.map(a => box[#a.name#super(a.marks)#if "orcid" in a {
      h(2pt); link("https://orcid.org/" + a.orcid, box(baseline: 1.2pt, image("logo/orcid.svg", height: 8.5pt)))
    }]).join([, ])))
    {
      set text(font: sans, size: 8.3pt, fill: soft)
      for a in meta.affiliations [#if a.mark != "" { super(a.mark) }#a.text \ ]
      for n in meta.authornotes [#super(n.mark)#n.text \ ]
    }
    v(2mm)
    grid(columns: (43mm, 1fr), column-gutter: 0mm,
      block(width: 100%, inset: (right: 5mm, top: 3mm), stroke: (top: 0.6pt + line-c), {
        set text(font: sans, size: 8.1pt)
        set par(leading: 0.55em, spacing: 0.9em)
        let h(t) = text(weight: "bold", fill: teal, t)
        [#h[Article history] \ #meta.history.map(x => [#x.at(0) #box(x.at(1))]).join(linebreak())]
        parbreak()
        [#h[Keywords] \ #keywords]
        parbreak()
        [#h[Correspondence] \ #meta.correspondence]
      }),
      block(width: 100%, inset: (left: 5mm, right: 5mm, top: 3mm, bottom: 4mm), fill: mist, stroke: (top: 0.6pt + line-c), {
        text(font: sans, size: 10.5pt, weight: "bold", fill: teal)[Abstract]
        v(2.4mm, weak: true)
        set text(size: 9.2pt)
        set par(justify: true, leading: 0.54em, spacing: 0.8em)
        abstract
      }))
  }))
  // licence line at the foot of the first column
  place(bottom + left, float: true, clearance: 8pt, block(width: 100%, stroke: (top: 0.5pt + line-c), inset: (top: 4pt), {
    set text(font: sans, size: 7.6pt, fill: soft)
    set par(first-line-indent: 0pt, justify: false, leading: 0.5em)
    [© The Author(s) #meta.year. Published by INSCR and Phixgen Pvt Ltd under the #link("https://creativecommons.org/licenses/by/4.0/")[Creative Commons Attribution 4.0 International licence (CC BY 4.0)].]
  }))
  body
}

#let endnote(b) = block(above: 1.6em, width: 100%, stroke: (top: 0.5pt + line-c), inset: (top: 5pt), {
  set text(font: sans, size: 7.8pt, fill: soft)
  set par(first-line-indent: 0pt, justify: false)
  b
})

#let refs(items, numbered: true) = {
  set text(size: 8pt)
  set par(first-line-indent: 0pt, leading: 0.5em, justify: false)
  for (i, r) in items.enumerate(start: 1) {
    block(below: 0.62em, breakable: false, if numbered {
      grid(columns: (1.9em, 1fr), align: (right, left), column-gutter: 0.5em, text(fill: soft)[#i.], [#r#label("ref-" + str(i))])
    } else { par(hanging-indent: 1.2em, r) })
  }
}

#let cap(kind, n, b, continued: false) = [#context [#metadata((kind: repr(kind), n: n, page: here().page(), x: here().position().x.pt(), y: here().position().y.pt())) <pos>]#text(weight: "bold", fill: teal)[#kind #n#if continued [ (continued)].] #b]

#let fig(n, path, wide, width, caption, place-at: auto) = figure(
  image(path, width: width), kind: image, supplement: [Figure], placement: place-at,
  scope: if wide { "parent" } else { "column" }, caption: caption)

#let tab(wide, columns, aligns, header, rows, note, caption, size: 7.7pt, place-at: auto) = figure(
  kind: table, supplement: [Table], placement: place-at,
  scope: if wide { "parent" } else { "column" }, caption: caption,
  {
    set text(font: sans, size: size, hyphenate: false)
    set par(justify: false, leading: 0.42em)
    block(width: 100%, stroke: (top: 0.9pt + deep, bottom: 0.9pt + deep), table(
      columns: columns, align: aligns, stroke: none, inset: (x: 2.8pt, y: 2.7pt),
      table.header(..header, table.hline(stroke: 0.5pt + deep)),
      ..rows))
    if note != none { block(above: 5pt, width: 100%, align(left, text(size: 7.4pt, fill: soft, note))) }
  })
