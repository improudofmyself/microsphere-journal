/* Pages for people working with a submitted manuscript: status.html (authors), editor.html and
   review.html. Each opens from a private link, page.html#MS-2026-0001.token, and talks to the
   Google Apps Script web app in tools/submission-backend.gs. */
(function () {
  'use strict';
  // The same address as ENDPOINT in submit.js.
  var ENDPOINT = 'https://script.google.com/macros/s/AKfycbyYhjT14kiqZoXC-h2vY1EH3XBa8XbFD4uBLBj2l21QTGyLMl6ZB7Sdo0byD9DO637pcA/exec';
  var MAX_TOTAL = 30 * 1024 * 1024;
  var OFFICE = 'editor@microspherejournal.org';

  var app = document.getElementById('app'), page = app.dataset.page, link = {};

  function el(tag, attrs) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === 'onclick') e.addEventListener('click', attrs[k]);
      else if (attrs[k] === true) e.setAttribute(k, '');
      else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k]);
    }
    e.append.apply(e, Array.prototype.slice.call(arguments, 2).filter(function (c) { return c != null && c !== ''; }));
    return e;
  }
  function date(iso) { return iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : ''; }
  function mb(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }

  async function call(action, extra) {
    var body = Object.assign({ action: action, id: link.id, token: link.token }, extra || {}), data;
    try {
      var res = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) });
      data = await res.json();
    } catch (e) { throw new Error('The journal’s server could not be reached. Check your connection and try again.'); }
    // The older script does not know these pages and answers as if a submission were incomplete.
    if (!data.ok && /^Missing /.test(data.error || '')) throw new Error('This service is not switched on yet. Please try again later.');
    if (!data.ok) { var err = new Error(data.error || 'Something went wrong. Please try again.'); err.code = data.code; throw err; }
    return data;
  }

  function show() { app.textContent = ''; app.append.apply(app, Array.prototype.filter.call(arguments, Boolean)); }
  function note(type, title, text) { return el('div', { 'class': 'msg ' + type, role: 'status' }, el('b', {}, title), text ? el('p', {}, text) : ''); }
  function para(text) { return el('p', {}, text); }
  function field(label, input, hint) { return el('label', {}, label, hint ? el('small', {}, hint) : '', input); }
  function button(text, fn, plain) { return el('button', { type: 'button', 'class': plain ? 'pick' : 'btn', onclick: fn }, text); }
  // Run one request at a time, and show its error beside the button.
  function run(btn, busy, fn) {
    return async function () {
      if (app.dataset.busy) return;
      var box = btn.closest('fieldset') || app, old = box.querySelector('.msg.error:not(.anon)'), text = btn.textContent;
      if (old) old.remove();
      app.dataset.busy = '1'; btn.disabled = true; btn.textContent = busy;
      try { await fn(); } catch (e) { box.append(note('error', 'Not done', e.message)); }
      delete app.dataset.busy; btn.disabled = false; btn.textContent = text;
    };
  }
  function action(text, busy, fn, plain) { var b = button(text, null, plain); b.addEventListener('click', run(b, busy, fn)); return b; }
  function group(title) {
    var f = el('fieldset', {}, el('legend', {}, title));
    f.append.apply(f, Array.prototype.slice.call(arguments, 1).filter(Boolean));
    return f;
  }
  function facts(d, authors) {
    return el('div', { 'class': 'paper' }, el('p', { 'class': 'kind' }, d.id + ' · ' + d.type), el('h2', {}, d.title),
      el('details', { open: d.state !== 'mine' && d.state !== 'accepted' }, el('summary', {}, 'Abstract' + (authors ? ' and authors' : '')),
        el('p', {}, d.abstract), el('p', {}, el('b', {}, 'Keywords: '), d.keywords),
        authors ? el('p', { 'class': 'pre' }, el('b', {}, 'Authors: '), '\n' + d.authors) : ''));
  }
  function conflictTick(text) {
    var box = el('input', { type: 'checkbox' });
    return { box: box, node: el('label', { 'class': 'tick' }, box, text) };
  }
  function save(d) {
    var bin = atob(d.data), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([bytes], { type: d.type })), a = el('a', { href: url, download: d.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  function mail(address, text) { return el('a', { href: 'mailto:' + address }, text || address); }

  /* ---------- authors ---------- */
  function statusPage(d) {
    var steps = ['Submitted', 'With editor', 'Under review', 'Reviews received', 'Decision'];
    var at = { submitted: 0, editor: 1, revised: 1, review: 2, deciding: 3 }[d.stage];
    if (at === undefined) at = 4;
    show(el('p', { 'class': 'kind' }, d.id), el('h2', {}, d.title),
      el('ol', { 'class': 'track', 'aria-label': 'Progress' }, ...steps.map(function (s, i) {
        return el('li', { 'class': i < at ? 'past' : i === at ? 'now' : '', 'aria-current': i === at ? 'step' : null }, s);
      })),
      note(d.stage === 'accepted' ? 'ok' : '', d.label, d.text),
      el('p', { 'class': 'hint' }, 'Since ' + date(d.since)),
      d.revise ? reviseForm(d) : null,
      el('h3', {}, 'History'),
      el('ul', { 'class': 'hist' }, ...d.history.map(function (h) { return el('li', {}, el('span', {}, date(h.at)), h.label); })),
      el('p', { 'class': 'hint' }, 'Questions? Write to ', mail(OFFICE), ' and quote ' + d.id + '.'));
  }

  function reviseForm(d) {
    var found = el('div', { 'class': 'msg error anon', role: 'status', hidden: true }), okKey = '', ok = null, why = null;
    var pdf = '.pdf,application/pdf';
    var reply = el('input', { type: 'file', accept: pdf }), paper = el('input', { type: 'file', accept: pdf }), source = el('input', { type: 'file' });
    return group('Upload your revised manuscript',
      el('p', { 'class': 'hint' }, 'The two PDFs are joined into one and may go to reviewers, so neither may contain author names or affiliations. Up to 30 MB in total.'),
      field('Response to the reviewers', reply, 'PDF'), field('Revised manuscript with figures and tables', paper, 'one PDF'),
      field('Editable source file', source, 'optional: Word, LaTeX or .zip'),
      action('Send revised manuscript', 'Sending…', async function () {
        if (!reply.files[0] || !paper.files[0]) throw new Error('Add the response to the reviewers and the revised manuscript, both as PDFs.');
        var all = [reply.files[0], paper.files[0]].concat(source.files[0] || []);
        if (all.reduce(function (n, f) { return n + f.size; }, 0) > MAX_TOTAL) throw new Error('The files are larger than 30 MB in total.');
        var parts = [], joined = await join([reply.files[0], paper.files[0]], parts), remark = await names(joined, parts);
        var files = [{ slot: 'review', name: 'revised-manuscript.pdf', type: 'application/pdf', data: await b64(joined) }];
        if (source.files[0]) files.push({ slot: 'source', name: source.files[0].name, type: source.files[0].type, data: await b64(source.files[0]) });
        statusPage(await call('revise', { files: files, anonymity: remark }));
        app.prepend(note('ok', 'Revised manuscript received', 'Thank you. The editor has been told.'));
        window.scrollTo(0, 0);
      }), found);

    // Stops the first time author details are found; the author replaces the file or explains.
    async function names(bytes, parts) {
      var pages, hits;
      if (!d.authors) return '';
      try { pages = await Anon.read(bytes); } catch (e) { return 'The automatic check for author names could not run.'; }
      if (Anon.unreadable(pages)) return 'The PDF has too little text to be checked for author names.';
      hits = Anon.find(pages, parts, d.authors);
      found.hidden = !hits.length;
      if (!hits.length) return '';
      if (okKey !== JSON.stringify(hits)) {
        okKey = JSON.stringify(hits);
        ok = el('input', { type: 'checkbox' }); why = el('input', { maxlength: 300, placeholder: 'For example: this is a cited author with the same name' });
        found.textContent = '';
        found.append(el('b', {}, 'Author details found'), para('Reviewers must not see who the authors are. Remove these details, choose the corrected file above and send again. Page numbers count from the first page of the response.'),
          el('ul', {}, ...hits.map(function (h) { return el('li', {}, el('b', {}, h.what), ' on page' + (h.pages.length > 1 ? 's ' : ' ') + h.pages.join(', '), el('small', {}, '\u201c\u2026' + h.around + '\u2026\u201d')); })),
          el('label', { 'class': 'tick' }, ok, 'This does not reveal the authors, so I want to keep it.'), field('Reason', why, 'the editor sees this'));
      }
      if (!ok.checked || why.value.trim().length < 5) throw new Error('Author details were found in your files. Remove them, or tick the box above and give a reason.');
      return 'Possible author details in the revised PDF: ' + hits.map(function (h) { return h.what + ' (page ' + h.pages.join(', ') + ')'; }).join('; ') + '. The author says: ' + why.value.trim();
    }
  }
  // A new document, so that the author's name in the PDF's properties is left behind.
  async function join(list, parts) {
    var out = await PDFLib.PDFDocument.create();
    out.setTitle('Revised manuscript'); out.setAuthor('');
    for (var i = 0; i < list.length; i++) {
      var from = out.getPageCount() + 1;
      try {
        var src = await PDFLib.PDFDocument.load(await list[i].arrayBuffer(), { ignoreEncryption: true, updateMetadata: false });
        (await out.copyPages(src, src.getPageIndices())).forEach(function (p) { out.addPage(p); });
      } catch (e) { throw new Error(list[i].name + ' could not be read. Save it again as an ordinary PDF without a password.'); }
      parts.push({ from: from, to: out.getPageCount() });
    }
    return out.save();
  }
  function b64(data) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { rej(r.error); };
      r.readAsDataURL(data instanceof Blob ? data : new Blob([data]));
    });
  }

  function askForLink(problem) {
    var ref = el('input', { placeholder: 'MS-2026-0012', autocomplete: 'off' }), email = el('input', { type: 'email', autocomplete: 'email' });
    show(problem ? note('error', 'This link does not work', problem) : null,
      group('Get your status link',
        el('p', { 'class': 'hint' }, 'The link is also in the email you received when the manuscript was submitted. If you cannot find it, any author can ask for it here.'),
        field('Reference', ref), field('Email address of an author', email),
        action('Email me the link', 'Sending…', async function () {
          await call('statuslink', { id: ref.value.trim(), email: email.value.trim() });
          show(note('ok', 'Check your email', 'If the reference and the email address belong to the same manuscript, the link is on its way. It can take a few minutes. Look in the spam folder too.'),
            button('Try another address', function () { askForLink(); }, true));
        })));
  }

  /* ---------- editors ---------- */
  function editorPage(d) {
    if (d.state === 'taken') return show(note('', 'This manuscript is no longer available', d.id + ' is no longer open for editors to accept. You do not need to do anything. Thank you for your willingness to help.'));
    if (d.state === 'withdrew') return show(note('', 'You are no longer handling ' + d.id, 'Another editor will take over. Thank you for letting us know.'));
    var office = d.conflict ? note('', 'Do not discuss this manuscript with the editorial office',
      'A member of the office is one of its authors. ' + (d.contactEmail ? 'Write to ' + d.contact + ' instead: ' + d.contactEmail : '')) : null;
    if (d.state !== 'mine') {
      var tick = conflictTick('I have no conflict of interest: I do not share an institution with any author, I have not worked or published with any of them in the past three years, and I have no financial or personal interest in this work.');
      return show(facts(d, true), office,
        group(d.state === 'declined' ? 'You declined this manuscript' : 'Will you handle this manuscript?',
          d.state === 'declined' ? para('Nobody has accepted it yet, so you can still change your mind.')
            : para('The first editor to accept becomes its handling editor. You can then download the files, invite reviewers and send the decision.'),
          tick.node,
          el('div', { 'class': 'acts' },
            action('Accept', 'Accepting…', async function () {
              if (!tick.box.checked) throw new Error('Please tick the box to confirm that you have no conflict of interest.');
              editorPage(await call('respond', { answer: 'accept', noConflict: true }));
            }),
            d.state === 'declined' ? null : action('Decline', 'Declining…', async function () { editorPage(await call('respond', { answer: 'decline' })); }, true))));
    }
    var open = ['editor', 'review', 'deciding', 'revised'].indexOf(d.stage) >= 0;
    var stage = d.history[d.history.length - 1].label;
    show(note('ok', 'You are handling this manuscript', 'Stage: ' + stage + ', since ' + date(d.since) + '. Keep your invitation email: its link always brings you back here.'),
      d.anonymity ? note('error', 'Check that the review PDF hides the authors', d.anonymity) : null,
      office, facts(d, true), filesBox(d), reviewersBox(d, open), decisionBox(d), stepDownBox(d));
  }

  function filesBox(d) {
    return group('Files', d.files.length ? null : para('No files are stored for this manuscript.'),
      ...d.files.map(function (f) {
        return el('div', { 'class': 'row' }, el('span', {}, f.name, el('small', {}, mb(f.size))),
          action('Download', 'Preparing…', async function () { save(await call('file', { file: f.id })); }, true));
      }),
      el('p', { 'class': 'hint' }, 'The review PDF has no author names and is the only file reviewers get. The cover letter is for you alone.'));
  }

  function reviewersBox(d, open) {
    var name = el('input', { autocomplete: 'off' }), email = el('input', { type: 'email', autocomplete: 'off' });
    var state = function (r) {
      return r.reported ? 'Review sent on ' + date(r.reported) : r.response === 'declined' ? 'Declined' :
        r.response === 'accepted' ? 'Agreed, review due by ' + date(r.due) : 'Invited on ' + date(r.sent) + ', no answer yet';
    };
    var box = group('Reviewers',
      d.reviews.length ? null : para('Nobody has been invited yet. Please invite at least two independent reviewers.'),
      ...d.reviews.map(function (r) {
        var rep = r.report, copy = r.message ? button('Copy invitation', async function () {
          await navigator.clipboard.writeText(r.message); copy.textContent = 'Copied';
        }, true) : null;
        return el('div', { 'class': 'rev' },
          el('b', {}, r.name), el('span', {}, r.email + (d.round > 1 ? ' · round ' + r.round : '')), el('span', {}, state(r)),
          r.message ? el('div', { 'class': 'acts' }, copy,
            el('a', { 'class': 'pick', href: 'mailto:' + encodeURIComponent(r.email) + '?subject=' + encodeURIComponent('Microsphere: invitation to review ' + d.id) }, 'Open an email to them')) : null,
          rep ? el('details', {}, el('summary', {}, 'Recommendation: ' + rep.recommendation),
            el('p', { 'class': 'pre' }, el('b', {}, 'Comments to the authors'), '\n' + rep.toAuthors),
            rep.toEditor ? el('p', { 'class': 'pre' }, el('b', {}, 'Confidential comments to you'), '\n' + rep.toEditor) : '') : null);
      }));
    if (d.conflict) box.append(el('p', { 'class': 'hint' }, 'For this manuscript, please send the invitation from your own email. Messages sent by the journal are stored in the office mailbox, which an author can read. For the same reason you will not get emails about reviews, so check this page from time to time.'));
    if (d.reviewers) box.append(el('p', { 'class': 'pre hint' }, el('b', {}, 'Suggested by the authors'), '\n' + d.reviewers));
    if (open) box.append(el('div', { 'class': 'row2' }, field('Reviewer’s name, with title', name), field('Reviewer’s email', email)),
      action(d.conflict ? 'Add reviewer' : 'Send invitation', d.conflict ? 'Adding…' : 'Sending…', async function () {
        editorPage(await call('invite', { name: name.value, email: email.value }));
      }));
    return box;
  }

  function decisionBox(d) {
    var pick = el('select', {}, el('option', { value: '' }, 'Choose…'),
      ...d.stages.filter(function (s) { return s.key !== d.stage; }).map(function (s) {
        return el('option', { value: s.key }, s.label + (s.letter ? ' (emails the author)' : ''));
      }));
    var text = el('textarea', { rows: 14 }), area = field('Message to the corresponding author', text, 'sent by email from the journal, without your name');
    area.hidden = true;
    var few = el('p', { 'class': 'msg error' }, 'A manuscript needs reviews from at least two reviewers before it can be accepted.');
    few.hidden = true;
    var letter = function () { return d.stages.some(function (s) { return s.key === pick.value && s.letter; }); };
    var drafted = '';
    pick.addEventListener('change', function () {
      area.hidden = !letter();
      few.hidden = pick.value !== 'accepted' || d.reviewCount > 1;
      if (letter() && text.value === drafted) text.value = drafted = draft(d, pick.value);
      send.textContent = letter() ? 'Send decision' : 'Update stage';
    });
    var send = action('Update stage', 'Saving…', async function () {
      if (!pick.value) throw new Error('Choose a decision or stage first.');
      editorPage(await call('stage', { stage: pick.value, letter: letter() ? text.value : '', from: d.stage }));
      app.prepend(note('ok', 'Saved', 'The authors’ status page is up to date.'));
      window.scrollTo(0, 0);
    });
    return group('Decision', el('p', { 'class': 'hint' }, 'The stage moves by itself while reviewers work. Use this to send your decision, or to correct the stage.'),
      field('Decision or stage', pick), few, area, send);
  }
  function draft(d, stage) {
    var open = { accepted: 'I am pleased to tell you that your manuscript has been accepted for publication in Microsphere.',
      revision: 'Your manuscript has been assessed, and I would like to invite you to submit a revised version. Please address each comment below and upload the revised manuscript with your response through the status page.',
      rejected: 'Thank you for submitting your manuscript to Microsphere. After careful assessment, I am sorry to tell you that we cannot accept it for publication.' }[stage];
    var reps = d.reviews.filter(function (r) { return r.report && r.round === d.round; });
    return open + reps.map(function (r, i) { return '\n\nReviewer ' + (i + 1) + '\n' + r.report.toAuthors; }).join('');
  }

  function stepDownBox(d) {
    if (['accepted', 'rejected', 'withdrawn'].indexOf(d.stage) >= 0) return null;
    var sure = el('input', { type: 'checkbox' });
    return el('details', { 'class': 'quiet' }, el('summary', {}, 'I can no longer handle this manuscript'),
      group('Step down', para('The other editors will be invited again, and you will lose access to the manuscript.'),
        el('label', { 'class': 'tick' }, sure, 'Yes, I want to step down.'),
        action('Step down', 'Saving…', async function () {
          if (!sure.checked) throw new Error('Tick the box to confirm.');
          editorPage(await call('stepdown'));
        }, true)));
  }

  /* ---------- reviewers ---------- */
  function reviewPage(d) {
    if (d.state === 'closed') return show(note('', 'This review is closed', 'The editor no longer needs a review of ' + d.id + ' at the moment. Thank you for your time.'));
    if (d.state === 'done') return show(note('ok', 'Your review has been received', 'Thank you for reviewing ' + d.id + ' for Microsphere.'));
    if (d.state !== 'accepted') {
      var tick = conflictTick('I have no conflict of interest. As far as I can tell, I do not work at the same institution as an author and have not worked or published with one in the past three years. I have no financial interest in this work.');
      return show(facts(d), group(d.state === 'declined' ? 'You declined this review' : 'Will you review this manuscript?',
        para(d.state === 'declined' ? 'You can still change your mind.' : 'The review is due ' + d.days + ' days after you accept.'), tick.node,
        el('div', { 'class': 'acts' },
          action('Accept', 'Accepting…', async function () {
            if (!tick.box.checked) throw new Error('Please tick the box to confirm that you have no conflict of interest.');
            reviewPage(await call('reviewanswer', { answer: 'accept', noConflict: true }));
          }),
          d.state === 'declined' ? null : action('Decline', 'Declining…', async function () { reviewPage(await call('reviewanswer', { answer: 'decline' })); }, true))));
    }
    var rec = el('select', {}, el('option', { value: '' }, 'Choose…'), ...['Accept', 'Minor revision', 'Major revision', 'Reject'].map(function (r) { return el('option', {}, r); }));
    var pub = el('textarea', { rows: 14, maxlength: 20000 }), priv = el('textarea', { rows: 5, maxlength: 8000 });
    // Keep a draft on this device: writing a review takes more than one sitting.
    var key = 'review-' + link.id + '-' + link.token.slice(0, 8);
    try { var old = JSON.parse(localStorage.getItem(key) || '{}'); rec.value = old.r || ''; pub.value = old.a || ''; priv.value = old.e || ''; } catch (e) { /* no storage */ }
    [rec, pub, priv].forEach(function (x) { x.addEventListener('input', function () {
      try { localStorage.setItem(key, JSON.stringify({ r: rec.value, a: pub.value, e: priv.value })); } catch (e) { /* no storage */ }
    }); });
    show(note('ok', 'Thank you for agreeing to review', 'Your review is due by ' + date(d.due) + '.'), facts(d),
      group('Manuscript', action('Download the manuscript', 'Preparing…', async function () { save(await call('reviewfile')); }, true)),
      group('Your review', el('p', { 'class': 'hint' }, 'What you write is kept on this device until you send it. Do not sign the comments to the authors.'),
        field('Recommendation', rec), field('Comments to the authors', pub, 'the authors receive these'), field('Confidential comments to the editor', priv, 'optional: the authors never see these'),
        action('Send review', 'Sending…', async function () {
          var out = await call('reviewreport', { recommendation: rec.value, toAuthors: pub.value, toEditor: priv.value });
          try { localStorage.removeItem(key); } catch (e) { /* no storage */ }
          reviewPage(out); window.scrollTo(0, 0);
        })),
      el('details', { 'class': 'quiet' }, el('summary', {}, 'I can no longer do this review'),
        group('Withdraw', para('The editor will be told, so that they can invite someone else.'),
          action('Decline the review', 'Declining…', async function () { reviewPage(await call('reviewanswer', { answer: 'decline' })); }, true))));
  }

  /* ---------- start ---------- */
  async function start() {
    var m = /^#(MS-(?:\d{4}-\d{4}|TEST))\.([\w-]+)$/.exec(location.hash);
    link = m ? { id: m[1], token: m[2] } : {};
    if (!m && page === 'status') return askForLink();
    if (!m) return show(note('', 'Open this page from your invitation email', 'The address must be complete, including the long code at the end. If the button in the email does not work, copy the whole address into your browser.'));
    show(el('p', { 'class': 'hint' }, 'Loading…'));
    try {
      if (page === 'status') statusPage(await call('status'));
      else if (page === 'editor') editorPage(await call('editor'));
      else reviewPage(await call('review'));
    } catch (e) {
      if (page === 'status' && e.code === 'link') return askForLink('You can ask for a new one below.');
      show(note('error', 'This page could not be opened', e.message), button('Try again', start, true));
    }
  }
  window.addEventListener('hashchange', start);
  start();
})();
