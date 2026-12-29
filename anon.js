/* Looks for the authors' names, emails and institutions in a manuscript PDF, because Microsphere's
   reviewers must not learn who the authors are. Used by submit.js and desk.js. Everything happens in
   the browser. A match may be innocent, so the pages let the author explain it and go on. */
(function () {
  'use strict';
  var lib = null;
  function load() {
    lib = lib || import(new URL('vendor/pdfjs.min.js', document.baseURI).href).then(function (m) {
      m.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs.worker.min.js', document.baseURI).href;
      return m;
    });
    lib.catch(function () { lib = null; });
    return lib;
  }

  // The text of each page, with line breaks.
  async function read(bytes) {
    var pdfjs = await load(), pages = [];
    var doc = await pdfjs.getDocument({ data: new Uint8Array(bytes).slice(), isEvalSupported: false }).promise;
    try {
      for (var i = 1; i <= doc.numPages; i++) {
        var page = await doc.getPage(i), items = (await page.getTextContent()).items, text = '', y = null;
        items.forEach(function (t) {
          if (t.str === undefined) return;
          // Some PDFs do not mark line ends, so a clear jump down the page counts as one too.
          var ty = t.transform[5], size = Math.abs(t.height) || 10;
          if (t.str.trim() && y !== null && Math.abs(ty - y) > size * 0.9 && !/\n$/.test(text)) text += '\n';
          text += t.str + (t.hasEOL ? '\n' : '');
          if (t.str.trim()) y = ty;
        });
        pages.push(text);
        page.cleanup();
      }
    } finally { doc.destroy(); }
    return pages;
  }

  // Same length in and out where possible, so that accents and typographic dashes do not hide a match.
  function plain(s) {
    return String(s).normalize('NFKD').replace(/\p{M}/gu, '').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/\u00a0/g, ' ').toLowerCase();
  }
  function safe(s) { return s.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&'); }

  var REFS = /^[\s\d.]*(references?|bibliography|literature cited|works cited|reference list|cited literature)[\s:.]*$/i;
  var AFTER = /^[\s\d.]*(acknowledge?ments?|authors?['\u2019]? contributions?|contributions?|credit authorship|funding|declarations?|competing interests?|conflicts? of interests?|data availability|ethic\w*|appendix|appendices|supplementa\w+|figures?|figure (legends?|captions?)|tables?|table (legends?|captions?)|legends?|author (details|information|biograph\w+)|about the authors?|corresponding author|affiliations?)\b.{0,40}$/i;

  // Drop the reference list, where an author's own papers are expected. Later sections are kept.
  function withoutReferences(pages) {
    var inside = false, seen = 0, total = pages.join('').length;
    return pages.map(function (p) {
      return p.split('\n').map(function (line) {
        seen += line.length;
        if (!inside && REFS.test(line) && seen > total * 0.2) inside = true;
        else if (inside && AFTER.test(line)) inside = false;
        return inside ? '' : line;
      }).join('\n');
    });
  }

  function nameParts(name) {
    return plain(name).replace(/\([^)]*\)/g, ' ').replace(/\b(dr|prof|professor|mr|mrs|ms|miss|phd|md)\b\.?/g, ' ')
      .replace(/[^\p{L}'\-\s.]/gu, ' ').replace(/\./g, '. ').trim().split(/\s+/).map(function (w) { return w.replace(/\.$/, ''); }).filter(Boolean);
  }
  var GAP = '[\\s.,]*', B = '(?<![\\p{L}\\p{M}])', E = '(?![\\p{L}\\p{M}])';
  var INITIALS = '(?:\\p{L}[\\s.]+){0,3}';

  function namePatterns(name) {
    var w = nameParts(name), out = [];
    if (w.length < 2) return out;               // a single name is too common to search for
    // Ragesh P. R.: one full name with initials on either side
    var full = w.filter(function (x) { return x.length > 1; }), short = w.filter(function (x) { return x.length === 1; });
    if (full.length === 1 && short.length && w[0].length > 1) {
      var ini = short.map(safe).join('[\\s.]*');
      return [B + safe(full[0]) + '[\\s.,]+' + ini + E, B + ini + '[\\s.]+' + safe(full[0]) + E + '(?!\\s*,?\\s*et al)'];
    }
    var first = w[0], last = w[w.length - 1], mid = w.slice(1, -1).map(safe);
    if (last.length < 2) return out;
    var middle = '(?:' + GAP + '(?:' + mid.concat('\\p{L}').join('|') + ')(?=[\\s.,])){0,3}';
    if (first.length > 1) {
      out.push(B + safe(first) + middle + '[\\s.]+' + safe(last) + E);      // Asha Rao, Asha K. Rao
      out.push(B + safe(last) + '[\\s,]+' + safe(first) + E);               // Rao, Asha
    }
    // A. Rao and A. K. Rao, but not the citation "A. Rao et al." or "A. Rao (2020)"
    out.push(B + safe(first[0]) + '\\.\\s*' + INITIALS + safe(last) + E + '(?!\\s*(?:,?\\s*et al|\\(?,?\\s*(?:19|20)\\d\\d))');
    return out;
  }

  var PLACE = /univers|colleg|institut|instituto|hospital|academ|polytech|laborator|centre|center|council|foundation|school|faculty|company|\bltd|\binc\b|gmbh/i;
  var UNIT = /^(the )?(post-?graduate |graduate )?(department|dept|division|section|unit|faculty|school|programme|program|group)\b/i;
  function places(affiliation) {
    var all = String(affiliation).split(/[,;\n]/).map(function (s) { return s.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
    return all.filter(function (s) { return PLACE.test(plain(s)) && !UNIT.test(plain(s)) && s.split(' ').length > 1 && s.length > 7; });
  }

  function patterns(authors) {
    var out = [], seen = {};
    function add(what, kind, src) {
      if (seen[src]) return;
      seen[src] = true;
      out.push({ what: what, kind: kind, re: new RegExp(src, 'gu') });
    }
    authors.forEach(function (a) {
      var email = plain(a.email || '').trim();
      if (/^[^\s@]+@[^\s@]+$/.test(email)) add(a.email.trim(), 'email', '(?<![\\w.])' + safe(email).replace('@', '\\s*@\\s*') + '(?!\\w)');
      namePatterns(a.name || '').forEach(function (p) { add(a.name.trim(), 'name', p); });
      places(a.affiliation || '').forEach(function (p) { add(p, 'affiliation', B + safe(plain(p)).replace(/ /g, '[\\s,]+') + E); });
    });
    return out;
  }

  // parts: [{ from, to }] of the merged PDF, so that a reference list ends with its own file.
  // Gives one entry per name, email or institution, with its pages and the words around the first match.
  function find(pages, parts, authors) {
    var text = [], out = [];
    (parts && parts.length ? parts : [{ from: 1, to: pages.length }]).forEach(function (p) {
      withoutReferences(pages.slice(p.from - 1, p.to)).forEach(function (t, i) { text[p.from - 1 + i] = plain(t); });
    });
    patterns(authors).forEach(function (p) {
      text.forEach(function (t, i) {
        if (!t) return;
        p.re.lastIndex = 0;
        var m = p.re.exec(t);
        if (!m) return;
        var hit = out.filter(function (h) { return h.what === p.what; })[0];
        if (!hit) out.push(hit = { what: p.what, kind: p.kind, pages: [], around: t.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).replace(/\s+/g, ' ').trim() });
        if (hit.pages.indexOf(i + 1) < 0) hit.pages.push(i + 1);
      });
    });
    out.forEach(function (h) { h.pages.sort(function (a, b) { return a - b; }); });
    return out;
  }

  // Too little text to check, as in a scanned manuscript.
  function unreadable(pages) { return pages.join('').replace(/\s/g, '').length < 100 * Math.min(pages.length, 3); }

  window.Anon = { read: read, find: find, unreadable: unreadable };
})();
