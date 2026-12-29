// Microsphere submission backend (receives submissions from submit.html).
//
// One-time setup, about five minutes:
//  1. Open https://script.google.com while signed in to the journal's Google account,
//     click "New project", delete the sample code and paste this whole file.
//  2. Set EDITORIAL_EMAIL below to the address that should receive new submissions.
//  3. Choose the function "setup" in the toolbar and click Run. Allow the permissions it
//     asks for (Drive, Sheets and sending email as you). It creates a "Microsphere submissions"
//     folder and a "Microsphere submissions log" spreadsheet in your Drive.
//  4. Click Deploy > New deployment > Select type: Web app.
//     Execute as: Me.  Who has access: Anyone.  Click Deploy and copy the Web app URL (it ends in /exec).
//  5. Paste that URL into ENDPOINT at the top of submit.js (or send it to Claude to do it).
//
// To send authors' emails from the journal's own address (Zoho Mail) instead of your Gmail:
//  1. At https://api-console.zoho.com, signed in as the journal's mailbox, add a "Self Client".
//  2. In this project's Project Settings > Script properties, add ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET
//     from its Client Secret tab. Never write them in this file, which is public on GitHub.
//  3. In the Self Client's Generate Code tab, use the scope
//     ZohoMail.messages.CREATE,ZohoMail.accounts.READ
//     and add the code it gives as the script property ZOHO_CODE. It expires in minutes.
//  4. Run the function "connectZoho" and allow the new permission. It sends you a test email.
//  5. Deploy a new version, as below. Run connectZoho before deploying: until the new permission is
//     allowed, the deployed form cannot work.
// If Zoho is not connected or refuses an email, that email is sent from the script owner's Gmail instead.
//
// After editing this script later, use Deploy > Manage deployments > Edit > Version: New version,
// so that the URL stays the same.

var EDITORIAL_EMAIL = 'editor@microspherejournal.org'; // Receives new submissions. Empty: the script owner's address.
var FROM_EMAIL = 'editor@microspherejournal.org';      // Zoho mailbox that emails to authors come from.
var JOURNAL = 'Microsphere';
var SENDER_NAME = 'Editorial Office, ' + JOURNAL;   // Shown as the sender of emails to authors.
var MAX_BYTES = 32 * 1024 * 1024;    // all decoded files together
var MAX_AUTHOR_EMAILS = 60;          // most co-authors emailed for one submission
// The form no longer asks for a title page. One sent from an older copy of the page is still saved.
var SLOTS = { review: 'Review PDF (merged)', titlepage: 'Title page', cover: 'Cover letter', source: 'Editable source' };

function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('FOLDER_ID')) {
    props.setProperty('FOLDER_ID', DriveApp.createFolder(JOURNAL + ' submissions').getId());
  }
  if (!props.getProperty('SHEET_ID')) {
    var ss = SpreadsheetApp.create(JOURNAL + ' submissions log');
    var sheet = ss.getSheets()[0];
    sheet.appendRow(['Reference', 'Received', 'Title', 'Article type', 'Corresponding author', 'Email',
      'Affiliation', 'ORCID', 'Authors', 'Keywords', 'Abstract', 'Suggested reviewers', 'Review PDF pages',
      'Merged parts', 'Folder']);
    sheet.getRange(1, 1, 1, sheet.getLastColumn()).setFontWeight('bold');
    sheet.setFrozenRows(1);
    DriveApp.getFileById(ss.getId()).moveTo(DriveApp.getFolderById(props.getProperty('FOLDER_ID')));
    props.setProperty('SHEET_ID', ss.getId());
  }
  Logger.log('Folder: ' + DriveApp.getFolderById(props.getProperty('FOLDER_ID')).getUrl());
  Logger.log('Log:    ' + SpreadsheetApp.openById(props.getProperty('SHEET_ID')).getUrl());
  Logger.log('Now deploy as a web app (Deploy > New deployment > Web app).');
}

function doGet() {
  // "sender" says which route is set up, so the deployed version can be checked from outside.
  return json({ ok: true, service: JOURNAL + ' submissions', sender: zohoConnected() ? 'journal' : 'google' });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var body = JSON.parse(e.postData.contents);
    var f = body.fields || {};
    var need = ['name', 'email', 'affiliation', 'title', 'type', 'authors', 'abstract', 'keywords'];
    for (var i = 0; i < need.length; i++) {
      if (!String(f[need[i]] || '').trim()) return json({ ok: false, error: 'Missing ' + need[i] + '.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) return json({ ok: false, error: 'The email address looks wrong.' });

    var files = (body.files || []).filter(function (x) { return SLOTS[x.slot] && x.data; });
    var have = {};
    files.forEach(function (x) { have[x.slot] = true; });
    if (!have.review || !have.cover) return json({ ok: false, error: 'The review PDF and cover letter are required.' });

    var blobs = [], total = 0;
    files.forEach(function (x) {
      var bytes = Utilities.base64Decode(x.data);
      total += bytes.length;
      blobs.push({ slot: x.slot, blob: Utilities.newBlob(bytes, x.type || 'application/octet-stream', cleanName(x.name)) });
    });
    if (total > MAX_BYTES) return json({ ok: false, error: 'The files are larger than the limit.' });

    lock.waitLock(20000);
    var props = PropertiesService.getScriptProperties();
    var root = DriveApp.getFolderById(props.getProperty('FOLDER_ID'));
    var year = new Date().getFullYear();
    var n = Number(props.getProperty('COUNTER_' + year) || 0) + 1;
    props.setProperty('COUNTER_' + year, String(n));
    lock.releaseLock();

    var id = 'MS-' + year + '-' + ('000' + n).slice(-4);
    var folder = root.createFolder(id + ' ' + String(f.title).slice(0, 80));
    var saved = blobs.map(function (b) {
      var prefix = b.slot === 'review' ? id + ' review - ' : id + ' ' + SLOTS[b.slot].toLowerCase() + ' - ';
      b.blob.setName(prefix + b.blob.getName());
      return { slot: b.slot, file: folder.createFile(b.blob) };
    });

    var parts = (body.parts || []).map(function (p) {
      return p.label + ': ' + p.name + ' (pp. ' + p.from + (p.to !== p.from ? '–' + p.to : '') + ')';
    }).join('\n');

    SpreadsheetApp.openById(props.getProperty('SHEET_ID')).getSheets()[0].appendRow([
      id, new Date(), f.title, f.type, f.name, f.email, f.affiliation, f.orcid || '', f.authors, f.keywords,
      f.abstract, f.reviewers || '', body.pages || '', parts, folder.getUrl()
    ].map(safeCell));

    var office = EDITORIAL_EMAIL || Session.getEffectiveUser().getEmail();
    var sent = notifyCoauthors(body.authors, f, id, office);

    MailApp.sendEmail({
      to: office,
      replyTo: f.email,
      subject: '[' + JOURNAL + '] New submission ' + id + ': ' + f.title,
      body: 'Reference: ' + id + '\nTitle: ' + f.title + '\nType: ' + f.type +
        '\nCorresponding author: ' + f.name + ' <' + f.email + '>, ' + f.affiliation +
        (f.orcid ? '\nORCID: ' + f.orcid : '') + '\n\nAuthors:\n' + f.authors +
        (sent.missed.length ? '\n\nCo-authors who could not be emailed:\n' + sent.missed.join('\n') : '') +
        '\n\nKeywords: ' + f.keywords + '\n\nAbstract:\n' + f.abstract +
        (f.reviewers ? '\n\nSuggested reviewers:\n' + f.reviewers : '') +
        '\n\nReview PDF (' + (body.pages || '?') + ' pages), as checked by the author:\n' + parts +
        '\n\nFiles: ' + folder.getUrl() + '\n' +
        saved.map(function (s) { return '- ' + SLOTS[s.slot] + ': ' + s.file.getName(); }).join('\n')
    });

    sendToAuthor({
      to: f.email,
      replyTo: office,
      name: SENDER_NAME,
      subject: JOURNAL + ': manuscript received (' + id + ')',
      body: 'Dear ' + f.name + ',\n\nThank you for submitting your manuscript to ' + JOURNAL + '.\n\n' +
        'Reference: ' + id + '\nTitle: ' + f.title + '\nArticle type: ' + f.type + '\n\n' +
        'The editorial office will carry out a technical check and contact you in due course. ' +
        'Please quote ' + id + ' in any correspondence.\n\n' +
        'A copy of the combined review PDF you checked is attached.\n\n' +
        JOURNAL + ' editorial office',
      attachments: [saved.filter(function (s) { return s.slot === 'review'; })[0].file.getBlob()]
    });

    return json({ ok: true, id: id, notified: sent.count });
  } catch (err) {
    try { lock.releaseLock(); } catch (ignore) {}
    console.error(err);
    return json({ ok: false, error: 'The submission could not be saved. Please try again.' });
  }
}

// Email every co-author that the manuscript was submitted. The corresponding author gets their own
// message. A failed email never stops the submission: it is listed in the editorial office's email.
function notifyCoauthors(authors, f, id, office) {
  var done = {}, count = 0, missed = [];
  done[String(f.email).trim().toLowerCase()] = true;
  var quota = MailApp.getRemainingDailyQuota() - 2;   // keep two for the office and the corresponding author
  (Array.isArray(authors) ? authors : []).forEach(function (a) {
    if (!a || a.corresponding) return;
    var to = String(a.email || '').trim(), key = to.toLowerCase();
    var name = String(a.name || '').trim().slice(0, 120);
    if (done[key]) return;
    done[key] = true;
    try {
      if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to)) throw new Error('invalid address');
      if (count >= MAX_AUTHOR_EMAILS || count >= quota) throw new Error('email limit reached');
      sendToAuthor({
        to: to,
        replyTo: office,
        name: SENDER_NAME,
        subject: JOURNAL + ': manuscript submitted with you as an author (' + id + ')',
        body: 'Dear ' + (name || 'author') + ',\n\n' +
          'A manuscript that lists you as an author has been submitted to ' + JOURNAL + '.\n\n' +
          'Reference: ' + id + '\nTitle: ' + f.title + '\nArticle type: ' + f.type +
          '\nCorresponding author: ' + f.name + '\n\n' +
          'You do not need to do anything. The editorial office will write to the corresponding author about the ' +
          'next steps. If you are not an author of this work or did not agree to its submission, please reply to ' +
          'this email and quote ' + id + '.\n\n' +
          JOURNAL + ' editorial office'
      });
      count++;
    } catch (err) {
      console.error(err);
      missed.push('- ' + name + ' <' + to + '>: ' + err.message);
    }
  });
  return { count: count, missed: missed };
}

// Send from the journal's Zoho mailbox. If that fails, send from the script owner's Gmail, so that
// an author always gets the email. m takes the same fields as MailApp.sendEmail.
function sendToAuthor(m) {
  if (zohoConnected()) {
    try {
      zohoSend(m);
      return;
    } catch (err) {
      console.error('Zoho could not send, using Gmail instead: ' + err.message);
    }
  }
  MailApp.sendEmail(m);
}

function zohoConnected() {
  var p = PropertiesService.getScriptProperties();
  return !!(p.getProperty('ZOHO_REFRESH_TOKEN') && p.getProperty('ZOHO_ACCOUNT_ID'));
}

// Run once by hand, after adding the three ZOHO_ script properties (see the top of this file).
function connectZoho() {
  var p = PropertiesService.getScriptProperties();
  var id = String(p.getProperty('ZOHO_CLIENT_ID') || '').trim();
  var secret = String(p.getProperty('ZOHO_CLIENT_SECRET') || '').trim();
  var code = String(p.getProperty('ZOHO_CODE') || '').trim();
  if (!id || !secret) throw new Error('Add ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET in Project Settings > Script properties.');
  if (code) {
    // An account lives in one Zoho region, and only that region knows the client.
    var regions = ['com', 'in', 'eu', 'com.au', 'jp', 'sa', 'ca'], token = null, why = [];
    for (var i = 0; i < regions.length && !token; i++) {
      var region = regions[i] === 'ca' ? 'zohocloud.ca' : 'zoho.' + regions[i];
      try {
        var t = zohoToken(region, { grant_type: 'authorization_code', client_id: id, client_secret: secret, code: code });
        if (!t.refresh_token) throw new Error('no refresh token');
        token = t;
        p.setProperties({ ZOHO_REGION: region, ZOHO_REFRESH_TOKEN: t.refresh_token });
      } catch (err) {
        why.push(region + ': ' + err.message);
      }
    }
    if (!token) throw new Error('Zoho did not accept the code. Generate a new one, update ZOHO_CODE and run this again. ' + why.join('; '));
    p.deleteProperty('ZOHO_CODE');   // it works only once
    p.deleteProperty('ZOHO_ACCOUNT_ID');
    CacheService.getScriptCache().remove('ZOHO_ACCESS');
  } else if (!p.getProperty('ZOHO_REFRESH_TOKEN')) {
    throw new Error('Add ZOHO_CODE in Project Settings > Script properties.');
  }

  var accounts = zohoCall('get', '', null).data || [];
  var match = accounts.filter(function (a) {
    return JSON.stringify([a.primaryEmailAddress, a.emailAddress, a.sendMailDetails]).toLowerCase()
      .indexOf('"' + FROM_EMAIL.toLowerCase() + '"') >= 0;
  })[0];
  if (!match) throw new Error('This Zoho login has no mailbox ' + FROM_EMAIL + '. Sign in to Zoho as that mailbox and generate the code there.');
  p.setProperty('ZOHO_ACCOUNT_ID', String(match.accountId));

  var me = Session.getEffectiveUser().getEmail();
  try {
    zohoSend({
      to: me,
      subject: JOURNAL + ': test email from the journal address',
      body: 'This test was sent by the submission script through Zoho Mail.\n\nIt should show ' + FROM_EMAIL + ' as the sender.',
      attachments: [Utilities.newBlob('Attachment test', 'text/plain', 'test.txt')]
    });
  } catch (err) {
    p.deleteProperty('ZOHO_ACCOUNT_ID');   // leave the form on Gmail
    throw new Error('Connected, but Zoho refused to send: ' + err.message);
  }
  Logger.log('Connected. A test email from ' + FROM_EMAIL + ' is on its way to ' + me + '. Now deploy a new version.');
}

function zohoSend(m) {
  var files = (m.attachments || []).map(function (b) {
    var d = zohoCall('post', '/messages/attachments?isInline=false&fileName=' + encodeURIComponent(b.getName()), b.getBytes()).data;
    if (Array.isArray(d)) d = d[0];
    return { storeName: d.storeName, attachmentPath: d.attachmentPath, attachmentName: d.attachmentName };
  });
  // The quotes are needed because the name has a comma in it.
  var msg = { fromAddress: '"' + SENDER_NAME + '" <' + FROM_EMAIL + '>', toAddress: m.to, subject: m.subject, content: m.body, mailFormat: 'plaintext' };
  if (files.length) msg.attachments = files;
  try {
    zohoCall('post', '/messages', msg);
  } catch (err) {
    if (!(err.http >= 400 && err.http < 500)) throw err;   // it may have been sent: do not repeat it here
    // Zoho does not document a name in this field. If it refuses one, send with the address alone,
    // which shows the display name set in Zoho Mail.
    console.error('Zoho refused the sender name: ' + err.message);
    msg.fromAddress = FROM_EMAIL;
    zohoCall('post', '/messages', msg);
  }
}

// Call the Zoho Mail API. An empty path lists the accounts; an array payload is a file's bytes.
function zohoCall(method, path, payload) {
  var p = PropertiesService.getScriptProperties();
  var url = 'https://mail.' + p.getProperty('ZOHO_REGION') + '/api/accounts' + (path ? '/' + p.getProperty('ZOHO_ACCOUNT_ID') + path : '');
  var opt = {
    method: method,
    headers: { Authorization: 'Zoho-oauthtoken ' + zohoAccess(), Accept: 'application/json' },
    muteHttpExceptions: true
  };
  if (payload) {
    var isFile = Array.isArray(payload);
    opt.contentType = isFile ? 'application/octet-stream' : 'application/json';
    opt.payload = isFile ? payload : JSON.stringify(payload);
  }
  var res = UrlFetchApp.fetch(url, opt), http = res.getResponseCode(), out = {};
  try { out = JSON.parse(res.getContentText()); } catch (ignore) {}
  var status = out.status || {};
  if (http >= 300 || Number(status.code) >= 300 || !out.status) {
    var error = new Error('Zoho Mail answered ' + http + ' ' + (status.description || '') + ' ' +
      ((out.data && (out.data.moreInfo || out.data.errorCode)) || ''));
    error.http = http >= 300 ? http : Number(status.code);
    throw error;
  }
  return out;
}

// An access token lasts an hour. It is reused, because Zoho limits how often one can be made.
function zohoAccess() {
  var cache = CacheService.getScriptCache(), hit = cache.get('ZOHO_ACCESS');
  if (hit) return hit;
  var p = PropertiesService.getScriptProperties();
  var t = zohoToken(p.getProperty('ZOHO_REGION'), {
    grant_type: 'refresh_token',
    client_id: String(p.getProperty('ZOHO_CLIENT_ID') || '').trim(),
    client_secret: String(p.getProperty('ZOHO_CLIENT_SECRET') || '').trim(),
    refresh_token: p.getProperty('ZOHO_REFRESH_TOKEN')
  });
  cache.put('ZOHO_ACCESS', t.access_token, 3000);
  return t.access_token;
}

function zohoToken(region, params) {
  var res = UrlFetchApp.fetch('https://accounts.' + region + '/oauth/v2/token', { method: 'post', payload: params, muteHttpExceptions: true });
  var t = {};
  try { t = JSON.parse(res.getContentText()); } catch (ignore) {}
  if (!t.access_token) throw new Error(t.error || 'answered ' + res.getResponseCode());
  return t;
}

function cleanName(n) {
  return String(n || 'file').replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 120);
}

// Stop a value from being read as a spreadsheet formula.
function safeCell(v) {
  return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v;
}

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
