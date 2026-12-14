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
| Issues: all volumes and articles | `archive.html` |
| About the journal, APC waiver, indexing and statistics | `about.html` |
| Editorial board | `board.html` |
| Guide for authors | `authors.html` |
| Submit a manuscript, including the form link | `submit.html` |
| Colours, fonts and spacing, for all pages | `style.css` |
| Editors' photos | the `images/` folder |

## 3. Adding a new issue (the routine task)

The simplest way is to ask Claude with the issue's details: volume, issue number, year, and each article's title, authors, page range, and PDF or DOI link if you have them.

To do it by hand:

1. In `archive.html`, copy one whole issue block, from `<div class="vol" id="v0">` to its closing `</div>`, and paste it above the current first issue.
2. Change the volume, year and article count, and give the block a new id such as `v-2024-1`.
3. Each article looks like this. Copy one per article and change the text and link:

```html
<article><div class="kind">Volume 3, Issue 1, 2024 · Pages 1–10 · Open access</div><h3><a href="LINK-TO-PDF-OR-DOI">Article title</a></h3><div class="au">Author One, Author Two</div></article>
```

4. Add a link to the new issue in the row of issue links at the top of `archive.html`.
5. In `index.html`, replace the articles under **Current issue** with the new issue's articles, and update the issue label beside the heading.

## Adding an editor's photo

Upload a square photo of about 240 × 240 pixels to the `images/` folder, named like `firstname-lastname.jpg`. Then, in `board.html`, replace that person's `<div class="av"></div>` with:

```html
<img class="av" src="images/firstname-lastname.jpg" alt="Dr. Full Name" width="64" height="64">
```

## Still to add

- Editorial office email and the submission portal link
- PDFs for two articles: "Horizontal transfer of haloalkane dehalogenase (LinB) gene…" (Vol 1, Issue 1) and "Campus Biodiversity Management…" (Vol 2, Issue 1). To add one, upload it to `papers/` and link it as in the other articles.
- Publisher information page details
