/* Microsphere online submission: collects the files, merges the review PDF in the
   browser with pdf-lib, lets the author check it, then sends everything to the
   Google Apps Script web app in tools/submission-backend.gs. */
(function () {
  'use strict';

  // Paste the web app URL from tools/submission-backend.gs here (ends in /exec).
  // While it is empty, authors can build and check the combined PDF, and the
  // form points them to the Google Form to send it.
  var ENDPOINT = 'https://script.google.com/macros/s/AKfycbyYhjT14kiqZoXC-h2vY1EH3XBa8XbFD4uBLBj2l21QTGyLMl6ZB7Sdo0byD9DO637pcA/exec';
  var MAX_TOTAL = 30 * 1024 * 1024;   // bytes, all uploads together
  var MAX_ABSTRACT_WORDS = 250;
  var FALLBACK_FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSfeiC7wSyWRHwF--OvegQD_eZt93898d7-E0no-5iwc0tMK5w/viewform';

  var form = document.getElementById('sub');
  if (!form || !window.PDFLib) return;
  var $ = function (id) { return document.getElementById(id); };
  var files = {};          // slot name -> array of File
  var numbers = new WeakMap();   // File -> {type, num, auto} for figures, tables and supplementary files
  var merged = null;       // {bytes, url, pages, parts}
  var sending = false;

  var ACCEPT = {
    pdf: { exts: ['pdf'], attr: '.pdf,application/pdf', label: 'PDF' },
    'pdf img': { exts: ['pdf', 'png', 'jpg', 'jpeg'], attr: '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg', label: 'PDF, PNG or JPG' },
    any: { exts: null, attr: '', label: '' }
  };

  function ext(f) { var m = /\.([^.]+)$/.exec(f.name); return m ? m[1].toLowerCase() : ''; }
  function kind(f) {
    var e = ext(f);
    if (e === 'pdf' || f.type === 'application/pdf') return 'pdf';
    if (e === 'png' || f.type === 'image/png') return 'png';
    if (e === 'jpg' || e === 'jpeg' || f.type === 'image/jpeg') return 'jpg';
    return 'other';
  }
  function mb(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    return e;
  }
  function slots() { return Array.prototype.slice.call(form.querySelectorAll('.slot')); }

  /* ---------- authors ---------- */
  // The corresponding author is always in the list and is filled in from the fields above it.
  var authors = [{ corresponding: true }];

  function authorName(a) { return (a.corresponding ? form.elements.name.value : a.name).trim(); }
  function authorAffil(a) { return (a.corresponding ? form.elements.affiliation.value : a.affiliation).trim(); }
  function authorEmail(a) { return (a.corresponding ? form.elements.email.value : a.email).trim(); }
  function authorList() {
    return authors.map(function (a) {
      return { name: authorName(a), email: authorEmail(a), affiliation: authorAffil(a), corresponding: !!a.corresponding };
    });
  }
  function authorText() {
    return authors.map(function (a, i) {
      return (i + 1) + '. ' + authorName(a) + (a.corresponding ? ' (corresponding author)' : '') + ', ' + authorEmail(a) + ': ' + authorAffil(a);
    }).join('\n');
  }

  function renderAuthors() {
    var list = $('authors');
    list.textContent = '';
    authors.forEach(function (a, i) {
      var li = el('li'), who = 'author ' + (i + 1), acts = el('span', { 'class': 'acts' });
      li.append(el('b', null, 'Author ' + (i + 1)), acts);
      acts.append(btn('↑', 'Move ' + who + ' up', i === 0, function () { swap(authors, i, i - 1); }),
                  btn('↓', 'Move ' + who + ' down', i === authors.length - 1, function () { swap(authors, i, i + 1); }));
      if (a.corresponding) {
        li.append(el('p', { id: 'corr' }));
      } else {
        acts.append(btn('×', 'Remove ' + who, false, function () { authors.splice(i, 1); }));
        var row = el('div', { 'class': 'who' }), pair = el('div', { 'class': 'row2' });
        pair.append(field('Full name', 'name', {}), field('Email', 'email', { type: 'email', pattern: '[^\\s@]+@[^\\s@]+\\.[^\\s@]+' }));
        row.append(pair, field('Affiliation', 'affiliation', { list: 'affils' }));
        li.append(row);
      }
      list.append(li);

      function field(text, key, attrs) {
        var lab = el('label', null, text), inp = el('input', attrs);
        inp.required = true;
        inp.autocomplete = 'off';
        inp.dataset.missing = key + ' of ' + who;
        inp.value = a[key];
        inp.addEventListener('input', function () { a[key] = inp.value; });
        inp.addEventListener('change', suggestAffils);
        lab.append(inp);
        return lab;
      }
    });
    showCorresponding();
    suggestAffils();
    function btn(t, label, dis, fn) {
      var b = el('button', { type: 'button', 'aria-label': label, title: label }, t);
      b.disabled = dis;
      b.addEventListener('click', function () { fn(); renderAuthors(); });
      return b;
    }
  }
  function showCorresponding() {
    var a = authors.filter(function (x) { return x.corresponding; })[0], p = $('corr');
    p.textContent = '';
    p.append(el('span', null, [authorName(a), authorEmail(a), authorAffil(a)].filter(Boolean).join(', ') || 'Filled in from the details above'),
             el('small', null, 'Corresponding author'));
  }
  // Offer affiliations already typed, since co-authors often share one.
  function suggestAffils() {
    var seen = {}, dl = $('affils');
    dl.textContent = '';
    authors.forEach(function (a) {
      var v = authorAffil(a);
      if (v && !seen['_' + v]) { seen['_' + v] = true; dl.append(el('option', { value: v })); }
    });
  }
  ['name', 'email', 'affiliation'].forEach(function (k) {
    form.elements[k].addEventListener('input', showCorresponding);
    form.elements[k].addEventListener('change', function () { showCorresponding(); suggestAffils(); });
  });
  $('addauthor').addEventListener('click', function () {
    authors.push({ name: '', email: '', affiliation: '' });
    renderAuthors();
    $('authors').lastChild.querySelector('input').focus();
  });
  renderAuthors();

  /* ---------- file slots ---------- */
  slots().forEach(function (slot) {
    var name = slot.dataset.slot, acc = ACCEPT[slot.dataset.accept], multi = !!slot.dataset.multi;
    files[name] = [];
    var input = el('input', { type: 'file', hidden: '', 'aria-label': slot.querySelector('b').textContent });
    if (acc.attr) input.accept = acc.attr;
    input.multiple = multi;
    var pick = el('button', { type: 'button', 'class': 'pick' }, multi ? 'Add files' : 'Choose file');
    var list = el('ul'), err = el('div', { 'class': 'err', role: 'alert' });
    slot.append(input, pick, list, err);
    pick.addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () { add(slot, input.files); input.value = ''; });
    slot.addEventListener('dragover', function (e) { e.preventDefault(); slot.classList.add('drag'); });
    slot.addEventListener('dragleave', function () { slot.classList.remove('drag'); });
    slot.addEventListener('drop', function (e) { e.preventDefault(); slot.classList.remove('drag'); add(slot, e.dataTransfer.files); });
  });

  function add(slot, fl) {
    var name = slot.dataset.slot, acc = ACCEPT[slot.dataset.accept], bad = [];
    var incoming = Array.prototype.slice.call(fl || []);
    incoming = incoming.filter(function (f) {
      if (acc.exts && acc.exts.indexOf(ext(f)) < 0) { bad.push(f.name); return false; }
      return true;
    });
    if (!slot.dataset.multi) incoming = incoming.slice(0, 1);
    if (slot.dataset.item) {
      incoming.forEach(function (f, i) { numbers.set(f, guess(slot, f, files[name].concat(incoming.slice(0, i)))); });
      incoming.sort(function (a, b) {   // fig2 before fig10
        return numbers.get(a).rank - numbers.get(b).rank || a.name.localeCompare(b.name, undefined, { numeric: true });
      });
    }
    files[name] = slot.dataset.multi ? files[name].concat(incoming) : (incoming.length ? incoming : files[name]);
    slot.querySelector('.err').textContent = bad.length ? bad.join(', ') + ': please upload ' + acc.label + ' files only.' : '';
    if (incoming.length) slot.classList.remove('bad');
    render(slot);
    changed();
  }

  /* ---------- figure and table numbers ---------- */
  function isSupp(slot) { return slot.dataset.item === 'Supplementary'; }

  // Start from the number in the file name (fig3.png, Table_S2.pdf); otherwise number by position.
  function guess(slot, f, others) {
    var m = /(?:^|[^a-z])(fig|figure|tab|table)[\s._-]*(s?\d{1,3}[a-z]?)(?![a-z0-9])/i.exec(f.name.replace(/\.[^.]+$/, ''));
    var type = isSupp(slot) ? (/(?:^|[^a-z])tab(?:le)?s?(?![a-z])/i.test(f.name) ? 'Table' : 'Figure') : slot.dataset.item;
    var num = m && (/^t/i.test(m[1]) ? 'Table' : 'Figure') === type ? m[2].replace(/^s/, 'S') : '';
    var rank = num ? Number(/\d+/.exec(num)[0]) : 1e6;   // files without a number go last
    if (num && isSupp(slot) && !/^S/.test(num)) num = 'S' + num;
    var taken = others.some(function (o) {
      var n = numbers.get(o); return !n.auto && n.type === type && sameNum(n.num, num);
    });
    if (taken) num = '';
    return { type: type, num: num, auto: !num, rank: rank };
  }
  function sameNum(a, b) { return a.toLowerCase() === b.toLowerCase(); }

  // Fill in the numbers the author has not typed: one more than the file before, skipping any in use.
  function autoNumber(slot) {
    var arr = files[slot.dataset.slot].map(function (f) { return numbers.get(f); }), last = {}, used = {}, pre = isSupp(slot) ? 'S' : '';
    arr.forEach(function (n) {
      if (n.auto) {
        var k = last[n.type] || 0;
        do { k++; } while (used[n.type + k] || arr.some(function (o) { return !o.auto && o.type === n.type && sameNum(o.num, pre + k); }));
        n.num = pre + k;
        used[n.type + k] = true;
      }
      var d = /\d+/.exec(n.num);
      if (d) last[n.type] = Number(d[0]);
    });
  }
  function cleanNum(v) {
    return v.trim().replace(/^(?:supplementary\s+)?(?:figure|fig|table|tab)\b[.\s]*/i, '').replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, '');
  }
  function itemLabel(slot, f) {
    var n = numbers.get(f);
    return (isSupp(slot) ? 'Supplementary ' : '') + n.type + ' ' + n.num;
  }
  // Every figure and table needs its own number. Returns the first problem, marked on the form.
  function checkNumbers() {
    var problem = null;
    slots().forEach(function (slot) {
      if (!slot.dataset.item) return;
      var seen = {}, boxes = slot.querySelectorAll('.num input'), first = null;
      files[slot.dataset.slot].forEach(function (f, i) {
        var n = numbers.get(f), key = (n.type + ' ' + n.num).toLowerCase(), text = '';
        if (!n.num) text = 'Write a number for ' + f.name + '.';
        else if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(n.num)) text = 'Use only letters and digits in the number for ' + f.name + ', such as 1, 2a or S1.';
        else if (seen[key]) text = itemLabel(slot, f) + ' is used more than once. Give each file its own number, such as 2a and 2b.';
        seen[key] = true;
        boxes[i].classList.toggle('bad', !!text);
        if (text && !first) first = { node: boxes[i], text: text };
      });
      slot.querySelector('.err').textContent = first ? first.text : '';
      problem = problem || first;
    });
    return problem;
  }

  function numberBox(slot, f) {
    var n = numbers.get(f), box = el('span', { 'class': 'num' });
    if (isSupp(slot)) {
      var sel = el('select', { 'aria-label': 'Type of ' + f.name });
      ['Figure', 'Table'].forEach(function (t) { sel.append(el('option', null, t)); });
      sel.value = n.type;
      sel.addEventListener('change', function () { n.type = sel.value; refresh(); });
      box.append(sel);
    } else {
      box.append(el('span', null, n.type));
    }
    var inp = el('input', { type: 'text', maxlength: '20', autocomplete: 'off', 'aria-label': n.type + ' number for ' + f.name });
    inp.value = n.num;
    inp.addEventListener('input', function () { n.num = cleanNum(inp.value); n.auto = false; refresh(); });
    inp.addEventListener('blur', function () { inp.value = n.num; });
    box.append(inp);
    return box;

    function refresh() {
      autoNumber(slot);
      var boxes = slot.querySelectorAll('.num input');
      files[slot.dataset.slot].forEach(function (o, i) { if (boxes[i] !== inp || numbers.get(o).auto) boxes[i].value = numbers.get(o).num; });
      Array.prototype.forEach.call(boxes, function (b) { b.classList.remove('bad'); });
      slot.querySelector('.err').textContent = '';
      changed();
    }
  }

  function render(slot) {
    var name = slot.dataset.slot, list = slot.querySelector('ul'), arr = files[name];
    list.textContent = '';
    if (slot.dataset.item) autoNumber(slot);
    arr.forEach(function (f, i) {
      var li = el('li');
      if (slot.dataset.item) li.append(numberBox(slot, f));
      li.append(el('span', { 'class': 'fn', title: f.name }, f.name), el('span', { 'class': 'sz' }, mb(f.size)));
      if (slot.dataset.multi) {
        li.append(btn('↑', 'Move ' + f.name + ' up', i === 0, function () { swap(arr, i, i - 1); }),
                  btn('↓', 'Move ' + f.name + ' down', i === arr.length - 1, function () { swap(arr, i, i + 1); }));
      }
      li.append(btn('×', 'Remove ' + f.name, false, function () { arr.splice(i, 1); }));
      list.append(li);
    });
    slot.querySelector('.pick').textContent = slot.dataset.multi ? (arr.length ? 'Add more files' : 'Add files') : (arr.length ? 'Replace file' : 'Choose file');
    function btn(t, label, dis, fn) {
      var b = el('button', { type: 'button', 'aria-label': label, title: label }, t);
      b.disabled = dis;
      b.addEventListener('click', function () { fn(); slot.querySelector('.err').textContent = ''; render(slot); changed(); });
      return b;
    }
  }
  function swap(a, i, j) { var t = a[i]; a[i] = a[j]; a[j] = t; }

  function totalSize() {
    var n = 0;
    for (var k in files) files[k].forEach(function (f) { n += f.size; });
    return n;
  }

  // Any change to the files throws away the combined PDF, so the author always checks the latest one.
  function changed() {
    var t = totalSize(), tot = $('total');
    tot.textContent = t ? 'Total: ' + mb(t) + ' of ' + mb(MAX_TOTAL) : '';
    tot.classList.toggle('over', t > MAX_TOTAL);
    if (merged) {
      URL.revokeObjectURL(merged.url);
      merged = null;
      $('preview').hidden = true;
      $('anon').hidden = true;
      $('pvframe').removeAttribute('src');
      $('build').textContent = 'Build combined PDF';
    }
    var c = $('checked'); c.checked = false; c.disabled = true;
  }

  /* ---------- merging ---------- */
  var A4 = [595.28, 841.89], MARGIN = 36;

  // Print "Figure 2" above a page. The page grows by a strip at the top, so nothing in it is covered.
  function stamp(page, text, font) {
    var b = page.getCropBox(), turn = ((page.getRotation().angle % 360) + 360) % 360, H = 26, pad = 10;
    var x = b.x, y = b.y, w = b.width, h = b.height, strip, at;
    if (turn === 90) { strip = [x - H, y, H, h]; at = [x - pad, y + 14]; x -= H; w += H; }
    else if (turn === 180) { strip = [x, y - H, w, H]; at = [x + w - 14, y - pad]; y -= H; h += H; }
    else if (turn === 270) { strip = [x + w, y, H, h]; at = [x + w + pad, y + h - 14]; w += H; }
    else { strip = [x, y + h, w, H]; at = [x + 14, y + h + pad]; h += H; }
    page.setMediaBox(x, y, w, h);
    page.setCropBox(x, y, w, h);
    page.drawRectangle({ x: strip[0], y: strip[1], width: strip[2], height: strip[3], color: PDFLib.rgb(1, 1, 1) });
    page.drawText(text, { x: at[0], y: at[1], size: 11, font: font, rotate: PDFLib.degrees(turn) });
  }

  async function buildMerged() {
    var PDFDocument = PDFLib.PDFDocument;
    var out = await PDFDocument.create();
    out.setTitle(form.elements.title.value.trim() || 'Manuscript');
    out.setSubject('Microsphere submission: review PDF');
    out.setProducer('Microsphere online submission');
    out.setCreator('microspherejournal.org');
    out.setAuthor('');   // double-blind: no author metadata in the review PDF
    var parts = [], problems = [], font = await out.embedFont(PDFLib.StandardFonts.HelveticaBold);

    var order = slots().filter(function (s) { return s.dataset.merge === 'yes'; });
    for (var si = 0; si < order.length; si++) {
      var slot = order[si], label = slot.querySelector('b').textContent, arr = files[slot.dataset.slot];
      for (var i = 0; i < arr.length; i++) {
        var f = arr[i], start = out.getPageCount() + 1, k = kind(f), item = slot.dataset.item ? itemLabel(slot, f) : '';
        try {
          var buf = await f.arrayBuffer();
          if (k === 'pdf') {
            var src = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false });
            var pages = await out.copyPages(src, src.getPageIndices());
            pages.forEach(function (p) { out.addPage(p); });
          } else if (k === 'png' || k === 'jpg') {
            var img = k === 'png' ? await out.embedPng(buf) : await out.embedJpg(buf);
            var land = img.width > img.height;
            var W = land ? A4[1] : A4[0], H = land ? A4[0] : A4[1];
            var s = Math.min((W - 2 * MARGIN) / img.width, (H - 2 * MARGIN) / img.height, 1);
            var w = img.width * s, h = img.height * s;
            out.addPage([W, H]).drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
          } else {
            throw new Error('not a PDF or image');
          }
          var end = out.getPageCount();
          if (end < start) throw new Error('it has no pages');
          if (item) stamp(out.getPage(start - 1), item, font);
          parts.push({ label: item || label, name: f.name, from: start, to: end });
        } catch (e) {
          problems.push(f.name + ' (' + label + ')');
        }
      }
    }
    if (problems.length) {
      throw new Error('These files could not be read: ' + problems.join(', ') +
        '. They may be damaged or password-protected. Save them again as ordinary PDFs, or as PNG or JPG for figures, and try again.');
    }
    var bytes = await out.save();
    return { bytes: bytes, pages: out.getPageCount(), parts: parts };
  }

  $('build').addEventListener('click', async function () {
    var b = this;
    say('');
    if (!files.manuscript.length) {
      markSlot('manuscript');
      say('error', 'Add the manuscript first', 'The combined PDF starts with the manuscript.');
      return;
    }
    var wrong = checkNumbers();
    if (wrong) {
      say('error', 'Check the figure and table numbers', wrong.text);
      wrong.node.scrollIntoView({ block: 'center' }); wrong.node.focus({ preventScroll: true });
      return;
    }
    b.disabled = true; b.textContent = 'Building…';
    try {
      changed();
      var m = await buildMerged();
      m.url = URL.createObjectURL(new Blob([m.bytes], { type: 'application/pdf' }));
      b.textContent = 'Checking for author names…';
      try { m.text = await Anon.read(m.bytes); } catch (e) { m.text = null; }   // never blocks a submission
      merged = m;
      var fname = safeName(form.elements.title.value) + '-review.pdf';
      $('pvinfo').textContent = 'Combined PDF: ' + m.pages + ' page' + (m.pages === 1 ? '' : 's') + ', ' + mb(m.bytes.length);
      $('pvopen').href = m.url;
      $('pvdl').href = m.url; $('pvdl').download = fname;
      var ol = $('pvparts'); ol.textContent = '';
      m.parts.forEach(function (p) {
        ol.append(el('li', null, p.label + ': ' + p.name + ' (page' + (p.from === p.to ? ' ' + p.from : 's ' + p.from + '–' + p.to) + ')'));
      });
      $('pvframe').src = m.url;
      $('preview').hidden = false;
      $('checked').disabled = false;
      foundKey = '';
      checkNames();
      b.textContent = 'Build again';
      $('preview').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      say('error', 'The combined PDF could not be built', e.message);
      b.textContent = 'Build combined PDF';
    } finally {
      b.disabled = false;
    }
  });

  function safeName(t) {
    return (t || 'manuscript').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'manuscript';
  }

  /* ---------- author details in the review PDF ---------- */
  // Reviewers must not learn who the authors are. The author removes what is found, or explains it.
  var foundKey = '';
  function checkNames() {
    var box = $('anon'), pages = merged && merged.text, hits = pages ? Anon.find(pages, merged.parts, authorList()) : [];
    var scan = !!pages && Anon.unreadable(pages), key = JSON.stringify([hits, scan]);
    if (key === foundKey && !box.hidden) return hits;
    foundKey = key;
    box.textContent = '';
    box.hidden = !hits.length && !scan;
    if (scan) box.append(el('b', null, 'We could not check this PDF for author names'), el('p', null, 'It seems to contain pictures of pages instead of text. Please make sure that no author names, emails or affiliations appear in it.'));
    if (!hits.length) return hits;
    box.append(el('b', null, 'Author details found in the combined PDF'),
      el('p', null, 'Reviewers must not see who the authors are. Remove these details from your file, choose it again in step 3, and build the combined PDF again. Your other files stay in place.'));
    var ul = el('ul');
    hits.forEach(function (h) {
      var li = el('li');
      li.append(el('b', null, h.what), ' on page' + (h.pages.length > 1 ? 's ' : ' ') + h.pages.join(', '), el('small', null, '\u201c\u2026' + h.around + '\u2026\u201d'));
      ul.append(li);
    });
    var tick = el('label', { 'class': 'tick' }), cb = el('input', { type: 'checkbox', id: 'anonok' });
    var why = el('label'), inp = el('input', { id: 'anonwhy', maxlength: '300', placeholder: 'For example: this is a cited author with the same name' });
    tick.append(cb, ' This does not reveal the authors, so I want to keep it.');
    why.append('Reason', el('small', null, 'the editor sees this'), inp);
    why.hidden = true;
    cb.addEventListener('change', function () { why.hidden = !cb.checked; if (cb.checked) inp.focus(); });
    box.append(ul, tick, why);
    return hits;
  }
  function namesProblem() {
    if (!checkNames().length) return null;
    if (!$('anonok').checked) return { node: $('anonok'), text: 'Author details were found in the combined PDF. Remove them from your file and build it again, or tick the box in step 4 to explain why they can stay.' };
    if ($('anonwhy').value.trim().length < 5) return { node: $('anonwhy'), text: 'Write in step 4 why the author details can stay in the PDF.' };
    return null;
  }

  /* ---------- abstract word count ---------- */
  var abs = form.elements.abstract;
  function words() { var t = abs.value.trim(); return t ? t.split(/\s+/).length : 0; }
  abs.addEventListener('input', function () {
    var n = words();
    $('wc').textContent = n + ' word' + (n === 1 ? '' : 's') + (n > MAX_ABSTRACT_WORDS ? ': please shorten to ' + MAX_ABSTRACT_WORDS : '');
    $('wc').classList.toggle('over', n > MAX_ABSTRACT_WORDS);
  });

  /* ---------- messages ---------- */
  function say(type, title, body, html) {
    var m = $('msg');
    m.className = 'msg' + (type ? ' ' + type : '');
    m.textContent = '';
    if (!type) return;
    m.append(el('b', null, title));
    if (body) m.append(el('p', null, body));
    if (html) { var p = el('p'); p.innerHTML = html; m.append(p); }
  }
  function markSlot(name) {
    var s = form.querySelector('[data-slot="' + name + '"]');
    s.classList.add('bad');
    return s;
  }

  form.addEventListener('input', function (e) { if (e.target.classList) e.target.classList.remove('bad'); });

  /* ---------- submit ---------- */
  function validate() {
    var first = null, missing = [];
    Array.prototype.forEach.call(form.querySelectorAll('input[required],select[required],textarea[required]'), function (f) {
      if (f.id === 'checked') return;
      var ok = f.type === 'checkbox' ? f.checked : f.value.trim() !== '' && f.checkValidity();
      f.classList.toggle('bad', !ok);
      if (!ok) { first = first || f; if (f.type !== 'checkbox') missing.push(f.dataset.missing || f.closest('label').firstChild.textContent.trim()); }
    });
    if (form.querySelectorAll('.tick input[required]:not(#checked):not(:checked)').length) missing.push('all four declarations');
    slots().forEach(function (s) {
      if (s.dataset.req && !files[s.dataset.slot].length) {
        var node = markSlot(s.dataset.slot);
        first = first || node;
        missing.push(s.querySelector('b').textContent.toLowerCase());
      }
    });
    if (words() > MAX_ABSTRACT_WORDS) { missing.push('an abstract of ' + MAX_ABSTRACT_WORDS + ' words or fewer'); first = first || abs; }
    if (missing.length) return { node: first, text: 'Please complete: ' + missing.join(', ') + '.' };
    if (totalSize() > MAX_TOTAL) return { node: $('total'), text: 'Your files add up to ' + mb(totalSize()) + '. The limit is ' + mb(MAX_TOTAL) + '. Compress large figures or supplementary files and try again.' };
    if (!merged) return { node: $('build'), text: 'Build the combined PDF in step 4 and check it before submitting.' };
    var names = namesProblem();
    if (names) return names;
    if (!$('checked').checked) return { node: $('checked'), text: 'Confirm that you have checked the combined PDF.' };
    return null;
  }

  // What the editor should know about the check above. Empty when nothing was found.
  function anonymityNote() {
    if (!merged.text) return 'The automatic check for author names could not run.';
    if (Anon.unreadable(merged.text)) return 'The PDF has too little text to be checked for author names.';
    var hits = checkNames();
    return hits.length ? 'Possible author details in the review PDF: ' + hits.map(function (h) { return h.what + ' (page ' + h.pages.join(', ') + ')'; }).join('; ') +
      '. The author says: ' + $('anonwhy').value.trim() : '';
  }

  function b64(data) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { rej(r.error); };
      r.readAsDataURL(data instanceof Blob ? data : new Blob([data]));
    });
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (sending) return;
    var problem = validate();
    if (problem) {
      say('error', 'Not sent yet', problem.text);
      if (problem.node && problem.node.focus) { problem.node.scrollIntoView({ block: 'center' }); problem.node.focus({ preventScroll: true }); }
      return;
    }
    if (!ENDPOINT) {
      say('error', 'Online submission is not switched on yet',
        'Your combined PDF is ready. Download it from step 4, then send it with your cover letter through the journal’s submission form.',
        '<a href="' + FALLBACK_FORM + '">Open the submission form</a>');
      return;
    }
    if (form.elements.website.value) return;   // spam trap

    var sendBtn = $('send');
    sending = true; sendBtn.disabled = true; sendBtn.textContent = 'Sending…';
    say('', '');
    try {
      var fields = {};
      ['name', 'email', 'affiliation', 'orcid', 'title', 'type', 'abstract', 'keywords', 'reviewers']
        .forEach(function (k) { fields[k] = form.elements[k].value.trim(); });
      fields.authors = authorText();
      var out = [{ slot: 'review', name: safeName(fields.title) + '-review.pdf', type: 'application/pdf', data: await b64(merged.bytes) }];
      var keep = slots().filter(function (s) { return s.dataset.merge === 'no'; });
      for (var i = 0; i < keep.length; i++) {
        var arr = files[keep[i].dataset.slot];
        for (var j = 0; j < arr.length; j++) {
          out.push({ slot: keep[i].dataset.slot, name: arr[j].name, type: arr[j].type || 'application/octet-stream', data: await b64(arr[j]) });
        }
      }
      var payload = {
        fields: fields,
        authors: authorList(),
        parts: merged.parts.map(function (p) { return { label: p.label, name: p.name, from: p.from, to: p.to }; }),
        pages: merged.pages,
        anonymity: anonymityNote(),
        files: out
      };
      var res = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) });
      var data = await res.json();
      if (!data.ok) throw new Error(data.error || 'The server did not accept the submission.');
      say('ok', 'Manuscript received: ' + data.id,
        'Thank you. A confirmation has been emailed to ' + fields.email +
        (data.notified ? ' and to ' + data.notified + ' co-author' + (data.notified === 1 ? '' : 's') : '') + '. Please quote ' + data.id + ' in any correspondence with the editorial office.' + (data.status ? ' The email also has a link that shows the status of your manuscript.' : ''));
      Array.prototype.forEach.call(form.querySelectorAll('input,select,textarea,button'), function (f) { f.disabled = true; });
      sendBtn.textContent = 'Submitted';
    } catch (err) {
      say('error', 'Your manuscript was not sent',
        (err && err.message ? err.message + ' ' : '') + 'Check your connection and try again. Nothing on this page has been lost.',
        'If it keeps failing, <a href="' + FALLBACK_FORM + '">use the Google Form</a> instead.');
      sendBtn.disabled = false; sendBtn.textContent = 'Submit manuscript';
    } finally {
      sending = false;
    }
  });
})();
