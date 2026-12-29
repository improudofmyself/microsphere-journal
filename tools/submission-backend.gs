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
// To invite editors automatically and let authors follow their manuscript (see "Editors and status" below):
//  1. Run "step1_setUpEditorsAndSendTest". It adds the tabs "Editors" and "Tracking" to the log, brings in
//     submissions from an older log, and emails test invitations to you alone.
//  2. Deploy a new version, as below. Run step 1 before deploying: it asks for one new permission, and until
//     that is allowed the deployed form cannot work.
//  3. Try the links in the test emails. When you are happy, run "step2_startInvitingEditors". No editor is
//     emailed before that. "pauseInvitingEditors" stops new invitations again.
//
// To typeset accepted papers automatically (see "after acceptance" below):
//  1. Run "connectTypesetting" and copy the key it logs. On GitHub, open the website's repository, then Settings >
//     Secrets and variables > Actions > New repository secret. Name it TYPESET_KEY and paste the key.
//  2. Deploy a new version, as below.
// Editors' addresses belong in the "Editors" tab, never in the public copy of this file.
//
// After editing this script later, use Deploy > Manage deployments > Edit > Version: New version,
// so that the URL stays the same.

var EDITORIAL_EMAIL = 'editor@microspherejournal.org'; // Receives new submissions. Empty: the script owner's address.
var FROM_EMAIL = 'editor@microspherejournal.org';      // Zoho mailbox that emails to authors come from.
var JOURNAL = 'Microsphere';
var SENDER_NAME = 'Editorial Office, ' + JOURNAL;   // Shown as the sender of emails to authors.
var SITE = 'https://microspherejournal.org/';        // Where editor.html and status.html are.
var MAX_BYTES = 32 * 1024 * 1024;    // all decoded files together
var MAX_AUTHOR_EMAILS = 60;          // most co-authors emailed for one submission
// The form no longer asks for a title page. One sent from an older copy of the page is still saved.
var SLOTS = { review: 'Review PDF (merged)', titlepage: 'Title page', cover: 'Cover letter', source: 'Editable source' };

// The board, used once to fill the "Editors" tab. After that, edit the tab. Leave this empty in the public copy.
// Each entry: [name, email, role, invite to handle papers (yes/no), reads the office mailbox (yes/no), institution]
// An editor is not invited when an author's affiliation contains the institution. Separate several with semicolons.
var FIRST_EDITORS = [];

function step1_setUpEditorsAndSendTest() {
  setup();
  var brought = importOldLogs_();
  editorsSheet_();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendDueInvitations') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendDueInvitations').timeBased().everyMinutes(5).create();
  withLock_(function () {
    logRefs_().forEach(function (id) { if (!getRec_(id)) putRec_(id, newRec_(id)); });
  });
  refreshTracking_();
  sendTest_();
  Logger.log(brought.length ? 'Brought in from the older log: ' + brought.join(', ') : 'Nothing new to bring in from an older log.');
  Logger.log('Papers now tracked: ' + (logRefs_().join(', ') || 'none'));
  Logger.log('Three test emails are on their way to ' + Session.getEffectiveUser().getEmail() + '. No editor was emailed.');
  Logger.log('Now deploy a new version (Deploy > Manage deployments > Edit > New version), then open the links in the test emails.');
}

function step2_startInvitingEditors() {
  if (!ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'sendDueInvitations'; })) {
    throw new Error('Run step1_setUpEditorsAndSendTest first.');
  }
  withLock_(function () { var c = config_(); c.invites = true; putRec_('config', c); });
  var waiting = logRefs_().filter(function (id) { var r = getRec_(id); return !r || r.stage === 'submitted'; });
  Logger.log('Invitations are ON. Within 5 to 15 minutes, editors will be invited for: ' + (waiting.join(', ') || 'no paper yet') + '.');
  Logger.log('To stop, run pauseInvitingEditors.');
}

function pauseInvitingEditors() {
  withLock_(function () { var c = config_(); c.invites = false; putRec_('config', c); });
  Logger.log('Invitations are OFF. Links already sent to editors still work.');
}

function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SHEET_ID')) {
    // The property was lost: go back to the log that is already in use instead of starting another.
    var used = findLogs_().filter(function (f) { return SpreadsheetApp.openById(f.getId()).getSheetByName(SYSTEM_TAB); })[0];
    if (used) {
      props.setProperty('SHEET_ID', used.getId());
      var parents = used.getParents();
      if (!props.getProperty('FOLDER_ID') && parents.hasNext()) props.setProperty('FOLDER_ID', parents.next().getId());
    }
  }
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
  // "sender", "version" and "invitations" let the deployed version be checked from outside.
  var on = false;
  try { on = config_().invites; } catch (ignore) {}
  return json({ ok: true, service: JOURNAL + ' submissions', sender: zohoConnected() ? 'journal' : 'google',
    version: 4, invitations: on ? 'on' : 'off' });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var body = JSON.parse(e.postData.contents);
    if (body.action) return json(pageAction_(body));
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
    var n = Math.max(Number(props.getProperty('COUNTER_' + year) || 0), lastNumber_(year)) + 1;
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

    logSheet_().appendRow([
      id, new Date(), f.title, f.type, f.name, f.email, f.affiliation, f.orcid || '', f.authors, f.keywords,
      f.abstract, f.reviewers || '', body.pages || '', parts, folder.getUrl()
    ].map(safeCell));
    memo_ = {};

    // Tracking must never stop a submission: a paper missed here is picked up by the next timed run.
    var statusUrl = '', inviting = false;
    try {
      withLock_(function () { var rec = getRec_(id) || newRec_(id);
        rec.anonymity = String(body.anonymity || '').slice(0, 2000);
        putRec_(id, rec);
        inviting = config_().invites; });
      statusUrl = authorLink_(id);
      refreshTracking_();
    } catch (err) { console.error(err); }

    var office = officeEmail_();
    var sent = notifyCoauthors(body.authors, f, id, office, statusUrl);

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
        '\n\nEditors: ' + (inviting ? 'invitations go out automatically within a few minutes.' : 'automatic invitations are off, so nobody has been invited.') +
        (body.anonymity ? '\n\nAnonymity check: ' + String(body.anonymity).slice(0, 2000) : '') +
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
        (statusUrl ? 'Check the status of your manuscript at any time with this private link:\n' + statusUrl + '\n\n' : '') +
        'A copy of the combined review PDF you checked is attached.\n\n' +
        JOURNAL + ' editorial office',
      attachments: [saved.filter(function (s) { return s.slot === 'review'; })[0].file.getBlob()]
    });

    return json({ ok: true, id: id, notified: sent.count, status: !!statusUrl });
  } catch (err) {
    try { lock.releaseLock(); } catch (ignore) {}
    console.error(err);
    try {     // at most one email an hour
      var cache = CacheService.getScriptCache();
      if (!cache.get('FAILED')) {
        cache.put('FAILED', '1', 3600);
        tellOwner_('A submission could not be saved', 'An author tried to submit a manuscript and it could not be saved. They were asked to try again.\n\n' +
          'Error: ' + err.message + '\n\nIf the Google storage is full, free some space at https://one.google.com/storage. Otherwise, show this email to Claude.');
      }
    } catch (ignore) {}
    return json({ ok: false, error: 'The submission could not be saved. Please try again.' });
  }
}

// Email every co-author that the manuscript was submitted. The corresponding author gets their own
// message. A failed email never stops the submission: it is listed in the editorial office's email.
function notifyCoauthors(authors, f, id, office, statusUrl) {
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
          (statusUrl ? 'Check its status at any time with this private link for the authors:\n' + statusUrl + '\n\n' : '') +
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
  var msg = { fromAddress: '"' + SENDER_NAME + '" <' + FROM_EMAIL + '>', toAddress: m.to, subject: m.subject,
    content: m.htmlBody || m.body, mailFormat: m.htmlBody ? 'html' : 'plaintext' };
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

/* ---------- Editors and status ----------
   Each paper has one record (JSON) in a hidden tab of the log. The "Tracking" tab is a readable copy of it.
   Every editor gets a private link; the first to accept becomes the handling editor, and that same link then
   opens the paper's files, reviewers and decisions. Stages move by themselves when a reviewer agrees, when the
   last report arrives and when the authors upload a revision; the editor only chooses reviewers and decides.
   Pages: editor.html, review.html and status.html on the website, which call doPost. */

var SYSTEM_TAB = '_system (do not edit)';
var TEST_ID = 'MS-TEST';
var DAYS_TO_ANSWER = 5;      // then one reminder; the same number as on reviewers.html
var DAYS_TO_REVIEW = [14, 10];   // first round, later rounds
var DAYS_IDLE = 7;           // then the handling editor is reminded, up to three times for each stage
var DAYS_TO_REVISE = 30;     // then the author is reminded once
var DAYS_TO_PROOF = 5;       // to check a proof; then the author is reminded, and after as long again the office is told
var INVITES_PER_RUN = 8;     // Zoho allows 30 API calls a minute and does not support bursts

// author: what the authors see. letter: the editor must write a message, which is emailed to the author.
var STAGES = {
  submitted: { label: 'Submitted', author: 'The manuscript has been received and is being assigned to an editor.' },
  editor: { label: 'With editor', author: 'An editor is handling the manuscript and is assessing it.' },
  review: { label: 'Under review', author: 'The manuscript is with peer reviewers.' },
  deciding: { label: 'Reviews received', author: 'The reviews are in and the editor is preparing a decision.' },
  revision: { label: 'Revision requested', author: 'The editor has asked for a revised manuscript. The details were emailed to the corresponding author.', letter: true },
  revised: { label: 'Revised manuscript with editor', author: 'The revised manuscript has been received and is being assessed.' },
  accepted: { label: 'Accepted', author: 'The manuscript has been accepted. Please upload the final Word file below, so that it can be typeset.', letter: true },
  typesetting: { label: 'Being typeset', author: 'The final file has been received and the article is being typeset. The corresponding author gets an email when the proof is ready.' },
  proof: { label: 'Proof with authors', author: 'The proof is ready. Please check it and approve it, or list your corrections, below.' },
  corrections: { label: 'Corrections being made', author: 'Your corrections have been received. A new proof will follow.' },
  approved: { label: 'Proof approved', author: 'The proof has been approved and the article is waiting to be published.' },
  published: { label: 'Published', author: 'The article has been published.' },
  rejected: { label: 'Not accepted', author: 'The manuscript was not accepted. The details were emailed to the corresponding author.', letter: true },
  withdrawn: { label: 'Withdrawn', author: 'The manuscript has been withdrawn.' }
};

// The stages an editor can set by hand. "submitted" and "revised" only happen by themselves.
var CHOICES = ['editor', 'review', 'deciding', 'revision', 'accepted', 'rejected', 'withdrawn'];

// After acceptance these happen by themselves or on produce.html, never by the editor's hand.
var PRODUCTION = ['typesetting', 'proof', 'corrections', 'approved', 'published'];

function officeEmail_() { return EDITORIAL_EMAIL || Session.getEffectiveUser().getEmail(); }

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var out = fn();
    SpreadsheetApp.flush();     // the next holder of the lock must read what was just written
    return out;
  } finally { lock.releaseLock(); }
}

/* ----- storage ----- */

// Kept for one run only, to avoid reading the same tab again and again. Records are always read fresh.
var memo_ = {};

function log_() {
  return memo_.log || (memo_.log = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID')));
}

function systemSheet_() {
  var ss = log_(), sh = ss.getSheetByName(SYSTEM_TAB);
  if (!sh) {
    sh = ss.insertSheet(SYSTEM_TAB, ss.getNumSheets());
    sh.appendRow(['config', JSON.stringify({ secret: Utilities.getUuid() + Utilities.getUuid(), invites: false })]);
    sh.hideSheet();
  }
  return sh;
}

function allRecs_() {
  var out = {};
  systemSheet_().getDataRange().getValues().forEach(function (r) { if (/^MS-/.test(r[0])) out[r[0]] = JSON.parse(r[1]); });
  return out;
}

function getRec_(key) {
  var rows = systemSheet_().getDataRange().getValues();
  for (var i = 0; i < rows.length; i++) if (rows[i][0] === key) return JSON.parse(rows[i][1]);
  return null;
}

function putRec_(key, rec) {
  var sh = systemSheet_(), rows = sh.getDataRange().getValues();
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][0] === key) { sh.getRange(i + 1, 2).setValue(JSON.stringify(rec)); return; }
  }
  sh.appendRow([key, JSON.stringify(rec)]);
}

function config_() { return getRec_('config'); }

// reviewers: { key, round, name, email, sent, response: '' | 'accepted' | 'declined', due, reported, reminded }
// A report is long, so it has its own row, with the key report|<paper>|<reviewer key>.
// invited: one entry per editor: { key, name, email, sent, response: '' | 'accepted' | 'declined' | 'withdrew' }
function newRec_(id) {
  var p = paper_(id), now = (p && p.received instanceof Date ? p.received : new Date()).toISOString();
  return { id: id, stage: 'submitted', since: now, handler: '', round: 1, invited: [], reviewers: [], history: [{ stage: 'submitted', at: now }] };
}

// The submissions tab, wherever it has been dragged to.
function logSheet_() {
  var all = log_().getSheets();
  return all.filter(function (s) { return s.getLastColumn() > 9 && s.getRange(1, 1).getValue() === 'Reference'; })[0] || all[0];
}

function logRows_() { return memo_.rows || (memo_.rows = logSheet_().getDataRange().getValues()); }

function logRefs_() {
  return logRows_().map(function (r) { return String(r[0]); }).filter(function (v) { return /^MS-\d{4}-\d{4}$/.test(v); });
}

function lastNumber_(year) {
  return logRefs_().reduce(function (max, id) {
    return id.indexOf('MS-' + year + '-') === 0 ? Math.max(max, Number(id.slice(-4))) : max;
  }, 0);
}

function paper_(id, rec) {
  if (rec && rec.demo) return rec.demo;
  var rows = logRows_(), head = rows[0], at = {};
  head.forEach(function (h, i) { at[h] = i; });
  for (var i = 1; i < rows.length; i++) {
    if (rows[i][0] !== id) continue;
    var get = function (h) { return at[h] === undefined ? '' : rows[i][at[h]]; };
    return { title: String(get('Title')), type: String(get('Article type')), name: String(get('Corresponding author')),
      email: String(get('Email')).trim(), affiliation: String(get('Affiliation')), authors: String(get('Authors')),
      keywords: String(get('Keywords')), abstract: String(get('Abstract')), reviewers: String(get('Suggested reviewers')),
      folder: String(get('Folder')), received: get('Received') };
  }
  return null;
}

// Other logs with the same name that this account owns, newest first.
function findLogs_() {
  var me = Session.getEffectiveUser().getEmail().toLowerCase(), out = [];
  var files = DriveApp.getFilesByName(JOURNAL + ' submissions log');
  while (files.hasNext()) {
    var f = files.next(), owner = f.getOwner();
    if (!f.isTrashed() && f.getMimeType() === MimeType.GOOGLE_SHEETS && owner && owner.getEmail().toLowerCase() === me) out.push(f);
  }
  return out.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
}

// Copy the rows of older logs into the current one. The files stay where they are; the row links to them.
function importOldLogs_() {
  var current = PropertiesService.getScriptProperties().getProperty('SHEET_ID'), brought = [];
  findLogs_().forEach(function (f) {
    if (f.getId() === current) return;
    var rows = SpreadsheetApp.openById(f.getId()).getSheets()[0].getDataRange().getValues(), old = rows[0];
    withLock_(function () {
      var sheet = logSheet_(), head = sheet.getDataRange().getValues()[0], have = logRefs_();
      rows.slice(1).forEach(function (r) {
        var id = String(r[0]);
        if (!/^MS-\d{4}-\d{4}$/.test(id)) return;
        if (have.indexOf(id) >= 0) {
          var p = paper_(id), t = String(r[old.indexOf('Title')]);
          if (p.title !== t) Logger.log('NOT brought in, because ' + id + ' is already used by another paper: "' + t + '". Tell Claude.');
          return;
        }
        sheet.appendRow(head.map(function (h) { var i = old.indexOf(h); return i < 0 ? '' : safeCell(r[i]); }));
        memo_ = {};
        have.push(id);
        brought.push(id);
      });
    });
  });
  return brought;
}

/* ----- editors ----- */

function editorsSheet_() {
  var ss = log_(), sh = ss.getSheetByName('Editors');
  if (!sh) {
    sh = ss.insertSheet('Editors', 1);
    sh.appendRow(['Name', 'Email', 'Role', 'Invite', 'Reads office mail', 'Institution']);
    FIRST_EDITORS.forEach(function (e) { sh.appendRow(e.map(safeCell)); });
    sh.getRange(1, 1, 1, 6).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function editors_() {
  var yes = function (v) { return /^(y|yes|true)$/i.test(String(v).trim()); };
  return memo_.editors || (memo_.editors = editorsSheet_().getDataRange().getValues().slice(1).map(function (r) {
    return { name: String(r[0]).trim(), email: String(r[1]).trim(), role: String(r[2]).trim(), invite: yes(r[3]), office: yes(r[4]),
      places: String(r[5] || '').split(';').map(plain_).filter(String) };
  }).filter(function (e) { return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(e.email); }));
}

function emailKey_(v) { return String(v || '').trim().toLowerCase(); }

// First and last name only, so that "Dr. Nitish Kumar Mahato" and "Nitish Mahato" match.
function nameKey_(v) {
  var w = String(v || '').toLowerCase().replace(/\b(dr|prof|professor|mr|ms|mrs)\b\.?/g, ' ').replace(/[^\p{L}\p{M}\s]/gu, ' ').trim().split(/\s+/);
  return w[0] ? w[0] + ' ' + w[w.length - 1] : '';
}

function authorsOf_(p) {
  var list = [{ name: p.name, email: emailKey_(p.email) }];
  p.authors.split('\n').forEach(function (line) {
    var m = /[^\s,;:<>()]+@[^\s,;:<>()]+/.exec(line);
    var name = line.replace(/^\s*\d+\.\s*/, '').split(',')[0].replace(/\(corresponding author\)/, '');
    if (name.trim() || m) list.push({ name: name.trim(), email: m ? emailKey_(m[0]) : '' });
  });
  return list;
}

// The email or the name is enough: an editor may have submitted with another address.
function isAuthor_(p, person) {
  return authorsOf_(p).some(function (a) {
    return (a.email && a.email === emailKey_(person.email)) || (a.name && nameKey_(a.name) === nameKey_(person.name));
  });
}

function plain_(v) { return String(v || '').toLowerCase().replace(/[^\p{L}\p{M}\d]+/gu, ' ').trim(); }

// Also true for an editor from the same institution as an author. Other conflicts are asked about on editor.html.
function conflicted_(p, e) {
  var where = ' ' + plain_(p.affiliation + ' ' + p.authors) + ' ';
  return isAuthor_(p, e) || e.places.some(function (x) { return where.indexOf(' ' + x + ' ') >= 0; });
}

// The authors' own page checks a revised manuscript for these before it is sent.
function authorsForCheck_(p) {
  return [{ name: p.name, email: p.email, affiliation: p.affiliation }].concat(p.authors.split('\n').map(function (line) {
    var m = /^\s*\d+\.\s*(.*?)(?: \(corresponding author\))?, ([^\s,;:<>()]+@[^\s,;:<>()]+): (.*)$/.exec(line);
    return m ? { name: m[1], email: m[2], affiliation: m[3] } : null;
  }).filter(Boolean));
}

// If someone who reads the office mailbox is an author, the office must not learn who handles the paper.
// Its notices then go to the Editor-in-Chief, or else a managing editor, who is not an author.
function contact_(p) {
  var all = editors_(), conflict = all.some(function (e) { return e.office && isAuthor_(p, e); });
  if (!conflict) return { conflict: false, email: officeEmail_(), name: 'the editorial office' };
  var free = all.filter(function (e) { return !e.office && !conflicted_(p, e); });
  var pick = free.filter(function (e) { return /chief/i.test(e.role); })[0] || free.filter(function (e) { return /managing/i.test(e.role); })[0];
  return { conflict: true, email: pick ? pick.email : '', name: pick ? pick.name : '' };
}

/* ----- links ----- */

function token_(id, who) {
  var sig = Utilities.computeHmacSha256Signature(id + '|' + who, config_().secret);
  return Utilities.base64EncodeWebSafe(sig).replace(/=+$/, '');
}
// The private part follows a #, so it is not sent to the web server or kept in its logs.
function editorLink_(id, key) { return SITE + 'editor.html#' + id + '.' + token_(id, 'editor|' + key); }
function reviewLink_(id, key) { return SITE + 'review.html#' + id + '.' + token_(id, 'reviewer|' + key); }
function officeLink_(id) { return SITE + 'produce.html#' + id + '.' + token_(id, 'office'); }
function authorLink_(id) { return SITE + 'status.html#' + id + '.' + token_(id, 'authors'); }

/* ----- invitations ----- */

// Runs every five minutes. Does nothing until step2_startInvitingEditors has been run.
function sendDueInvitations() {
  try { weeklyStorageCheck_(); } catch (err) { console.error(err); }
  try { chaseProofs_(); } catch (err) { console.error(err); }
  if (!config_().invites) return;
  sendReminders_();
  chaseStalled_();
  var left = INVITES_PER_RUN, recs = allRecs_();
  logRefs_().forEach(function (id) {
    if (recs[id] && recs[id].stage !== 'submitted') return;
    var p = paper_(id), con = contact_(p), nobody = false;
    withLock_(function () {
      var rec = getRec_(id) || newRec_(id);
      if (rec.stage !== 'submitted') return;
      editors_().forEach(function (e) {
        var key = emailKey_(e.email);
        if (e.invite && !conflicted_(p, e) && !rec.invited.some(function (i) { return i.key === key; })) {
          rec.invited.push({ key: key, name: e.name, email: e.email, sent: '', response: '' });
        }
      });
      nobody = closeIfNobodyLeft_(rec);
      putRec_(id, rec);
    });
    if (nobody) tellNobodyLeft_(id, p, con);

    while (left > 0) {
      var next = withLock_(function () {   // claim one invitation; stop as soon as someone accepts
        var rec = getRec_(id);
        if (rec.stage !== 'submitted') return null;
        var inv = rec.invited.filter(function (i) { return !i.sent && !i.response && (i.failed || 0) < 3; })[0];
        if (!inv) return null;
        inv.sent = new Date().toISOString();
        putRec_(id, rec);
        return inv;
      });
      if (!next) break;
      try {
        sendToAuthor(invitation_(id, p, next, con));
      } catch (err) {
        console.error(err);
        withLock_(function () {
          var rec = getRec_(id);
          rec.invited.forEach(function (i) { if (i.key === next.key) { i.sent = ''; i.failed = (i.failed || 0) + 1; } });
          putRec_(id, rec);
        });
      }
      left--;
      Utilities.sleep(3000);
    }
  });
  refreshTracking_();
}

// Run this by hand to see how full the Google storage is.
function checkStorage() {
  var used = DriveApp.getStorageUsed(), limit = DriveApp.getStorageLimit(), gb = function (n) { return (n / 1073741824).toFixed(1) + ' GB'; };
  if (!(limit > 0)) { Logger.log('This account has no storage limit.'); return { percent: 0, text: '' }; }
  var percent = Math.floor(100 * used / limit), text = percent + '% full (' + gb(used) + ' of ' + gb(limit) + ')';
  Logger.log('Google storage is ' + text + '. Compare with https://one.google.com/storage');
  return { percent: percent, text: text };
}

// Emails once at 80% and once at 95%. If space is freed and it fills up again, it emails again.
function weeklyStorageCheck_() {
  var c = config_();
  if (c.storageAt && !olderThan_(c.storageAt, 7)) return;
  var s = checkStorage(), level = s.percent >= 95 ? 95 : s.percent >= 80 ? 80 : 0, before = c.storageLevel || 0;
  // Gmail stops receiving when the storage is full, so the journal's own mailbox gets the warning too.
  if (level > before) tellOwner_('Google storage is ' + s.percent + '% full', 'The Google storage that holds the submissions is ' + s.text + '.\n\n' +
    'If it fills up, new submissions can fail to save. Please free some space or buy more at https://one.google.com/storage\n\n' +
    'Do not delete anything from the "' + JOURNAL + ' submissions" folders.');
  withLock_(function () { c = config_(); c.storageAt = new Date().toISOString(); c.storageLevel = level; putRec_('config', c); });
}

function tellOwner_(subject, text) {
  var me = Session.getEffectiveUser().getEmail(), office = officeEmail_();
  MailApp.sendEmail({ to: me === office ? me : me + ',' + office, name: SENDER_NAME, subject: '[' + JOURNAL + '] ' + subject, body: text });
}

function olderThan_(iso, days) { return !!iso && Date.now() - new Date(iso).getTime() > days * 86400000; }

// One reminder each: to editors and reviewers who have not answered, and to reviewers whose report is late.
function sendReminders_() {
  var left = INVITES_PER_RUN, recs = allRecs_();
  logRefs_().forEach(function (id) {
    var rec = recs[id];
    if (!rec || !left || ['submitted', 'editor', 'review', 'revised'].indexOf(rec.stage) < 0) return;
    var p = paper_(id), con = contact_(p), due = [];
    withLock_(function () {
      rec = getRec_(id);
      if (rec.stage === 'submitted') rec.invited.forEach(function (i) {
        if (due.length < left && !i.response && !i.reminded && olderThan_(i.sent, DAYS_TO_ANSWER)) { i.reminded = true; due.push(invitation_(id, p, i, con, true)); }
      });
      if (!con.conflict && ['editor', 'review', 'revised'].indexOf(rec.stage) >= 0) rec.reviewers.forEach(function (r) {
        if (due.length >= left || r.round !== rec.round || r.reported) return;
        if (!r.response && !r.reminded && olderThan_(r.sent, DAYS_TO_ANSWER)) { r.reminded = true; due.push(reviewMail_(id, p, r, rec, 'reminder')); }
        if (r.response === 'accepted' && !r.late && olderThan_(r.due, 0)) { r.late = true; due.push(reviewMail_(id, p, r, rec, 'late')); }
      });
      if (due.length) putRec_(id, rec);
    });
    left -= due.length;
    due.forEach(function (m) {
      try { sendToAuthor(m); } catch (err) { console.error(err); }
      Utilities.sleep(3000);
    });
  });
}

// So that no paper waits unnoticed: tells the handling editor when it is their turn or a reviewer has gone
// quiet, the author when a revision is still open, and the office when no editor has answered.
function chaseStalled_() {
  var recs = allRecs_(), left = 5;
  logRefs_().forEach(function (id) {
    if (!left || !recs[id] || ['accepted', 'rejected', 'withdrawn'].concat(PRODUCTION).indexOf(recs[id].stage) >= 0) return;
    var p = paper_(id), rec, news = [], office = false, author = false;
    withLock_(function () {
      rec = getRec_(id);
      var now = rec.reviewers.filter(function (r) { return r.round === rec.round; }), chase = rec.chase || {};
      if (chase.since !== rec.since) chase = { since: rec.since, count: 0, at: rec.since };
      if (rec.stage === 'submitted') {
        office = !chase.count && rec.invited.some(function (i) { return i.sent; }) && olderThan_(rec.since, 2 * DAYS_TO_ANSWER) &&
          rec.invited.every(function (i) { return i.response || olderThan_(i.sent, 2 * DAYS_TO_ANSWER); });
        if (office) chase.count = 1;
      } else if (rec.stage === 'revision') {
        author = !chase.count && olderThan_(rec.since, DAYS_TO_REVISE);
        if (author) chase.count = 1;
      } else {
        now.forEach(function (r) {
          if (r.told || r.reported || r.response === 'declined') return;
          if (!r.response && olderThan_(r.sent, 2 * DAYS_TO_ANSWER)) { r.told = true; news.push(r.name + ' has not answered the invitation to review. You may want to invite someone else.'); }
          if (r.response === 'accepted' && olderThan_(r.due, DAYS_IDLE)) { r.told = true; news.push('The review by ' + r.name + ' is more than a week late. You may want to invite someone else, or decide with the reviews you have.'); }
        });
        // It is the editor's turn when no reviewer is still expected to answer or report.
        var waiting = now.some(function (r) { return r.response !== 'declined' && !r.reported && !r.told; });
        if (!waiting && !news.length && chase.count < 3 && olderThan_(chase.at, DAYS_IDLE)) {
          chase.count++;
          chase.at = new Date().toISOString();
          news.push(rec.stage === 'deciding' ? 'The reviews are in and the authors are waiting for your decision.'
            : 'The paper is waiting for you. Please invite reviewers or send a decision. If you can no longer handle it, you can step down on the same page.');
        }
      }
      if (office || author || news.length) { rec.chase = chase; putRec_(id, rec); }
    });
    if (!office && !author && !news.length) return;
    left--;
    try {
      if (news.length) tellHandler_(id, rec, p, news.join('\n\n'));
      if (author) sendToAuthor(letter_({ to: p.email, replyTo: officeEmail_(), subject: JOURNAL + ': your revised manuscript ' + id,
        paras: ['Dear ' + p.name + ',', 'We have not yet received the revised version of your manuscript. Please upload it on the status page when it is ready, or reply to this email if you need more time or wish to withdraw it.', 'Reference: ' + id + '\nTitle: ' + p.title],
        button: ['Upload the revision', authorLink_(id)] }));
      if (office) {
        var con = contact_(p);
        if (con.email) sendToAuthor({ to: con.email, replyTo: con.email, name: SENDER_NAME, subject: '[' + JOURNAL + '] No editor has accepted ' + id,
          body: 'No editor has accepted ' + id + ' in ' + 2 * DAYS_TO_ANSWER + ' days, although they were reminded.\n\nTitle: ' + p.title +
            '\n\nPlease ask an editor directly. They can still accept with the link in their invitation.' });
      }
    } catch (err) { console.error(err); }
    Utilities.sleep(3000);
  });
}

// True once, when every invited editor has declined or stepped down.
function closeIfNobodyLeft_(rec) {
  var open = rec.invited.some(function (i) { return !i.response && (i.failed || 0) < 3; });
  if (open) { rec.nobody = false; return false; }
  if (rec.nobody) return false;
  rec.nobody = true;
  return true;
}

function tellNobodyLeft_(id, p, con) {
  if (!con.email) return;
  sendToAuthor({ to: con.email, replyTo: con.email, name: SENDER_NAME,
    subject: '[' + JOURNAL + '] No editor available for ' + id,
    body: 'Every invited editor has declined ' + id + ', or no editor could be invited.\n\nTitle: ' + p.title +
      '\n\nThe manuscript has no handling editor. Please ask an editor directly. An editor who declined can still accept with the link in their invitation.' });
}

function invitation_(id, p, inv, con, again) {
  var url = editorLink_(id, inv.key), demo = id === TEST_ID;
  return letter_({
    to: inv.email,
    replyTo: con.email || officeEmail_(),
    subject: (demo ? '[TEST, ' + inv.name + '] ' : '') + JOURNAL + ': ' + (again ? 'reminder, ' : '') + 'invitation to handle manuscript ' + id,
    paras: ['Dear ' + inv.name + ',',
      'A new manuscript has been submitted to ' + JOURNAL + '. Would you agree to act as its handling editor?',
      'Reference: ' + id + '\nTitle: ' + p.title + '\nArticle type: ' + p.type + '\nKeywords: ' + p.keywords,
      'Abstract\n' + p.abstract],
    button: ['Accept or decline', url],
    after: ['This invitation has gone to several editors. The first to accept will handle the manuscript, and it then stops being available to the others.',
      'The link is personal to you. Please do not forward it, and please treat the manuscript as confidential.',
      con.conflict ? 'A member of the editorial office is an author of this manuscript. Please do not write to the office about it' +
        (con.name ? '; reply to this email to reach ' + con.name + ' instead.' : '.') : '']
  });
}

function esc_(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// An email in plain text and HTML, with one button.
function letter_(m) {
  var after = (m.after || []).filter(String), html = function (t) {
    return '<p style="margin:0 0 16px">' + esc_(t).replace(/\n/g, '<br>') + '</p>';
  };
  return {
    to: m.to, replyTo: m.replyTo, name: SENDER_NAME, subject: m.subject,
    body: m.paras.concat([m.button[0] + ':\n' + m.button[1]], after, [JOURNAL + ' editorial office']).join('\n\n'),
    htmlBody: '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#12272a;max-width:620px">' +
      m.paras.map(html).join('') +
      '<p style="margin:24px 0"><a href="' + esc_(m.button[1]) + '" style="display:inline-block;background:#0b4a52;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:6px">' + esc_(m.button[0]) + '</a></p>' +
      '<p style="margin:0 0 16px;font-size:13px;color:#4b6266">If the button does not work, copy this whole address into your browser:<br>' + esc_(m.button[1]) + '</p>' +
      after.map(html).join('') + html(JOURNAL + ' editorial office') + '</div>'
  };
}

/* ----- requests from editor.html and status.html ----- */

function pageAction_(b) {
  try {
    if (b.action === 'statuslink') return sendStatusLink_(b);
    var id = String(b.id || ''), rec = getRec_(/^MS-(\d{4}-\d{4}|TEST)$/.test(id) ? id : '-');
    var p = rec && paper_(id, rec);
    if (/^job/.test(b.action)) return worker_(b);
    if (/^(final|proof)/.test(b.action)) return authorProof_(id, rec, p, b);
    if (/^produce/.test(b.action)) return office_(id, rec, p, b);
    if (/^review/.test(b.action)) return reviewerAction_(id, rec, p, b);
    if (b.action === 'revise') return revise_(id, rec, p, b);
    if (b.action === 'status') {
      if (!p || !same_(b.token, token_(id, 'authors'))) return { ok: false, code: 'link', error: 'This link is not valid.' };
      return { ok: true, id: id, title: p.title, stage: rec.stage, label: STAGES[rec.stage].label, text: STAGES[rec.stage].author,
        since: rec.since, history: authorHistory_(rec), revise: rec.stage === 'revision', production: productionForAuthor_(id, rec, p),
        authors: rec.stage === 'revision' ? authorsForCheck_(p) : undefined };
    }
    var inv = p && rec.invited.filter(function (i) { return same_(b.token, token_(id, 'editor|' + i.key)); })[0];
    if (!inv) return { ok: false, code: 'link', error: 'This link is not valid.' };
    if (b.action === 'editor') return editorView_(id, rec, p, inv);
    if (b.action === 'respond') return respond_(id, p, inv.key, b);
    if (b.action === 'stage') return setStage_(id, p, inv.key, b);
    if (b.action === 'invite') return inviteReviewer_(id, p, inv.key, b);
    if (b.action === 'stepdown') return stepDown_(id, p, inv.key);
    if (b.action === 'file') return sendFile_(rec, p, inv, b);
    return { ok: false, error: 'Unknown request.' };
  } catch (err) {
    console.error(err);
    return { ok: false, error: 'Something went wrong. Please try again.' };
  }
}

function same_(a, b) {
  a = String(a || '');
  if (a.length !== b.length) return false;
  for (var d = 0, i = 0; i < b.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Leave out changes of editor, which authors are not told about.
function authorHistory_(rec) {
  var out = [];
  rec.history.forEach(function (h) {
    if (out.length && (h.stage === 'submitted' || out[out.length - 1].stage === h.stage)) return;
    out.push({ stage: h.stage, label: STAGES[h.stage].label, at: h.at });
  });
  return out;
}

// The answer is the same whether or not the reference and email match. Reviewers know the reference, so a
// different answer would tell them who the authors are.
function sendStatusLink_(b) {
  var id = String(b.id || '').trim().toUpperCase(), email = emailKey_(b.email), sent = false;
  if (!/^MS-(\d{4}-\d{4}|TEST)$/.test(id) || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
    return { ok: false, error: 'Enter a reference such as MS-2026-0012 and the email address of an author.' };
  }
  var cache = CacheService.getScriptCache(), key = 'link|' + id + '|' + email, tries = Number(cache.get(key) || 0);
  if (tries < 3) {
    var rec = getRec_(id), p = rec && paper_(id, rec);
    if (p && authorsOf_(p).some(function (a) { return a.email === email; })) {
      cache.put(key, String(tries + 1), 21600);
      sent = true;
      try { sendToAuthor(statusMail_(id, p, email)); } catch (err) { console.error(err); }
    }
  }
  if (!sent) Utilities.sleep(1200 + Math.floor(Math.random() * 1800));   // about as long as sending takes
  return { ok: true };
}

function statusMail_(id, p, to) {
  return letter_({ to: to, replyTo: officeEmail_(), subject: (id === TEST_ID ? '[TEST, author] ' : '') + JOURNAL + ': status of manuscript ' + id,
    paras: ['Dear author,', 'Use the button below to see the current status of your manuscript. The link always shows the latest stage, so you can keep it.',
      'Reference: ' + id + '\nTitle: ' + p.title],
    button: ['See the status', authorLink_(id)],
    after: ['The link is private to the authors. If you did not ask for it, you can ignore this email.'] });
}

function editorView_(id, rec, p, inv) {
  var mine = rec.handler === inv.key, con = rec.demo ? { conflict: false, name: 'the editorial office' } : contact_(p);
  var out = { ok: true, id: id, editor: inv.name, conflict: con.conflict, contact: con.name, contactEmail: con.conflict ? con.email : officeEmail_() };
  if (!mine && rec.stage !== 'submitted') { out.state = 'taken'; return out; }   // nothing more about the paper
  if (!mine && inv.response === 'withdrew') { out.state = 'withdrew'; return out; }
  out.state = mine ? 'mine' : (inv.response === 'declined' ? 'declined' : 'open');
  ['title', 'type', 'keywords', 'abstract', 'authors'].forEach(function (k) { out[k] = p[k]; });
  if (mine) {
    out.stage = rec.stage;
    out.since = rec.since;
    out.reviewers = p.reviewers;
    out.author = { name: p.name, email: p.email };
    out.stages = CHOICES.map(function (k) {
      return { key: k, label: STAGES[k].label, letter: !!STAGES[k].letter };
    });
    out.history = rec.history.map(function (h) { return { label: STAGES[h.stage].label, at: h.at }; });
    out.round = rec.round;
    out.anonymity = rec.anonymity || '';
    out.reviewCount = reviewCount_(rec);
    out.reviews = rec.reviewers.map(function (r) {
      var rep = r.reported ? getRec_('report|' + id + '|' + r.key) : null;
      return { name: r.name, email: r.email, round: r.round, response: r.response, sent: r.sent, due: r.due, reported: r.reported, report: rep,
        message: con.conflict && !r.response ? reviewMail_(id, p, r, rec).body : '' };
    });
    out.files = paperFiles_(p).map(function (f) { return { id: f.getId(), name: f.getName(), size: f.getSize() }; });
  }
  return out;
}

function respond_(id, p, key, b) {
  var nobody = false, accepted = false;
  if (b.answer === 'accept' && b.noConflict !== true) return { ok: false, error: 'Please confirm that you have no conflict of interest.' };
  if (b.answer !== 'accept' && b.answer !== 'decline') return { ok: false, error: 'Unknown answer.' };
  var view = withLock_(function () {     // one at a time, so two editors cannot both accept
    var rec = getRec_(id), inv = rec.invited.filter(function (i) { return i.key === key; })[0];
    if (rec.stage === 'submitted' && !rec.handler && inv.response !== 'withdrew') {
      if (b.answer === 'accept') {
        inv.response = 'accepted';
        rec.handler = key;
        // After a change of editor, reviewers may already be at work.
        move_(rec, rec.reviewers.some(function (r) { return r.round === rec.round && r.response === 'accepted'; }) ? 'review' : 'editor');
        accepted = true;
      } else {
        inv.response = 'declined';
        nobody = closeIfNobodyLeft_(rec);
      }
      putRec_(id, rec);
    }
    return { rec: rec, inv: inv };
  });
  if (!view.rec.demo) afterwards_(function () {
    var con = contact_(p);
    if (nobody) tellNobodyLeft_(id, p, con);
    if (accepted && con.email) {
      // Everything sent is kept in the shared mailbox, so a conflicted paper's editor is not named here.
      sendToAuthor({ to: con.email, replyTo: con.email, name: SENDER_NAME, subject: '[' + JOURNAL + '] An editor has accepted ' + id,
        body: (con.conflict ? 'An editor has agreed to handle ' + id + '. The name is left out because a member of the editorial office is an author.'
          : view.inv.name + ' has agreed to handle ' + id + '.') + '\n\nTitle: ' + p.title });
    }
  });
  return editorView_(id, view.rec, p, view.inv);
}

// Notices and the readable copy must not turn a saved answer into an error.
function afterwards_(fn) {
  try { fn(); } catch (err) { console.error(err); }
  try { refreshTracking_(); } catch (err) { console.error(err); }
}

function move_(rec, stage) {
  rec.stage = stage;
  rec.since = new Date().toISOString();
  rec.history.push({ stage: stage, at: rec.since });
}

function setStage_(id, p, key, b) {
  var stage = Object.prototype.hasOwnProperty.call(STAGES, b.stage) && CHOICES.indexOf(b.stage) >= 0 ? STAGES[b.stage] : null;
  var text = String(b.letter || '').trim();
  if (!stage) return { ok: false, error: 'Choose a stage.' };
  if (stage.letter && text.length < 20) return { ok: false, error: 'Write the message to the author first.' };
  if (text.length > 80000) return { ok: false, error: 'The message is too long.' };
  var view = withLock_(function () {
    var rec = getRec_(id), inv = rec.invited.filter(function (i) { return i.key === key; })[0];
    if (rec.handler === key) {
      if (b.from !== rec.stage) return { stale: true };     // a second click, or a page left open
      if (PRODUCTION.indexOf(rec.stage) >= 0) return { made: true };
      if (b.stage === 'accepted' && reviewCount_(rec) < 2) return { few: true };
      if (stage.letter) sendToAuthor(decision_(id, p, stage, text));   // if it cannot be sent, the stage stays
      move_(rec, b.stage);
      putRec_(id, rec);
    }
    return { rec: rec, inv: inv };
  });
  if (view.made) return { ok: false, error: 'This manuscript is already being prepared for publication. Write to the editorial office to change its stage.' };
  if (view.few) return { ok: false, error: 'A manuscript needs reviews from at least two reviewers before it can be accepted.' };
  if (view.stale) return { ok: false, error: 'The stage has changed since this page was opened. Reload the page and try again.' };
  if (!view.rec.demo) afterwards_(function () {
    if (view.rec.handler !== key || view.rec.stage !== 'accepted') return;
    var con = contact_(p);
    if (con.email) sendToAuthor({ to: con.email, replyTo: con.email, name: SENDER_NAME, subject: '[' + JOURNAL + '] ' + id + ' is accepted',
      body: id + ' has been accepted.\n\nTitle: ' + p.title + '\nCorresponding author: ' + p.name + ' <' + p.email + '>' +
        '\n\nThe authors have been asked for the final Word file. It is then typeset and sent to them to check. ' +
        'You will get an email when you are needed. Follow it here at any time:\n' + officeLink_(id) });
  });
  return editorView_(id, view.rec, p, view.inv);
}

// Different people who have sent a review, in any round. The rule is on policies.html.
function reviewCount_(rec) {
  var who = {};
  rec.reviewers.forEach(function (r) { if (r.reported) who[r.key.replace(/^\d+\|/, '')] = true; });
  return Object.keys(who).length;
}

function decision_(id, p, stage, text) {
  return letter_({ to: p.email, replyTo: officeEmail_(),
    subject: (id === TEST_ID ? '[TEST, author] ' : '') + JOURNAL + ': ' + stage.label.toLowerCase() + ' (' + id + ')',
    paras: ['Dear ' + p.name + ',', 'Reference: ' + id + '\nTitle: ' + p.title + '\nDecision: ' + stage.label, text]
      .concat(stage === STAGES.accepted ? ['Next step: please upload the final Word file (.docx), with its figures and tables, on the page below. We will typeset the article and send you a proof to check. How to prepare the file: ' + SITE + 'authors.html#final'] : []),
    button: [stage === STAGES.accepted ? 'Upload the final file' : 'See the status', authorLink_(id)],
    after: ['Please quote ' + id + ' in any reply.'] });
}

// The handling editor can no longer handle the paper: invite the others again.
function stepDown_(id, p, key) {
  var nobody = false, done = false;
  var view = withLock_(function () {
    var rec = getRec_(id), inv = rec.invited.filter(function (i) { return i.key === key; })[0];
    if (rec.handler === key && ['accepted', 'rejected', 'withdrawn'].indexOf(rec.stage) < 0) {
      inv.response = 'withdrew';
      rec.handler = '';
      rec.invited.forEach(function (i) { if (!i.response) { i.sent = ''; i.failed = 0; } });
      move_(rec, 'submitted');
      nobody = closeIfNobodyLeft_(rec);
      putRec_(id, rec);
      done = true;
    }
    return { rec: rec, inv: inv };
  });
  if (done && !view.rec.demo) afterwards_(function () {
    var con = contact_(p);
    if (nobody) tellNobodyLeft_(id, p, con);
    else if (con.email) sendToAuthor({ to: con.email, replyTo: con.email, name: SENDER_NAME, subject: '[' + JOURNAL + '] ' + id + ' needs a new editor',
      body: 'The handling editor of ' + id + ' has stepped down. The other editors are being invited again.\n\nTitle: ' + p.title });
  });
  return editorView_(id, view.rec, p, view.inv);
}

function paperFiles_(p) {
  var m = /[-\w]{25,}/.exec(p.folder || ''), out = [];
  if (!m) return out;
  var files = DriveApp.getFolderById(m[0]).getFiles();
  while (files.hasNext()) out.push(files.next());
  return out.sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });   // the review PDF first
}

function sendFile_(rec, p, inv, b) {
  if (rec.handler !== inv.key) return { ok: false, error: 'This manuscript is no longer available.' };
  var f = paperFiles_(p).filter(function (x) { return x.getId() === b.file; })[0];
  if (!f) return { ok: false, error: 'The file was not found.' };
  return { ok: true, name: f.getName(), type: f.getMimeType(), data: Utilities.base64Encode(f.getBlob().getBytes()) };
}

/* ----- reviewers ----- */

function inviteReviewer_(id, p, key, b) {
  var name = String(b.name || '').trim().slice(0, 120), email = String(b.email || '').trim();
  if (!name || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return { ok: false, error: 'Enter the reviewer\u2019s name and email address.' };
  var demo = id === TEST_ID, me = Session.getEffectiveUser().getEmail();
  if (demo) email = me;    // a test never emails anyone else
  else if (isAuthor_(p, { name: name, email: email })) return { ok: false, error: 'This person is an author of the manuscript, or has the same name as one.' };
  else if (emailKey_(email) === key) return { ok: false, error: 'You are handling this manuscript, so you cannot also review it.' };
  else {
    // A paper by a board member is reviewed from outside the board.
    var board = editors_();
    if (board.some(function (e) { return isAuthor_(p, e); }) &&
        board.some(function (e) { return emailKey_(e.email) === emailKey_(email) || nameKey_(e.name) === nameKey_(name); })) {
      return { ok: false, error: 'An author of this manuscript is on the editorial board, so its reviewers must come from outside the board.' };
    }
  }
  var con = demo ? { conflict: false } : contact_(p);
  var view = withLock_(function () {
    var rec = getRec_(id), inv = rec.invited.filter(function (i) { return i.key === key; })[0];
    if (rec.handler !== key) return { rec: rec, inv: inv };
    if (['editor', 'review', 'deciding', 'revised'].indexOf(rec.stage) < 0) return { error: 'Reviewers cannot be invited at this stage.' };
    var rkey = rec.round + '|' + (demo ? 'test-' + rec.reviewers.length : emailKey_(email));
    if (rec.reviewers.some(function (r) { return r.key === rkey; })) return { error: 'This person has already been invited.' };
    var r = { key: rkey, round: rec.round, name: name, email: email, sent: new Date().toISOString(), response: '', due: '', reported: '' };
    // On a conflicted paper the editor sends the invitation: the shared mailbox would show the reviewer to an author.
    if (!con.conflict) sendToAuthor(reviewMail_(id, p, r, rec));
    rec.reviewers.push(r);
    putRec_(id, rec);
    return { rec: rec, inv: inv };
  });
  if (view.error) return { ok: false, error: view.error };
  return editorView_(id, view.rec, p, view.inv);
}

function reviewMail_(id, p, r, rec, kind) {
  var days = DAYS_TO_REVIEW[r.round > 1 ? 1 : 0], late = kind === 'late';
  return letter_({ to: r.email, replyTo: officeEmail_(),
    subject: (id === TEST_ID ? '[TEST, reviewer] ' : '') + JOURNAL + ': ' + (late ? 'your review of ' : (kind ? 'reminder, ' : '') + 'invitation to review ') + id,
    paras: late ? ['Dear ' + r.name + ',', 'Your review of the manuscript below was due. If you need more time, please reply to this email.', 'Reference: ' + id + '\nTitle: ' + p.title]
      : ['Dear ' + r.name + ',',
        r.round > 1 ? 'The authors have revised the manuscript below. Would you agree to review the revised version for ' + JOURNAL + '?'
          : 'Would you agree to review the manuscript below for ' + JOURNAL + '?',
        'Reference: ' + id + '\nTitle: ' + p.title + '\nArticle type: ' + p.type, 'Abstract\n' + p.abstract],
    button: [late ? 'Open your review' : 'Accept or decline', reviewLink_(id, r.key)],
    after: late ? [] : ['Please answer within ' + DAYS_TO_ANSWER + ' days. The review is due ' + days + ' days after you accept. The reviewer guidelines are at ' + SITE + 'reviewers.html',
      'The link is personal to you. Please do not forward it, and please treat the manuscript as confidential. Your name is not shown to the authors.'] });
}

function reviewerAction_(id, rec, p, b) {
  var find = function (x) { return x.reviewers.filter(function (r) { return same_(b.token, token_(id, 'reviewer|' + r.key)); })[0]; };
  var r = p && find(rec);
  if (!r) return { ok: false, code: 'link', error: 'This link is not valid.' };
  if (b.action === 'review') return reviewView_(id, rec, p, r);
  if (b.action === 'reviewfile') {
    var f = r.response === 'accepted' && !r.reported ? reviewPdf_(p, id, r.round) : null;
    return f ? { ok: true, name: id + '.pdf', type: 'application/pdf', data: Utilities.base64Encode(f.getBlob().getBytes()) }
      : { ok: false, error: 'The file is not available.' };
  }
  var answer = b.action === 'reviewanswer' ? b.answer : '', report = null, before = r.response;
  if (answer) {
    if (['accept', 'decline'].indexOf(answer) < 0) return { ok: false, error: 'Unknown answer.' };
    if (answer === 'accept' && b.noConflict !== true) return { ok: false, error: 'Please confirm that you have no conflict of interest.' };
  } else if (b.action === 'reviewreport') {
    report = { recommendation: String(b.recommendation || ''), toAuthors: String(b.toAuthors || '').trim(), toEditor: String(b.toEditor || '').trim() };
    if (['Accept', 'Minor revision', 'Major revision', 'Reject'].indexOf(report.recommendation) < 0) return { ok: false, error: 'Choose a recommendation.' };
    if (report.toAuthors.length < 20) return { ok: false, error: 'Write your comments to the authors.' };
    // A cell holds 50,000 characters, and quotes and line breaks take two each once stored.
    if (report.toAuthors.length > 20000 || report.toEditor.length > 8000 || JSON.stringify(report).length > 49000) return { ok: false, error: 'The comments are too long. The limit is 20,000 characters to the authors and 8,000 to the editor.' };
  } else return { ok: false, error: 'Unknown request.' };

  var news = '';
  var view = withLock_(function () {
    var x = getRec_(id), y = find(x);
    if (!openForReview_(x, y)) return { rec: x, r: y };
    if (report) {
      if (y.response !== 'accepted' || y.reported) return { rec: x, r: y };
      putRec_('report|' + id + '|' + y.key, report);
      y.reported = new Date().toISOString();
      news = y.name + ' has sent a review of ' + id + '.';
    } else if (answer === 'accept' && y.response !== 'accepted') {
      y.response = 'accepted';
      y.due = new Date(Date.now() + DAYS_TO_REVIEW[y.round > 1 ? 1 : 0] * 86400000).toISOString();
      if (x.stage !== 'review') move_(x, 'review');
    } else if (answer === 'decline' && !y.reported && y.response !== 'declined') {
      y.response = 'declined';
      news = y.name + ' has declined to review ' + id + '. You may want to invite someone else.';
    }
    // Everyone asked in this round has reported or declined, and there is at least one report.
    var round = x.reviewers.filter(function (z) { return z.round === x.round && z.response !== 'declined'; });
    if (x.stage === 'review' && round.length && round.every(function (z) { return z.reported; })) {
      move_(x, 'deciding');
      news += ' All the reviews are in, so the paper is ready for your decision.';
    }
    putRec_(id, x);
    return { rec: x, r: y };
  });
  if (news) afterwards_(function () { tellHandler_(id, view.rec, p, news); });
  else if (view.r.response !== before && !view.rec.demo) afterwards_(function () {});
  return reviewView_(id, view.rec, p, view.r);
}

function openForReview_(rec, r) { return r.round === rec.round && ['editor', 'review', 'deciding', 'revised'].indexOf(rec.stage) >= 0; }

// Reviewers never see who the authors are.
function reviewView_(id, rec, p, r) {
  var state = r.reported ? 'done' : !openForReview_(rec, r) ? 'closed' : r.response || 'open';
  var out = { ok: true, id: id, reviewer: r.name, state: state, due: r.due, days: DAYS_TO_REVIEW[r.round > 1 ? 1 : 0] };
  if (state !== 'closed') ['title', 'type', 'keywords', 'abstract'].forEach(function (k) { out[k] = p[k]; });
  return out;
}

function reviewPdf_(p, id, round) {
  var start = id + (round > 1 ? ' R' + (round - 1) : '') + ' review - ';
  return paperFiles_(p).filter(function (f) { return f.getName().indexOf(start) === 0; })[0];
}

// On a conflicted paper the notice goes to the Editor-in-Chief without names, for the reason given in respond_.
function tellHandler_(id, rec, p, text) {
  var h = rec.invited.filter(function (i) { return i.key === rec.handler; })[0], con = rec.demo ? { conflict: false } : contact_(p);
  if (con.conflict) {
    if (con.email) sendToAuthor({ to: con.email, replyTo: con.email, name: SENDER_NAME, subject: '[' + JOURNAL + '] ' + id + ' needs its handling editor',
      body: 'There is something new on ' + id + ' for its handling editor, who should open the link in their invitation email. ' +
        'Names are left out because a member of the editorial office is an author.' });
    return;
  }
  if (h) sendToAuthor(letter_({ to: h.email, replyTo: officeEmail_(), subject: (rec.demo ? '[TEST, ' + h.name + '] ' : '') + JOURNAL + ': news on ' + id,
    paras: ['Dear ' + h.name + ',', text, 'Title: ' + p.title], button: ['Open the manuscript', editorLink_(id, h.key)] }));
}

/* ----- a revised manuscript, uploaded by the authors on status.html ----- */

function revise_(id, rec, p, b) {
  if (!p || !same_(b.token, token_(id, 'authors'))) return { ok: false, code: 'link', error: 'This link is not valid.' };
  var files = (b.files || []).filter(function (x) { return (x.slot === 'review' || x.slot === 'source') && x.data; }), total = 0;
  if (!files.some(function (x) { return x.slot === 'review'; })) return { ok: false, error: 'Add the revised manuscript.' };
  var blobs = files.map(function (x) {
    var bytes = Utilities.base64Decode(x.data);
    total += bytes.length;
    return { slot: x.slot, blob: Utilities.newBlob(bytes, x.type || 'application/octet-stream', cleanName(x.name)) };
  });
  if (total > MAX_BYTES) return { ok: false, error: 'The files are larger than the limit.' };
  var saved = withLock_(function () {
    var x = getRec_(id);
    if (x.stage !== 'revision') return null;
    var where = /[-\w]{25,}/.exec(p.folder || '');
    if (!where && !x.demo) throw new Error('No folder for ' + id);
    if (!x.demo) blobs.forEach(function (f) {
      f.blob.setName(id + ' R' + x.round + (f.slot === 'review' ? ' review - ' : ' editable source - ') + f.blob.getName());
      DriveApp.getFolderById(where[0]).createFile(f.blob);
    });
    x.round++;
    x.anonymity = String(b.anonymity || '').slice(0, 2000);
    move_(x, 'revised');
    putRec_(id, x);
    return x;
  });
  if (!saved) return { ok: false, error: 'A revised manuscript is not expected at the moment.' };
  afterwards_(function () { tellHandler_(id, saved, p, 'The authors have uploaded a revised manuscript for ' + id + '. You can decide on it yourself or invite reviewers again.'); });
  return pageAction_({ action: 'status', id: id, token: b.token });
}


/* ----- after acceptance: final file, typesetting, proof, publication -----
   The typesetting itself runs on GitHub (.github/workflows/typeset.yml), which asks this script for work every
   half hour with the key made by connectTypesetting. rec.prod holds, once the final file has arrived:
   { version, word, pdf: Drive file ids, authors, funding, job: '' | 'typeset' | 'publish', jobAt, tries,
     checks, stops: remarks from the typesetting, rounds: how often the authors sent corrections, approvedAt, final: what the
     office entered for publication, url, reminded, told } */

// Run once by hand. It makes the key that lets the typesetting service ask for accepted papers.
function connectTypesetting() {
  var props = PropertiesService.getScriptProperties(), key = props.getProperty('TYPESET_KEY');
  if (!key) { key = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('TYPESET_KEY', key); }
  Logger.log('Add this as the repository secret TYPESET_KEY on GitHub. Do not share it or paste it anywhere else:');
  Logger.log(key);
}

function folderOf_(id, p, rec) {
  var m = /[-\w]{25,}/.exec(p.folder || '');
  if (m) return DriveApp.getFolderById(m[0]);
  if (!rec.demo) throw new Error('No folder for ' + id);
  var f = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('FOLDER_ID')).createFolder(id + ' test');
  rec.demo.folder = f.getUrl();
  return f;
}

// The authors as entered on the form. They can correct the details with the final file, but not the list itself.
function authorRows_(p) {
  var rows = authorsForCheck_(p).slice(1);
  if (!rows.length) rows = [{ name: p.name, email: p.email, affiliation: p.affiliation }];
  return rows.map(function (a) {
    return { name: a.name, email: a.email, affiliation: a.affiliation, orcid: '', equal: false, corresponding: emailKey_(a.email) === emailKey_(p.email) };
  });
}

function corrections_(id, x) {
  var out = [];
  for (var n = 1; n <= (x.rounds || 0); n++) out.push(getRec_('corrections|' + id + '|' + n));
  return out.filter(Boolean);
}

function productionForAuthor_(id, rec, p) {
  var x = rec.prod || {};
  if (rec.stage === 'accepted') return { authors: authorRows_(p) };
  if (PRODUCTION.indexOf(rec.stage) < 0) return undefined;
  return { version: x.version, days: DAYS_TO_PROOF, checks: rec.stage === 'proof' ? x.checks : [], due: x.due, corrections: corrections_(id, x), url: x.url || '' };
}

function docx_(files) {
  var x = (files || [])[0];
  if (!x || !x.data) return { error: 'Add the Word file.' };
  var bytes = Utilities.base64Decode(x.data);
  if (bytes.length > MAX_BYTES) return { error: 'The file is larger than the limit.' };
  // a .docx is a zip file, which starts with "PK"
  if (!/\.docx$/i.test(x.name || '') || bytes[0] !== 80 || bytes[1] !== 75) return { error: 'The file must be a Word document saved as .docx.' };
  return { blob: Utilities.newBlob(bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', cleanName(x.name)) };
}

function queue_(x, kind) { x.job = kind; x.jobAt = new Date().toISOString(); x.tries = 0; x.taken = ''; x.told = false; }

function text_(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, max); }

function authorProof_(id, rec, p, b) {
  if (!p || !same_(b.token, token_(id, 'authors'))) return { ok: false, code: 'link', error: 'This link is not valid.' };
  var back = function () { return pageAction_({ action: 'status', id: id, token: b.token }); };

  if (b.action === 'final') {
    var doc = docx_(b.files), given = Array.isArray(b.authors) ? b.authors : [], own = authorRows_(p);
    if (doc.error) return { ok: false, error: doc.error };
    if (given.length !== own.length) return { ok: false, error: 'The list of authors has changed. Reload the page and try again.' };
    var authors = own.map(function (a, i) {
      var g = given[i] || {}, orcid = /(\d{4}-\d{4}-\d{4}-\d{3}[\dX])\s*\/?$/i.exec(text_(g.orcid, 60));
      return { name: text_(g.name, 120) || a.name, email: a.email, corresponding: a.corresponding, equal: g.equal === true,
        affiliation: text_(g.affiliation, 600) || a.affiliation, orcid: orcid ? orcid[1].toUpperCase() : '', bad: !!text_(g.orcid, 60) && !orcid };
    });
    var bad = authors.filter(function (a) { return a.bad; })[0];
    if (bad) return { ok: false, error: 'The ORCID iD of ' + bad.name + ' is not complete. It has 16 digits, such as 0000-0002-1825-0097.' };
    var done = withLock_(function () {
      var x = getRec_(id);
      if (x.stage !== 'accepted') return false;
      doc.blob.setName(id + ' final V1 - ' + doc.blob.getName());
      x.prod = { version: 1, authors: authors, funding: text_(b.funding, 1000), rounds: 0, word: '' };
      x.prod.word = folderOf_(id, p, x).createFile(doc.blob).getId();
      queue_(x.prod, 'typeset');
      move_(x, 'typesetting');
      putRec_(id, x);
      return true;
    });
    if (!done) return { ok: false, error: 'The final file has already been received.' };
    afterwards_(function () {});
    return back();
  }

  if (b.action === 'prooffile') {
    if (['proof', 'corrections', 'approved'].indexOf(rec.stage) < 0) return { ok: false, error: 'There is no proof at the moment.' };
    return file_(rec.prod.pdf, id + ' proof ' + rec.prod.version + '.pdf');
  }

  if (b.action === 'proofanswer') {
    var ok = b.answer === 'approve', words = text_(b.text, 20000);
    if (!ok && b.answer !== 'correct') return { ok: false, error: 'Unknown request.' };
    if (ok && b.checked !== true) return { ok: false, error: 'Please tick the box to confirm that you have checked the proof.' };
    if (!ok && words.length < 5) return { ok: false, error: 'List your corrections first.' };
    var saved = withLock_(function () {
      var x = getRec_(id);
      if (x.stage !== 'proof' || x.prod.version !== b.version) return null;    // a second click, or an older proof
      if (ok) x.prod.approvedAt = new Date().toISOString();
      else {      // long, so it has its own row: a cell holds at most 50,000 characters
        x.prod.rounds = (x.prod.rounds || 0) + 1;
        putRec_('corrections|' + id + '|' + x.prod.rounds, { at: new Date().toISOString(), version: x.prod.version, text: words, major: b.major === true });
      }
      x.prod.told = false; x.prod.nudges = 0;
      move_(x, ok ? 'approved' : 'corrections');
      putRec_(id, x);
      return x;
    });
    if (!saved) return { ok: false, error: 'This proof has already been answered, or a newer one is ready. Reload the page.' };
    afterwards_(function () {
      if (ok) tellProduction_(id, saved, p, 'The authors have approved the proof. The article can be published.', 'Publish the article');
      else {
        tellProduction_(id, saved, p, 'The authors have sent corrections to the proof' + (b.major === true ? ', and say that some change the results, conclusions or authors. The handling editor has been asked to look at those first' : '') + ':\n\n' + words, 'Open the article');
        if (b.major === true) tellHandler_(id, saved, p, 'The authors have asked for corrections to the proof that change the results, conclusions or authors. Please tell the editorial office whether they are acceptable.\n\n' + (contact_(p).conflict ? '' : words));
      }
    });
    return back();
  }
  return { ok: false, error: 'Unknown request.' };
}

function file_(fileId, name) {
  var f = DriveApp.getFileById(fileId);
  return { ok: true, name: name || f.getName(), type: f.getMimeType(), data: Utilities.base64Encode(f.getBlob().getBytes()) };
}

// Goes to whoever takes the office's notices for this paper: see contact_.
function tellProduction_(id, rec, p, text, button) {
  var to = rec.demo ? p.email : (contact_(p).email || officeEmail_());
  sendToAuthor(letter_({ to: to, replyTo: officeEmail_(), subject: (rec.demo ? '[TEST, office] ' : '') + '[' + JOURNAL + '] ' + id + ': ' + STAGES[rec.stage].label.toLowerCase(),
    paras: [text, 'Reference: ' + id + '\nTitle: ' + p.title], button: [button, officeLink_(id)] }));
}

function sendProof_(id, rec, p, again) {
  sendToAuthor(letter_({ to: p.email, replyTo: officeEmail_(), subject: (rec.demo ? '[TEST, author] ' : '') + JOURNAL + ': ' + (again ? 'reminder, ' : '') + 'proof of your article (' + id + ')',
    paras: ['Dear ' + p.name + ',', again ? 'We are waiting for your answer on the proof of your article. It cannot be published until you have approved it.' : 'The proof of your article is ready. Please check it and either approve it or list your corrections on the page below.',
      'Reference: ' + id + '\nTitle: ' + p.title + (again ? '' : '\nPlease answer by ' + Utilities.formatDate(new Date(rec.prod.due), 'GMT', 'd MMMM yyyy')),
      'Please check the names and affiliations of all authors, every table and figure, numbers and units, and the references. This is the last chance to make corrections before publication.'],
    button: ['Check the proof', authorLink_(id)] }));
}

// Moves a typeset paper on to its authors. Called inside the lock.
function toAuthors_(x) {
  x.prod.due = new Date(Date.now() + DAYS_TO_PROOF * 86400000).toISOString();
  x.prod.reminded = false; x.prod.told = false; x.prod.hold = false;
  move_(x, 'proof');
}

/* ----- produce.html, for the editorial office ----- */

function office_(id, rec, p, b) {
  if (!p || !same_(b.token, token_(id, 'office'))) return { ok: false, code: 'link', error: 'This link is not valid.' };
  var x = rec.prod;
  if (b.action === 'produce') return officeView_(id, rec, p);
  if (!x) return { ok: false, error: 'The authors have not sent the final file yet.' };
  if (b.action === 'producefile') return b.which === 'word' ? file_(x.word) : x.pdf ? file_(x.pdf) : { ok: false, error: 'There is no proof yet.' };

  var out;
  if (b.action === 'produceword') {      // a corrected Word file: typeset it again
    var doc = docx_(b.files);
    if (doc.error) return { ok: false, error: doc.error };
    out = withLock_(function () {
      var r = getRec_(id);
      if (r.stage === 'published' || r.prod.job === 'publish') return 'The article is already published or being published.';
      r.prod.version++;
      doc.blob.setName(id + ' final V' + r.prod.version + ' - ' + doc.blob.getName().replace(/^MS-\S+ final V\d+ - /, ''));
      r.prod.word = folderOf_(id, p, r).createFile(doc.blob).getId();
      r.prod.hold = false; r.prod.approvedAt = '';
      queue_(r.prod, 'typeset');
      move_(r, 'typesetting');
      putRec_(id, r);
    });
  } else if (b.action === 'producesend') {   // send the proof although the typesetting had remarks
    out = withLock_(function () {
      var r = getRec_(id);
      if (r.stage !== 'typesetting' || r.prod.job || !r.prod.pdf || r.prod.pdfVersion !== r.prod.version) return 'There is no new proof to send.';
      toAuthors_(r);
      sendProof_(id, r, p);        // if it cannot be sent, the stage stays
      putRec_(id, r);
    });
  } else if (b.action === 'producepublish') {
    if (rec.demo) return { ok: false, error: 'This is a test manuscript, so it cannot be published.' };
    var f = b.final || {}, fin = { title: text_(f.title, 500), doi: text_(f.doi, 100).replace(/^https?:\/\/doi\.org\//i, ''), date: text_(f.date, 10) };
    ['volume', 'issue', 'firstpage'].forEach(function (k) { fin[k] = Number(f[k]); });
    if (!fin.title) return { ok: false, error: 'Enter the title.' };
    if (![fin.volume, fin.issue, fin.firstpage].every(function (n) { return n > 0 && n < 100000 && Math.floor(n) === n; })) return { ok: false, error: 'Volume, issue and first page must be whole numbers.' };
    if (!/^10\.\d{4,9}\/[A-Za-z0-9._;()\/-]+$/.test(fin.doi)) return { ok: false, error: 'The DOI looks wrong. It should look like 10.59118/ABCD1234.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fin.date) || isNaN(new Date(fin.date))) return { ok: false, error: 'Enter the publication date.' };
    out = withLock_(function () {
      var r = getRec_(id);
      if (r.stage !== 'approved') return 'The authors have not approved the proof.';
      if (r.prod.job) return 'The article is already being published.';
      r.prod.final = fin; r.prod.error = '';
      queue_(r.prod, 'publish');
      putRec_(id, r);
    });
  } else return { ok: false, error: 'Unknown request.' };
  if (out) return { ok: false, error: out };
  afterwards_(function () {});
  return officeView_(id, getRec_(id), p);
}

function officeView_(id, rec, p) {
  var x = rec.prod || {}, last = config_().lastPublished || { volume: '', issue: '', lastpage: 325 };
  return { ok: true, id: id, title: p.title, type: p.type, author: { name: p.name, email: p.email }, stage: rec.stage, label: STAGES[rec.stage].label, since: rec.since,
    version: x.version, job: x.job || '', error: x.error || '', checks: x.checks || [], stops: x.stops || [], hold: !!x.hold,
    hasPdf: !!x.pdf, corrections: corrections_(id, x), due: x.due, url: x.url || '', final: x.final || null,
    suggest: { volume: last.volume, issue: last.issue, firstpage: last.lastpage + 1 } };
}

/* ----- the typesetting service ----- */

function worker_(b) {
  var key = PropertiesService.getScriptProperties().getProperty('TYPESET_KEY');
  if (!key || !same_(b.key, key)) return { ok: false, error: 'Not allowed.' };

  if (b.action === 'job') {
    // A job whose run broke off is offered again after an hour, three times in all.
    var id = withLock_(function () {
      var recs = allRecs_(), pick = Object.keys(recs).filter(function (k) {
        var x = recs[k].prod;
        return x && x.job && x.tries < 3 && (!x.taken || olderThan_(x.taken, 1 / 24));
      })[0];
      if (!pick) return '';
      recs[pick].prod.taken = new Date().toISOString();
      recs[pick].prod.tries++;
      putRec_(pick, recs[pick]);
      return pick;
    });
    if (!id) return { ok: true, job: null };
    var rec = getRec_(id), p = paper_(id, rec), x = rec.prod;
    var when = function (stage) { return rec.history.filter(function (h) { return h.stage === stage; }).map(function (h) { return h.at.slice(0, 10); }).pop() || ''; };
    return { ok: true, job: { id: id, kind: x.job, version: x.version, title: p.title, type: p.type, authors: x.authors, funding: x.funding,
      received: rec.history[0].at.slice(0, 10), accepted: when('accepted'), final: x.job === 'publish' ? x.final : null,
      word: Utilities.base64Encode(DriveApp.getFileById(x.word).getBlob().getBytes()) } };
  }

  if (b.action === 'jobdone') {
    var list = function (v) { return (Array.isArray(v) ? v : []).slice(0, 30).map(function (t) { return text_(t, 300); }); };
    var jid = String(b.id || ''), told = null, r = null, paper = null;
    withLock_(function () {
      r = getRec_(/^MS-(\d{4}-\d{4}|TEST)$/.test(jid) ? jid : '-');
      if (!r || !r.prod || r.prod.job !== b.kind || r.prod.version !== b.version) return;   // overtaken by a newer file
      paper = paper_(jid, r);
      var x = r.prod;
      if (b.kind === 'typeset') {
        x.checks = list(b.checks); x.stops = list(b.stops);
        if (b.pdf) {
          x.pdf = folderOf_(jid, paper, r).createFile(Utilities.newBlob(Utilities.base64Decode(b.pdf), 'application/pdf', jid + ' proof V' + x.version + '.pdf')).getId();
          x.pdfVersion = x.version;
        }
        x.job = ''; x.hold = !b.pdf || x.stops.length > 0;
        if (!x.hold) toAuthors_(r);
        told = x.hold ? 'hold' : 'proof';
      } else if (b.error) {
        x.job = ''; x.error = text_(b.error, 400); told = 'failed';
      } else {
        x.job = ''; x.url = text_(b.url, 200); x.pages = text_(b.pages, 20);
        move_(r, 'published');
        var c = config_();
        c.lastPublished = { volume: x.final.volume, issue: x.final.issue, lastpage: Number(b.lastpage) };
        putRec_('config', c);
        told = 'published';
      }
      putRec_(jid, r);
    });
    if (told) afterwards_(function () {
      if (told === 'proof') sendProof_(jid, r, paper);
      if (told === 'hold') tellProduction_(jid, r, paper, 'The article could not be typeset cleanly, so nothing was sent to the authors. Please look at these points:\n\n- ' + (r.prod.stops.join('\n- ') || 'Unknown problem') +
        '\n\nYou can upload a corrected Word file, or send the proof as it is.', 'Open the article');
      if (told === 'failed') tellProduction_(jid, r, paper, 'The article could not be published: ' + r.prod.error, 'Open the article');
      if (told === 'published') {
        r.prod.authors.forEach(function (a) {
          try {
            sendToAuthor(letter_({ to: a.email, replyTo: officeEmail_(), subject: JOURNAL + ': your article is published',
              paras: ['Dear ' + a.name + ',', 'Your article has been published in ' + JOURNAL + '. It is free for everyone to read.', 'Title: ' + r.prod.final.title.replace(/\*/g, '') + '\nDOI: https://doi.org/' + r.prod.final.doi],
              button: ['Read the article', r.prod.url] }));
            Utilities.sleep(2500);
          } catch (err) { console.error(err); }
        });
        tellProduction_(jid, r, paper, 'The article is published: ' + r.prod.url + '\n\nPlease register its DOI, ' + r.prod.final.doi + ', at Crossref now. Until then the DOI link does not work.', 'Open the article');
      }
    });
    return { ok: true };
  }
  return { ok: false, error: 'Unknown request.' };
}

// Reminders after acceptance. Like the others, nothing waits unnoticed and nobody is reminded for ever.
function chaseProofs_() {
  var recs = allRecs_(), left = 5;
  Object.keys(recs).forEach(function (id) {
    if (!left || ['accepted'].concat(PRODUCTION).indexOf(recs[id].stage) < 0 || recs[id].stage === 'published') return;
    var what = '', rec, p = paper_(id, recs[id]);
    if (!p) return;
    withLock_(function () {
      rec = getRec_(id);
      var x = rec.prod;
      if (rec.stage === 'accepted') {
        var chase = rec.chase && rec.chase.since === rec.since ? rec.chase : { since: rec.since, count: 0, at: rec.since };
        if (chase.count < 2 && olderThan_(chase.at, DAYS_IDLE)) { chase.count++; chase.at = new Date().toISOString(); rec.chase = chase; what = 'word'; }
      } else if (x.job) {
        if (!x.told && olderThan_(x.jobAt, 1)) { x.told = true; what = 'stuck'; }
      } else if (rec.stage === 'proof') {
        if (!x.reminded && olderThan_(x.due, 0)) { x.reminded = true; what = 'proof'; }
        else if (x.reminded && !x.told && olderThan_(x.due, DAYS_TO_PROOF)) { x.told = true; what = 'silent'; }
      } else if ((x.nudges || 0) < 3 && olderThan_(x.nudgedAt > rec.since ? x.nudgedAt : rec.since, DAYS_IDLE)) {
        x.nudges = (x.nudges || 0) + 1; x.nudgedAt = new Date().toISOString(); what = 'office';
      }
      if (what) putRec_(id, rec);
    });
    if (!what) return;
    left--;
    try {
      if (what === 'word') sendToAuthor(letter_({ to: p.email, replyTo: officeEmail_(), subject: JOURNAL + ': final file for your accepted manuscript ' + id,
        paras: ['Dear ' + p.name + ',', 'Your manuscript has been accepted, and we still need the final Word file to typeset it.', 'Reference: ' + id + '\nTitle: ' + p.title], button: ['Upload the final file', authorLink_(id)] }));
      if (what === 'proof') sendProof_(id, rec, p, true);
      if (what === 'silent') tellProduction_(id, rec, p, 'The authors have not answered the proof, although they were reminded. Please write to ' + p.name + ' <' + p.email + '>. The article is not published without their approval.', 'Open the article');
      if (what === 'stuck') tellProduction_(id, rec, p, 'The typesetting service has not finished this article for more than a day. Please tell Claude, or check the Actions tab of the website\'s GitHub repository.', 'Open the article');
      if (what === 'office') tellProduction_(id, rec, p, rec.stage === 'approved' ? 'The authors have approved the proof and the article is waiting to be published.'
        : rec.stage === 'corrections' ? 'The authors\' corrections are still waiting. Please make them in the Word file and upload it.' : 'This article is waiting for you: the typesetting had remarks.', 'Open the article');
    } catch (err) { console.error(err); }
    Utilities.sleep(3000);
  });
}


/* ----- the readable copy, and the test ----- */

function refreshTracking_() {
  withLock_(function () {
    var ss = log_(), sh = ss.getSheetByName('Tracking');
    if (!sh) { sh = ss.insertSheet('Tracking', 1); sh.setFrozenRows(1); }
    var rows = [['Reference', 'Title', 'Stage', 'Since', 'Handling editor', 'Invited', 'Declined']];
    var recs = allRecs_();
    logRefs_().forEach(function (id) {
      var rec = recs[id], p = paper_(id);
      if (!rec) return;
      var hide = contact_(p).conflict, inv = rec.invited, name = inv.filter(function (i) { return i.key === rec.handler; })[0];
      rows.push([id, p.title, STAGES[rec.stage].label, new Date(rec.since),
        hide ? 'Hidden: a member of the office is an author' : (name ? name.name : ''),
        hide ? '' : inv.filter(function (i) { return i.sent; }).length,
        hide ? '' : inv.filter(function (i) { return i.response === 'declined'; }).length].map(safeCell));
    });
    sh.clearContents();
    sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
    sh.getRange(1, 1, 1, rows[0].length).setFontWeight('bold');
  });
}

// A made-up paper with two made-up editors. All three emails go to the owner of this script.
function sendTest_() {
  var me = Session.getEffectiveUser().getEmail(), now = new Date().toISOString();
  var rec = {
    id: TEST_ID, stage: 'submitted', since: now, handler: '', round: 1, reviewers: [], history: [{ stage: 'submitted', at: now }],
    invited: ['A', 'B'].map(function (k) { return { key: 'test-' + k, name: 'Test Editor ' + k, email: me, sent: now, response: '' }; }),
    demo: { title: 'A made-up manuscript for testing', type: 'Research article', name: 'Test Author', email: me, affiliation: 'Test University',
      authors: '1. Test Author (corresponding author), ' + me + ': Test University', keywords: 'test; example; sample; trial',
      abstract: 'This is not a real manuscript. It lets you try the invitation, the editor page and the status page. Accept it as Test Editor A, then open the invitation of Test Editor B to see that it is no longer available. As Editor A, invite yourself as a reviewer to try the review page.',
      reviewers: '', folder: '' }
  };
  withLock_(function () { putRec_(TEST_ID, rec); });
  var con = { conflict: false, email: officeEmail_(), name: 'the editorial office' };
  rec.invited.forEach(function (i) { sendToAuthor(invitation_(TEST_ID, rec.demo, i, con)); });
  sendToAuthor(statusMail_(TEST_ID, rec.demo, me));
}
