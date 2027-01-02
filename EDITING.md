# How to keep editing the Microsphere website

This guide is for editors who are not web developers. There are three ways to make changes, from easiest to most hands-on.

## 1. Ask Claude in this project (easiest)

Open the **Website** project in Claude and describe the change in plain words. For example:

- "Add Volume 3, Issue 1 with these articles: …" (paste the titles, authors and page numbers)
- "Change Dr. X's affiliation to …"
- "Here is a photo of Dr. Y for the editorial board." (attach the photo)
- "Add the ISSN 1234-5678 and the editorial office email."

Claude edits the files and publishes the update. You don't need to touch any code.

## 2. Edit a file directly on GitHub (small text changes)

1. Go to the website's repository on GitHub and click the file you want to change (see the file map below).
2. Click the pencil icon (**Edit this file**) at the top right.
3. Press Ctrl+F (Cmd+F on a Mac) to find the text, then change it. Change only the words between the tags, the parts that look like `<b>` and `</b>`.
4. Click **Commit changes…**, write a short note such as "Update ISSN", and click **Commit changes**.
5. The live site updates on its own within 1 to 2 minutes.

If something breaks, open the file's **History**, pick the last good version, and ask Claude to restore it.

## File map

| What you see on the site | File to edit |
| --- | --- |
| Homepage, including the current issue | `index.html` |
| Call for papers and its deadline | `index.html` (section `id="call"`, with the date and names inside two pictures: `images/call-for-papers-2026.jpg` and `images/call-for-papers-2026-phone.jpg`) and `submit.html` (the `cfpbar` strip at the top) |
| Issues: all volumes and articles | `archive.html` |
| About the journal, APC waiver, indexing and statistics | `about.html` |
| Journal policies: ethics, consent, competing interests, papers by editors, corrections, copyright | `policies.html` |
| Editorial board | `board.html` |
| Guide for authors | `authors.html` |
| Guide for reviewers, including review deadlines and the AI policy | `reviewers.html` |
| Submit a manuscript page and form | `submit.html`, with `submit.js` (form logic) and `submit.css` |
| Check for author names in the PDF an author uploads | `anon.js`, which uses `vendor/pdfjs.min.js` |
| Status page for authors, and the private pages for editors, reviewers and the office (after acceptance) | `status.html`, `editor.html`, `review.html` and `produce.html`, with `desk.js` (logic) and `submit.css` |
| Where online submissions are sent | `ENDPOINT` at the top of `submit.js` and of `desk.js`, and `tools/submission-backend.gs` |
| Journal contact email | the footer of every page, and the Contact section of `about.html` |
| Colours, fonts and spacing, for all pages | `style.css` |
| Editors' photos | the `images/` folder |
| Article PDFs | the `papers/` folder |
| Web pages of articles published through the typesetting | the `articles/` folder, with `article.css`: these are written automatically |
| Design of typeset articles | `typesetting/template.typ`: ask Claude before changing it |
| Custom domain | `CNAME`: leave this file as it is |
| Scripts that build the Google Forms, and the submission backend | the `tools/` folder |
| PDF merging library used by the submission form | `vendor/pdf-lib.min.js`: leave as it is |

## 3. Adding a new issue (the routine task)

Papers accepted through the submission system need none of this. The authors upload the final Word file on their status page, the article is typeset, and they approve the proof. The office then opens the link in its email, enters the volume, issue, first page and DOI, and the article is added to the website by itself. Register its DOI at Crossref afterwards. The typesetting runs every half hour on GitHub. GitHub switches such timed work off when a repository has had no changes for 60 days; if the office gets an email that an article is stuck, open **Actions > Typeset accepted papers** on GitHub and press **Enable workflow**, then **Run workflow**. The steps below are for articles prepared in any other way.

The simplest way is to ask Claude with the issue's details: volume, issue number, year, and each article's title, authors, page range, and PDF or DOI link if you have them.

To do it by hand:

1. In `archive.html`, copy one whole issue block, from `<div class="vol" id="v0">` to its closing `</div>`, and paste it above the current first issue.
2. Change the volume, year and article count, and give the block a new id such as `v-2024-1`.
3. Upload each article's PDF to `papers/`. Each article looks like this; copy one per article and change the text, PDF name and DOI:

```html
<article><div class="kind">Research article · Volume 3, Issue 1, 2024 · Pages 1–10 · Open access</div><h3><a href="papers/microsphere-v3i1-p1.pdf">Article title</a></h3><div class="au">Author One, Author Two</div><div class="links"><a href="papers/microsphere-v3i1-p1.pdf">PDF</a><a href="https://doi.org/10.59118/XXXX0000">https://doi.org/10.59118/XXXX0000</a></div></article>
```

4. Add a link to the new issue in the row of issue links at the top of `archive.html`.
5. In `index.html`, replace the articles under **Current issue** with the new issue's articles, and update the issue label beside the heading.

## Adding an editor's photo

Upload a square photo of about 240 × 240 pixels to the `images/` folder, named like `firstname-lastname.jpg`. Then, in `board.html`, replace that person's `<div class="av"></div>` with:

```html
<img class="av" src="images/firstname-lastname.jpg" alt="Dr. Full Name" width="64" height="64">
```

## Changing who is invited to handle papers

Open **Microsphere submissions log** in Google Drive and go to the **Editors** tab. Add or remove a row, or change **Invite** to `yes` or `no`. Editors are not invited to papers they wrote, or when an author's affiliation contains the name in their **Institution** column. The **Tracking** tab shows where every paper is; it is rewritten automatically, so do not edit it. Share this file only with people who may see who edits and reviews each paper. Editors' addresses are never put on the website or on GitHub.

## Still to add

- Utkarsh Sood's board entry (photo is in `images/`)


## Search engines

`sitemap.xml` lists every page and article PDF so Google can find them, and `robots.txt` points Google to it. When you add a new issue, add a line for each new PDF to `sitemap.xml` (or ask Claude to). Leave `robots.txt` and the `canonical` and `og:` tags at the top of each page as they are.
