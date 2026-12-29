/* Microsphere online submission system.
   Collects the files, merges the review PDF in the browser with pdf-lib, shows it as
   page thumbnails (pdf.js) for the author to check, then sends everything to the
   Google Apps Script web app in tools/submission-backend.gs. */
(function () {
  'use strict';

  // The web app URL from tools/submission-backend.gs (ends in /exec). While it is empty,
  // authors can build and check the review PDF, and the form points them to the Google Form.
  var ENDPOINT = 'https://script.google.com/macros/s/AKfycbyYhjT14kiqZoXC-h2vY1EH3XBa8XbFD4uBLBj2l21QTGyLMl6ZB7Sdo0byD9DO637pcA/exec';
  var MAX_TOTAL = 30 * 1024 * 1024;   // bytes, all uploads together
  var MAX_ABSTRACT_WORDS = 250;
  var FALLBACK_FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSfeiC7wSyWRHwF--OvegQD_eZt93898d7-E0no-5iwc0tMK5w/viewform';

  var form = document.getElementById('sub');
  if (!form || !window.PDFLib) return;
  var $ = function (id) { return document.getElementById(id); };
  var files = {};          // slot name -> array of File
  var pageCounts = new WeakMap();
  var numbers = new WeakMap();   // File -> {type, num, auto, rank} for figures, tables and supplementary files
  var merged = null;       // {bytes, url, pages, sizes, parts, name}
  var sending = false;

  var ICONS = {
    doc: 'M6 2h8l6 6v14H6V2Zm7 1.5V9h5.5L13 3.5ZM8 12h8v1.5H8V12Zm0 3h8v1.5H8V15Zm0 3h5v1.5H8V18Z',
    letter: 'M3 5h18v14H3V5Zm2 2v.5l7 4.5 7-4.5V7H5Zm0 2.9V17h14V9.9l-7 4.5-7-4.5Z',
    image: 'M3 4h18v16H3V4Zm2 2v9.6l4-4 3 3 4-5 3 3.8V6H5Zm3 2.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z',
    table: 'M3 4h18v16H3V4Zm2 2v3h6V6H5Zm8 0v3h6V6h-6Zm-8 5v3h6v-3H5Zm8 0v3h6v-3h-6Zm-8 5v2h6v-2H5Zm8 0v2h6v-2h-6Z',
    stack: 'M12 2 2 7l10 5 10-5-10-5Zm-8 9.2 8 4 8-4 2 1L12 17 2 12.2l2-1Zm0 5 8 4 8-4 2 1L12 22 2 17.2l2-1Z',
    code: 'M8.6 16.6 4 12l4.6-4.6L10 8.8 6.8 12l3.2 3.2-1.4 1.4Zm6.8 0L14 15.2l3.2-3.2L14 8.8l1.4-1.4L20 12l-4.6 4.6Z',
    upload: 'M11 16V7.8L8.4 10.4 7 9l5-5 5 5-1.4 1.4L13 7.8V16h-2Zm-6 4v-5h2v3h10v-3h2v5H5Z'
  };
  var SLOT_ICON = { titlepage: 'doc', cover: 'letter', manuscript: 'doc', figures: 'image', tables: 'table', supp: 'stack', source: 'code' };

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
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    return e;
  }
  function svg(name) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', ICONS[name]); s.append(p);
    return s;
  }
  function slots() { return Array.prototype.slice.call(form.querySelectorAll('.slot')); }

  // Keep the sticky step tracker just under the site header.
  function setHdr() {
    var h = document.querySelector('body > header');
    if (h) document.documentElement.style.setProperty('--hdr', h.offsetHeight + 'px');
  }
  setHdr(); addEventListener('resize', setHdr);

  /* ---------- busy overlay ---------- */
  var ov = null;
  function busy(title, detail) {
    if (!title) { if (ov) { ov.remove(); ov = null; } return; }
    if (!ov) {
      ov = el('div', { 'class': 'busy-ov', role: 'alert', 'aria-live': 'assertive' });
      var box = el('div');
      box.append(el('div', { 'class': 'orb' }), el('b'), el('span'));
      ov.append(box);
      document.body.append(ov);
    }
    ov.querySelector('b').textContent = title;
    ov.querySelector('span').textContent = detail || '';
  }

  /* ---------- file slots ---------- */
  slots().forEach(function (slot) {
    var name = slot.dataset.slot, acc = ACCEPT[slot.dataset.accept], multi = !!slot.dataset.multi;
    files[name] = [];
    var ic = el('div', { 'class': 'ic' }); ic.append(svg(SLOT_ICON[name] || 'doc'));
    slot.prepend(ic);
    var b = slot.querySelector('b');
    b.append(el('span', { 'class': 'tag' + (slot.dataset.req ? ' req' : '') }, slot.dataset.req ? 'Required' : 'Optional'));
    var input = el('input', { type: 'file', hidden: '' });
    if (acc.attr) input.accept = acc.attr;
    input.multiple = multi;
    var drop = el('button', { type: 'button', 'class': 'drop' });
    drop.setAttribute('aria-label', (multi ? 'Add ' : 'Choose ') + b.firstChild.textContent.trim().toLowerCase() + ' file' + (multi ? 's' : ''));
    var list = el('ul'), err = el('div', { 'class': 'err', role: 'alert' });
    slot.append(drop, list, err, input);
    dropText(slot);
    drop.addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () { add(slot, input.files); input.value = ''; });
    slot.addEventListener('dragover', function (e) { e.preventDefault(); slot.classList.add('drag'); });
    slot.addEventListener('dragleave', function (e) { if (!slot.contains(e.relatedTarget)) slot.classList.remove('drag'); });
    slot.addEventListener('drop', function (e) { e.preventDefault(); slot.classList.remove('drag'); add(slot, e.dataTransfer.files); });
  });
  // Dropping a file anywhere else would open it in the tab and lose the form.
  ['dragover', 'drop'].forEach(function (t) { addEventListener(t, function (e) { if (!e.target.closest || !e.target.closest('.slot')) e.preventDefault(); }); });

  function dropText(slot) {
    var drop = slot.querySelector('.drop'), acc = ACCEPT[slot.dataset.accept], multi = !!slot.dataset.multi;
    var has = files[slot.dataset.slot].length > 0;
    drop.textContent = '';
    drop.append(svg('upload'));
    var t = el('span');
    if (has) {
      t.append('Drag more here or ', el('u', null, 'browse'));
    } else {
      t.append(el('b', null, 'Drag ' + (multi ? 'files' : 'a file') + ' here'), ' or ', el('u', null, 'browse'));
      if (acc.label) t.append(el('br'), acc.label + (multi ? ', one or more' : ''));
    }
    drop.append(t);
  }

  function add(slot, fl) {
    var name = slot.dataset.slot, acc = ACCEPT[slot.dataset.accept], bad = [];
    var incoming = Array.prototype.slice.call(fl || []).filter(function (f) {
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
    if (incoming.length) files[name] = slot.dataset.multi ? files[name].concat(incoming) : incoming;
    slot.querySelector('.err').textContent = bad.length ? bad.join(', ') + ': please upload ' + acc.label + ' files only.' : '';
    if (incoming.length) slot.classList.remove('bad');
    render(slot);
    changed();
    incoming.forEach(function (f) { if (kind(f) === 'pdf') countPages(f, slot); });
  }

  async function countPages(f, slot) {
    try {
      var d = await PDFLib.PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true, updateMetadata: false });
      pageCounts.set(f, d.getPageCount());
    } catch (e) {
      pageCounts.set(f, -1);
    }
    // Update the text only: a full render would interrupt an author typing a number.
    var i = files[slot.dataset.slot].indexOf(f);
    if (i >= 0) slot.querySelectorAll('li .sz')[i].textContent = metaText(f);
  }
  function metaText(f) {
    var k = kind(f), pc = pageCounts.get(f), meta = mb(f.size);
    if (k === 'pdf') meta += pc == null ? ' · counting pages…' : pc < 0 ? ' · could not be read' : ' · ' + plural(pc, 'page');
    else if (k === 'png' || k === 'jpg') meta += ' · 1 page';
    return meta;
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
    slot.classList.toggle('has', arr.length > 0);
    if (slot.dataset.item) autoNumber(slot);
    arr.forEach(function (f, i) {
      var k = kind(f), e = ext(f);
      var ft = k === 'pdf' ? 'pdf' : (k === 'png' || k === 'jpg') ? 'img' : (e === 'zip' ? 'zip' : 'doc');
      var li = el('li');
      li.append(el('span', { 'class': 'ft ' + ft, 'aria-hidden': 'true' }, (e || 'file').slice(0, 4).toUpperCase()));
      if (slot.dataset.item) li.append(numberBox(slot, f));
      var fi = el('span', { 'class': 'fi' });
      fi.append(el('span', { 'class': 'fn', title: f.name }, f.name), el('span', { 'class': 'sz' }, metaText(f)));
      li.append(fi);
      if (slot.dataset.multi) {
        li.append(btn('↑', 'Move ' + f.name + ' up', i === 0, function () { swap(arr, i, i - 1); }),
                  btn('↓', 'Move ' + f.name + ' down', i === arr.length - 1, function () { swap(arr, i, i + 1); }));
      } else {
        li.append(btn('⟳', 'Replace ' + f.name, false, function () { slot.querySelector('input[type=file]').click(); }, true));
      }
      var rm = btn('×', 'Remove ' + f.name, false, function () { arr.splice(i, 1); });
      rm.classList.add('rm');
      li.append(rm);
      list.append(li);
    });
    dropText(slot);
    function btn(t, label, dis, fn, noRender) {
      var b = el('button', { type: 'button', 'aria-label': label, title: label }, t);
      b.disabled = dis;
      b.addEventListener('click', function () { fn(); if (!noRender) { slot.querySelector('.err').textContent = ''; render(slot); changed(); } });
      return b;
    }
  }
  function swap(a, i, j) { var t = a[i]; a[i] = a[j]; a[j] = t; }

  function totalSize() {
    var n = 0;
    for (var k in files) files[k].forEach(function (f) { n += f.size; });
    return n;
  }

  // Any change to the files throws away the review PDF, so the author always checks the latest one.
  function changed() {
    var t = totalSize();
    $('totaltxt').textContent = t ? mb(t) + ' of ' + mb(MAX_TOTAL) + ' used' + (t > MAX_TOTAL ? ': too large, please compress some files' : '') : 'No files yet';
    $('totalbar').style.width = Math.min(100, t / MAX_TOTAL * 100) + '%';
    $('total').classList.toggle('over', t > MAX_TOTAL);
    if (merged) {
      URL.revokeObjectURL(merged.url);
      if (merged.doc) merged.doc.destroy();
      merged = null;
      $('preview').hidden = true;
      $('thumbs').textContent = '';
      setBuildLabel('Build review PDF');
      $('buildnote').textContent = 'Your files changed. Build the review PDF again to check the latest version.';
    }
    var c = $('checked'); c.checked = false; c.disabled = true;
    $('checkedhint').textContent = 'Build the review PDF in step 4 first.';
    progress();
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
    var all = [];
    order.forEach(function (s) { files[s.dataset.slot].forEach(function (f) { all.push({ slot: s, f: f }); }); });

    for (var a = 0; a < all.length; a++) {
      var it = all[a], f = it.f, k = kind(f), start = out.getPageCount() + 1;
      var label = it.slot.dataset.item ? itemLabel(it.slot, f) : it.slot.querySelector('b').firstChild.textContent.trim();
      busy('Building your review PDF', 'Adding ' + label.charAt(0).toLowerCase() + label.slice(1) + ' (' + (a + 1) + ' of ' + all.length + ')');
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
        if (end < start) throw new Error('no pages');
        if (it.slot.dataset.item) stamp(out.getPage(start - 1), label, font);
        parts.push({ label: label, name: f.name, from: start, to: end });
      } catch (e) {
        problems.push(f.name + ' (' + label + ')');
      }
    }
    if (problems.length) {
      throw new Error('These files could not be read: ' + problems.join(', ') +
        '. They may be damaged or password-protected. Save them again as ordinary PDFs, or as PNG or JPG for figures, and try again.');
    }
    busy('Building your review PDF', 'Finishing ' + plural(out.getPageCount(), 'page') + '…');
    var sizes = out.getPages().map(function (p) {
      var s = p.getSize(), r = p.getRotation().angle % 180 !== 0;
      return r ? { w: s.height, h: s.width } : { w: s.width, h: s.height };
    });
    var bytes = await out.save();
    return { bytes: bytes, pages: out.getPageCount(), parts: parts, sizes: sizes };
  }

  function setBuildLabel(t) { $('build').querySelector('span').textContent = t; }

  $('build').addEventListener('click', async function () {
    var b = this;
    say('');
    if (!files.manuscript.length) {
      var s = markSlot('manuscript');
      s.scrollIntoView({ behavior: 'smooth', block: 'center' });
      say('error', 'Add the manuscript first', 'The review PDF starts with the manuscript. Add it in step 3.');
      return;
    }
    var wrong = checkNumbers();
    if (wrong) {
      say('error', 'Check the figure and table numbers', wrong.text);
      wrong.node.scrollIntoView({ block: 'center' }); wrong.node.focus({ preventScroll: true });
      return;
    }
    b.disabled = true;
    try {
      changed();
      var m = await buildMerged();
      m.url = URL.createObjectURL(new Blob([m.bytes], { type: 'application/pdf' }));
      m.name = safeName(form.elements.title.value) + '-review.pdf';
      merged = m;
      $('pvinfo').textContent = 'Review PDF ready: ' + plural(m.pages, 'page');
      $('pvsize').textContent = mb(m.bytes.length) + ' · ' + plural(m.parts.length, 'file') + ' combined';
      $('pvopen').href = m.url;
      $('pvdl').href = m.url; $('pvdl').download = m.name;
      $('preview').hidden = false;
      $('checked').disabled = false;
      $('checkedhint').textContent = '';
      setBuildLabel('Build again');
      $('buildnote').textContent = 'Click any page to see it full size.';
      thumbs(m);
      progress();
      busy();
      $('preview').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      busy();
      say('error', 'The review PDF could not be built', e.message);
      setBuildLabel('Build review PDF');
    } finally {
      b.disabled = false;
    }
  });

  function safeName(t) {
    return (t || 'manuscript').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'manuscript';
  }

  /* ---------- page thumbnails (pdf.js) ---------- */
  var pdfjsP = null;
  function pdfjs() {
    if (!pdfjsP) {
      pdfjsP = import(new URL('vendor/pdf.min.mjs', document.baseURI).href).then(function (m) {
        m.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.mjs', document.baseURI).href;
        return m;
      });
      pdfjsP.catch(function () { pdfjsP = null; });
    }
    return pdfjsP;
  }

  async function thumbs(m) {
    var box = $('thumbs'); box.textContent = '';
    var btns = [];
    m.parts.forEach(function (p) {
      var sec = el('div', { 'class': 'part' });
      var h = el('h4', null, p.label);
      h.append(el('span', null, p.name + ' · ' + (p.from === p.to ? 'page ' + p.from : 'pages ' + p.from + '–' + p.to)));
      var grid = el('div', { 'class': 'grid' });
      for (var n = p.from; n <= p.to; n++) {
        var sz = m.sizes[n - 1];
        var b = el('button', { type: 'button', 'class': 'pg', 'data-page': n, 'aria-label': 'Page ' + n + ', ' + p.label + '. Open full size' });
        var sheet = el('div', { 'class': 'sheet' });
        sheet.style.setProperty('--ar', (sz.w / sz.h).toFixed(4));
        b.append(sheet, el('span', null, 'Page ' + n));
        b.addEventListener('click', openLb.bind(null, n));
        grid.append(b); btns.push(b);
      }
      sec.append(h, grid); box.append(sec);
    });
    try {
      var lib = await pdfjs();
      if (merged !== m) return;
      m.doc = await lib.getDocument({ data: m.bytes.slice() }).promise;
      if (merged !== m) { m.doc.destroy(); return; }
      var queue = Promise.resolve();
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          io.unobserve(en.target);
          var tb = en.target;
          queue = queue.then(function () { return merged === m ? drawThumb(m, tb) : null; });
        });
      }, { root: box, rootMargin: '300px' });
      btns.forEach(function (b) { io.observe(b); });
    } catch (e) {
      // Thumbnails need a recent browser; the full PDF link still works.
      box.textContent = '';
      var p = el('p', { 'class': 'buildnote' }, 'Page previews are not available in this browser. Use ');
      var a = el('a', { href: m.url, target: '_blank', rel: 'noopener', 'class': 'lnk' }, 'Open full PDF');
      p.append(a, ' to check every page.');
      box.append(p);
    }
  }

  async function drawThumb(m, b) {
    var n = +b.dataset.page;
    try {
      var page = await m.doc.getPage(n);
      var sheet = b.querySelector('.sheet');
      var width = sheet.clientWidth || 130, dpr = Math.min(window.devicePixelRatio || 1, 2);
      var vp1 = page.getViewport({ scale: 1 });
      var vp = page.getViewport({ scale: width * dpr / vp1.width });
      var c = el('canvas');
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      sheet.append(c);
      b.classList.add('ready');
    } catch (e) { /* leave the placeholder */ }
  }

  /* ---------- lightbox ---------- */
  var lbPage = 0, lbLast = null;
  async function openLb(n) {
    if (!merged || !merged.doc) { window.open(merged && merged.url, '_blank'); return; }
    lbLast = document.activeElement;
    lbPage = n;
    $('lb').hidden = false;
    document.body.style.overflow = 'hidden';
    $('lbclose').focus();
    drawLb();
  }
  async function drawLb() {
    var m = merged, n = lbPage;
    var part = m.parts.filter(function (p) { return n >= p.from && n <= p.to; })[0];
    $('lbcap').textContent = 'Page ' + n + ' of ' + m.pages + (part ? ' · ' + part.label : '');
    $('lbprev').disabled = n <= 1; $('lbnext').disabled = n >= m.pages;
    var page = await m.doc.getPage(n);
    if (lbPage !== n) return;
    var vp1 = page.getViewport({ scale: 1 }), dpr = Math.min(window.devicePixelRatio || 1, 2);
    var fit = Math.min((innerWidth - 140) / vp1.width, (innerHeight - 110) / vp1.height);
    var vp = page.getViewport({ scale: Math.max(fit, .3) * dpr });
    var c = $('lbcanvas');
    var tmp = el('canvas'); tmp.width = Math.round(vp.width); tmp.height = Math.round(vp.height);
    await page.render({ canvasContext: tmp.getContext('2d'), viewport: vp }).promise;
    if (lbPage !== n) return;
    c.width = tmp.width; c.height = tmp.height;
    c.style.width = Math.round(vp.width / dpr) + 'px';
    c.getContext('2d').drawImage(tmp, 0, 0);
  }
  function closeLb() {
    $('lb').hidden = true; document.body.style.overflow = '';
    if (lbLast) lbLast.focus();
  }
  $('lbclose').addEventListener('click', closeLb);
  $('lbprev').addEventListener('click', function () { if (lbPage > 1) { lbPage--; drawLb(); } });
  $('lbnext').addEventListener('click', function () { if (merged && lbPage < merged.pages) { lbPage++; drawLb(); } });
  $('lb').addEventListener('click', function (e) { if (e.target === this) closeLb(); });
  addEventListener('keydown', function (e) {
    if ($('lb').hidden) return;
    if (e.key === 'Escape') closeLb();
    else if (e.key === 'ArrowLeft') $('lbprev').click();
    else if (e.key === 'ArrowRight') $('lbnext').click();
    else if (e.key === 'Tab') {   // keep focus inside the dialog
      var f = Array.prototype.filter.call($('lb').querySelectorAll('button'), function (b) { return !b.disabled; });
      var i = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus();
    }
  });

  /* ---------- abstract word count ---------- */
  var abs = form.elements.abstract;
  function words() { var t = abs.value.trim(); return t ? t.split(/\s+/).length : 0; }
  abs.addEventListener('input', function () {
    var n = words();
    $('wc').textContent = n + ' of ' + MAX_ABSTRACT_WORDS + ' words' + (n > MAX_ABSTRACT_WORDS ? ': please shorten' : '');
    $('wc').classList.toggle('over', n > MAX_ABSTRACT_WORDS);
  });

  /* ---------- step tracker ---------- */
  var steps = Array.prototype.slice.call(document.querySelectorAll('#stepper li'));
  function filled(names) {
    return names.every(function (n) { var f = form.elements[n]; return f.value.trim() !== '' && f.checkValidity(); });
  }
  function stepDone(i) {
    switch (i) {
      case 1: return filled(['name', 'email', 'affiliation']) && form.elements.orcid.checkValidity();
      case 2: return filled(['title', 'type', 'authors', 'abstract', 'keywords']) && words() <= MAX_ABSTRACT_WORDS;
      case 3: return slots().every(function (s) { return !s.dataset.req || files[s.dataset.slot].length; }) && totalSize() <= MAX_TOTAL;
      case 4: return !!merged;
      case 5: return ['d1', 'd2', 'd3', 'd4', 'checked'].every(function (n) { return form.elements[n].checked; });
    }
  }
  function progress() {
    var n = 0;
    steps.forEach(function (li, i) { var d = stepDone(i + 1); li.classList.toggle('done', d); if (d) n++; });
    $('stepbar').style.width = (n / steps.length * 100) + '%';
  }
  form.addEventListener('input', function (e) { if (e.target.classList) e.target.classList.remove('bad'); progress(); });
  form.addEventListener('change', function (e) {
    var t = e.target.closest && e.target.closest('.tick'); if (t) t.classList.remove('bad');
    progress();
  });
  var cards = Array.prototype.slice.call(form.querySelectorAll('.card'));
  function current() {
    var y = Math.max(220, innerHeight * 0.4), cur = 1;
    cards.forEach(function (c) { if (c.getBoundingClientRect().top <= y) cur = +c.dataset.step; });
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) cur = cards.length;
    steps.forEach(function (li, i) {
      li.classList.toggle('cur', i + 1 === cur);
      var a = li.querySelector('a');
      if (i + 1 === cur) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current');
    });
  }
  addEventListener('scroll', current, { passive: true });
  current(); progress();

  /* ---------- messages ---------- */
  function say(type, title, body, link) {
    var m = $('msg');
    m.className = 'msg' + (type ? ' ' + type : '');
    m.textContent = '';
    if (!type) return;
    m.append(el('b', null, title));
    if (body) m.append(el('p', null, body));
    if (link) { var p = el('p'); p.append(el('a', { href: link.href }, link.text)); m.append(p); }
  }
  function markSlot(name) {
    var s = form.querySelector('[data-slot="' + name + '"]');
    s.classList.add('bad');
    return s;
  }

  /* ---------- submit ---------- */
  function validate() {
    var first = null, missing = [];
    Array.prototype.forEach.call(form.querySelectorAll('input[required],select[required],textarea[required]'), function (f) {
      if (f.id === 'checked') return;
      var ok = f.type === 'checkbox' ? f.checked : f.value.trim() !== '' && f.checkValidity();
      (f.type === 'checkbox' ? f.closest('.tick') : f).classList.toggle('bad', !ok);
      if (!ok) { first = first || f; if (f.type !== 'checkbox') missing.push(f.closest('label').firstChild.textContent.trim().toLowerCase()); }
    });
    if (!form.elements.orcid.checkValidity()) { form.elements.orcid.classList.add('bad'); first = first || form.elements.orcid; missing.push('a valid ORCID iD, or leave it empty'); }
    if (form.querySelectorAll('.tick input[required]:not(#checked):not(:checked)').length) missing.push('all four declarations');
    slots().forEach(function (s) {
      if (s.dataset.req && !files[s.dataset.slot].length) {
        var node = markSlot(s.dataset.slot);
        first = first || node.querySelector('.drop');
        missing.push(s.querySelector('b').firstChild.textContent.trim().toLowerCase());
      }
    });
    if (words() > MAX_ABSTRACT_WORDS) { missing.push('an abstract of ' + MAX_ABSTRACT_WORDS + ' words or fewer'); first = first || abs; }
    if (missing.length) return { node: first, text: 'Please complete: ' + missing.join(', ') + '.' };
    if (totalSize() > MAX_TOTAL) return { node: $('total'), text: 'Your files add up to ' + mb(totalSize()) + '. The limit is ' + mb(MAX_TOTAL) + '. Compress large figures or supplementary files and try again.' };
    if (!merged) return { node: $('build'), text: 'Build the review PDF in step 4 and check it before submitting.' };
    if (!$('checked').checked) { $('checked').closest('.tick').classList.add('bad'); return { node: $('checked'), text: 'Confirm that you have checked the review PDF.' }; }
    return null;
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
        'Your review PDF is ready. Download it from step 4, then send it with your title page and cover letter through the journal’s submission form.',
        { href: FALLBACK_FORM, text: 'Open the submission form' });
      return;
    }
    if (form.elements.website.value) return;   // spam trap

    var sendBtn = $('send');
    sending = true; sendBtn.disabled = true; sendBtn.classList.add('busy');
    say('');
    try {
      var fields = {};
      ['name', 'email', 'affiliation', 'orcid', 'title', 'type', 'authors', 'abstract', 'keywords', 'reviewers']
        .forEach(function (k) { fields[k] = form.elements[k].value.trim(); });
      busy('Preparing your files', 'Packing ' + mb(merged.bytes.length + totalSize()) + ' for upload…');
      var out = [{ slot: 'review', name: merged.name, type: 'application/pdf', data: await b64(merged.bytes) }];
      var sent = [{ label: 'Review PDF', name: merged.name + ' (' + plural(merged.pages, 'page') + ')' }];
      var keep = slots().filter(function (s) { return s.dataset.merge === 'no'; });
      for (var i = 0; i < keep.length; i++) {
        var arr = files[keep[i].dataset.slot];
        for (var j = 0; j < arr.length; j++) {
          out.push({ slot: keep[i].dataset.slot, name: arr[j].name, type: arr[j].type || 'application/octet-stream', data: await b64(arr[j]) });
          sent.push({ label: keep[i].querySelector('b').firstChild.textContent.trim(), name: arr[j].name });
        }
      }
      var payload = {
        fields: fields,
        parts: merged.parts.map(function (p) { return { label: p.label, name: p.name, from: p.from, to: p.to }; }),
        pages: merged.pages,
        files: out
      };
      busy('Sending your manuscript', 'Uploading securely to the editorial office. Please keep this page open.');
      var res = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) });
      var data = await res.json();
      if (!data.ok) throw new Error(data.error || 'The server did not accept the submission.');
      busy();
      confirmation(data.id, fields, sent);
    } catch (err) {
      busy();
      say('error', 'Your manuscript was not sent',
        (err && err.message ? err.message + ' ' : '') + 'Check your connection and try again. Nothing on this page has been lost.',
        { href: FALLBACK_FORM, text: 'If it keeps failing, use the Google Form instead' });
    } finally {
      sending = false; sendBtn.disabled = false; sendBtn.classList.remove('busy');
    }
  });

  /* ---------- confirmation ---------- */
  function confirmation(id, f, sent) {
    var d = $('done');
    d.textContent = '';
    var top = el('div', { 'class': 'top' });
    top.innerHTML = '<svg class="check" viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="36"/><path d="M25 41l10 10 21-22"/></svg>';
    top.append(el('h2', null, 'Submission received'));
    top.append(el('p', null, 'Thank you for choosing Microsphere. A confirmation with your review PDF has been sent to ' + f.email + '.'));
    var ref = el('div', { 'class': 'ref' });
    ref.append(el('small', null, 'Manuscript reference'), el('b', null, id));
    top.append(ref);

    var body = el('div', { 'class': 'body' });
    var s = el('section'); s.append(el('h3', null, 'Summary'));
    var dl = el('dl', { 'class': 'summary' });
    [['Title', f.title], ['Article type', f.type], ['Corresponding author', f.name + ', ' + f.affiliation],
     ['Submitted', new Date().toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })]]
      .concat(sent.map(function (x) { return [x.label, x.name]; }))
      .forEach(function (r) { dl.append(el('dt', null, r[0]), el('dd', null, r[1])); });
    s.append(dl); body.append(s);

    var nx = el('section'); nx.append(el('h3', null, 'What happens next'));
    var ol = el('ol', { 'class': 'next' });
    [['Received', 'Today. Quote ' + id + ' in any correspondence.'],
     ['Quality check', 'Technical check and assessment by an Editorial Board member.'],
     ['Peer review', 'Review by independent experts.'],
     ['First decision', 'Within four to six weeks of submission.']]
      .forEach(function (r) { var li = el('li'); li.append(el('b', null, r[0]), el('span', null, r[1])); ol.append(li); });
    nx.append(ol); body.append(nx);

    var acts = el('div', { 'class': 'doneacts' });
    var dlb = el('a', { 'class': 'btn', href: merged.url, download: merged.name }, 'Download your review PDF');
    var pr = el('button', { type: 'button', 'class': 'btn ghost2' }, 'Print receipt');
    pr.addEventListener('click', function () { window.print(); });
    acts.append(dlb, pr, el('a', { 'class': 'lnk', href: 'index.html' }, 'Back to the journal'));
    body.append(acts);

    d.append(top, body);
    form.hidden = true;
    document.getElementById('stepper').hidden = true;
    d.hidden = false;
    d.scrollIntoView({ behavior: 'smooth', block: 'start' });
    d.focus({ preventScroll: true });
  }
})();
