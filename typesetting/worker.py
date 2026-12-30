#!/usr/bin/env python3
"""Typeset or publish the accepted papers that the submission script has waiting.

Run every half hour by .github/workflows/typeset.yml. Needs TYPESET_KEY and ENDPOINT
in the environment. The run's log is public, so it never shows titles, names or text.
"""
import base64, json, os, re, subprocess, sys, tempfile, traceback, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "tools" / "jats")]
import page, typeset

SITE = Path(os.environ.get("SITE_DIR", HERE.parent))
MONTHS = "January February March April May June July August September October November December".split()
COUNTRIES = {"india": "IN", "usa": "US", "united states": "US", "united states of america": "US", "uk": "GB", "united kingdom": "GB",
             "china": "CN", "nepal": "NP", "bangladesh": "BD", "pakistan": "PK", "sri lanka": "LK", "bhutan": "BT", "germany": "DE",
             "france": "FR", "italy": "IT", "spain": "ES", "japan": "JP", "south korea": "KR", "canada": "CA", "australia": "AU",
             "brazil": "BR", "nigeria": "NG", "south africa": "ZA", "egypt": "EG", "iran": "IR", "saudi arabia": "SA", "turkey": "TR",
             "malaysia": "MY", "singapore": "SG", "thailand": "TH", "vietnam": "VN", "indonesia": "ID", "poland": "PL",
             "the netherlands": "NL", "netherlands": "NL", "switzerland": "CH", "sweden": "SE", "norway": "NO", "denmark": "DK",
             "austria": "AT", "belgium": "BE", "portugal": "PT", "russia": "RU", "mexico": "MX", "israel": "IL"}


def call(action, **data):
    body = json.dumps({"action": action, "key": os.environ["TYPESET_KEY"], **data}).encode()
    req = urllib.request.Request(os.environ["ENDPOINT"], body, {"Content-Type": "text/plain;charset=utf-8"})
    with urllib.request.urlopen(req, timeout=300) as r: out = json.load(r)
    if not out.get("ok"): raise RuntimeError(f"the submission script refused '{action}'")
    return out


def longdate(iso):
    y, m, d = iso.split("-"); return f"{int(d)} {MONTHS[int(m) - 1]} {y}"


def article(job):
    """article.json, shared with the PubMed Central XML."""
    affs, authors = [], []
    for a in job["authors"]:
        marks = []
        for t in (x.strip(" .") for x in a["affiliation"].split(";")):
            if not t: continue
            if t not in affs: affs.append(t)
            marks.append(affs.index(t) + 1)
        parts = a["name"].split()
        authors.append({"name": a["name"], "given": " ".join(parts[:-1]), "surname": parts[-1], "email": a["email"],
                        "corresp": a["corresponding"], "equal": a["equal"], "marks": ",".join(map(str, marks)),
                        **({"orcid": a["orcid"]} if a["orcid"] else {})})
    if len(affs) == 1:
        for a in authors: a["marks"] = ""
    equal = [a for a in authors if a["equal"]]
    corr = [a for a in authors if a["corresp"]] or authors[:1]
    for a in authors:
        a["marks"] = ",".join(filter(None, [a["marks"], "#" if a["equal"] and len(equal) > 1 else "", "*" if a in corr else ""]))
    s = [a["surname"] for a in authors]
    ini = "".join(p[0] + "." for p in authors[0]["given"].split())
    first = f"{ini} {s[0]}".strip()
    m = {"title": job["title"], "running": first if len(s) == 1 else f"{first} and {s[1]}" if len(s) == 2 else f"{first} et al.",
         "kind": job["type"], "authors": authors,
         "affiliations": [{"mark": str(i) if len(affs) > 1 else "", "text": t,
                           **({"country": COUNTRIES[c]} if (c := t.split(",")[-1].strip().lower()) in COUNTRIES else {})} for i, t in enumerate(affs, 1)],
         "authornotes": [{"mark": "#", "text": "These authors contributed equally."}] if len(equal) > 1 else [],
         "correspondence": "; ".join(f"*{a['name']}, {a['email']}" for a in corr),
         "history": [["Received", longdate(job["received"])], ["Accepted", longdate(job["accepted"])]],
         "dates": {"received": job["received"], "accepted": job["accepted"]}, "status": ""}
    if job.get("funding"): m["funding"] = [{"source": job["funding"]}]
    f = job.get("final")
    if f:
        year = int(f["date"][:4])
        m.update(title=f["title"], volume=f["volume"], issue=f["issue"], year=year, firstpage=f["firstpage"], doi=f["doi"], pages="",
                 id=f"v{f['volume']}i{f['issue']}-p{f['firstpage']}")
        m["history"].append(["Published online", longdate(f["date"])]); m["dates"]["published"] = f["date"]
    else:
        year = int(job["accepted"][:4])
        m.update(volume="", issue="", year=year, firstpage=1, doi="", pages="", proof=job["id"], status="Proof for the authors, not for distribution")
    return m


def do_typeset(job, tmp):
    done = dict(id=job["id"], kind="typeset", version=job["version"])
    try:
        out = tmp / "proof.pdf"
        typeset.build(tmp / "word.docx", article(job), out)
        done.update(pdf=base64.b64encode(out.read_bytes()).decode(), stops=typeset.stops, checks=[c for c in typeset.problems if c not in typeset.stops])
    except typeset.Unusable as e: done["stops"] = [str(e)]
    except Exception:
        traceback.print_exc(limit=0, file=open(os.devnull, "w"))
        done["stops"] = ["The file could not be typeset. Please send it to Claude to find out why."]
    call("jobdone", **done)
    print(job["id"], "typeset," if "pdf" in done else "not typeset,", len(done.get("stops", [])), "problems")


def git(*a): return subprocess.run(["git", "-C", str(SITE), *a], check=True, capture_output=True, text=True).stdout


def do_publish(job, tmp):
    done = dict(id=job["id"], kind="publish", version=job["version"])
    try:
        meta = article(job); out = tmp / "final.pdf"
        n = len(typeset.pymupdf.open(typeset.build(tmp / "word.docx", meta, out) and out))
        meta["lastpage"] = meta["firstpage"] + n - 1
        meta["pages"] = f"{meta['firstpage']}–{meta['lastpage']}" if n > 1 else str(meta["firstpage"])
        info = typeset.build(tmp / "word.docx", meta, out)
        meta["keywords"] = info["meta"]["keywordlist"]
        page.publish(SITE, meta, info, out)
        try:    # the PubMed Central package; a problem with it never holds up the article
            import pmc
            _, look = pmc.package(info, meta, out, SITE / "pmc")
            print(job["id"], "PubMed Central package made,", len(look), "things to check")
        except Exception as e:
            (SITE / "pmc").mkdir(exist_ok=True); (SITE / "pmc" / f"{meta['id']}-failed.txt").write_text("The PubMed Central package could not be made. Please ask Claude to look at it.\n")
            print(job["id"], "PubMed Central package failed:", type(e).__name__)
        git("add", "-A", "pmc", "papers", "articles", "archive.html", "index.html", "sitemap.xml")
        if git("status", "--porcelain", "--untracked-files=no"):
            git("commit", "-m", f"Publish {meta['id']}")
            git("push", "origin", "HEAD:main")
            repo, token = os.environ.get("GITHUB_REPOSITORY"), os.environ.get("GITHUB_TOKEN")
            if repo and token:    # a push made by a workflow does not rebuild the website by itself
                urllib.request.urlopen(urllib.request.Request(f"https://api.github.com/repos/{repo}/pages/builds", b"", {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}, method="POST"), timeout=60)
        done.update(url=f"{page.SITE}articles/{meta['id']}.html", pages=meta["pages"], lastpage=meta["lastpage"])
    except page.Refused as e: done["error"] = str(e)
    except Exception as e:
        done["error"] = "The website could not be updated. Please ask Claude to look at it."
        print(job["id"], "failed:", type(e).__name__)
    call("jobdone", **done)
    print(job["id"], "failed" if "error" in done else "published")
    if "error" in done: subprocess.run(["git", "-C", str(SITE), "reset", "-q", "--hard", "origin/main"]); return


if __name__ == "__main__":
    for _ in range(10):
        job = call("job")["job"]
        if not job: print("Nothing waiting."); break
        with tempfile.TemporaryDirectory() as t:
            (Path(t) / "word.docx").write_bytes(base64.b64decode(job.pop("word")))
            (do_publish if job["kind"] == "publish" else do_typeset)(job, Path(t))
