#!/usr/bin/env python3
"""Check a LinkedIn nugget draft against the format rules, so no rule is applied by hand.

    python3 -I nugget_check.py NUGGET.md [--facts FACTS.md]   # the whole draft (Doc source)
    python3 -I nugget_check.py --hooks HOOKS.txt              # 2-3 candidate hooks, one per line

Prints one metrics line, then `FAIL: …` and `WARN: …` lines. Exit 0 = no FAIL, 1 = a FAIL,
2 = unreadable input. Standard library only.

Rules (references/format-evidence.md holds the evidence for each):
  length 700-1,000 characters · hook <= 140 · 3 arrow lines · order setup → arrows → trap →
  rule → limit → honest miss · <= 2 declared technical terms · no error codes · 0-3 hashtags ·
  no paths or emails · a link only in the closing credit line · every line traced to FACTS.

`hooks_distinct` and `unverified_quotes` are adapted from sergebulaev/linkedin-skills
lib/grounding.py at 5fee38c (MIT, Copyright (c) 2026 Sergey Bulaev); see
references/upstream.md.
"""
import argparse
import errno
import re
import sys
import unicodedata

MIN_CHARS, MAX_CHARS = 700, 1000
MAX_HOOK = 140
ARROWS = 3
MAX_TERMS = 2
MAX_HASHTAGS = 3
HOOK_OVERLAP = 0.5

ARROW = "→"
URL = re.compile(r"(?:https?://|www\.)\S+|\b[\w-]+\.(?:com|org|io|dev|net|ai|app)/\S*", re.I)
HASHTAG = re.compile(r"(?<![\w/&])#[A-Za-z][\w]*")
EMAIL = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")
PATH = re.compile(r"(?:^|\s)(?:~/|/Users/|/home/|/etc/|/var/|[A-Z]:\\)")
ERRNO = set(errno.errorcode.values())
CODE = re.compile(r"\b[A-Z]{1,5}-?\d{2,}\b|\bHTTP\s?\d{3}\b|\b0x[0-9a-fA-F]{2,}\b|\b(?i:exit|status|error) code \d+")
QUOTE = re.compile(r"[\"“„«](?P<q>[^\"”»“]+)[\"”»]")
ANCHOR = re.compile(r"^[A-F]\d*$")

# Generic technical words a non-specialist reader may not know. A hit that is not one of the
# draft's declared terms is a WARN for the author to rephrase or accept, never a FAIL: no word
# list can judge an audience (operator ruling, 2026-12-22).
LEXICON = """api allowlist backend branch cache ci cli cluster commit container cron daemon
deploy deployment docker egress endpoint flake frontend git hash json k8s kernel keychain
kubernetes latency llm merge microservice middleware mutex namespace nix oauth orchestrator
payload pipeline proxy pr pull-request rebase regex repo repository ruleset runtime sandbox
schema sdk seatbelt socket ssh sudo token tokens webhook yaml""".split()
COMMON_CAPS = {"I", "AI", "OK", "US", "UK", "EU", "CEO", "CTO", "MIT", "TV", "PM", "AM"}

STOP = set("""a an the and or but if of to in on for with at by from as is are was were be been
it this that these those i we you he she they my our your their me us them not no so do does did
have has had will would can could just than then there here what when where which who why how
about into over more most very also only all any some such its it's i'm""".split())


def norm(text):
    text = unicodedata.normalize("NFKC", text)
    text = text.translate(str.maketrans({"’": "'", "‘": "'", "“": '"', "”": '"', "—": "-", "–": "-"}))
    return re.sub(r"\s+", " ", text).strip()


def words(text):
    return re.findall(r"[A-Za-z0-9][A-Za-z0-9'-]*", text)


def content_words(text):
    return {w.lower() for w in words(text) if len(w) > 3 and w.lower() not in STOP}


def overlap(a, b):
    x, y = content_words(a), content_words(b)
    return round(len(x & y) / len(x | y), 3) if x and y else 0.0


def hooks_distinct(hooks, limit=HOOK_OVERLAP):
    """Hooks on different ideas share few content words (adapted from upstream)."""
    worst = max((overlap(a, b) for i, a in enumerate(hooks) for b in hooks[i + 1:]), default=0.0)
    return worst < limit, worst


def unverified_quotes(post, source, min_words=3):
    """Quotes of >= min_words words in the post that are not word for word in FACTS."""
    src = norm(source).lower()
    out = []
    for m in QUOTE.finditer(post):
        q = m.group("q").strip()
        if len(words(q)) >= min_words and norm(q).lower().strip(" .,") not in src:
            out.append(q)
    return out


def hook_problems(hook):
    p = []
    if len(hook) > MAX_HOOK:
        p.append(f"hook is {len(hook)} characters, over {MAX_HOOK}: {hook[:60]}…")
    if hook.rstrip().endswith("?"):
        p.append("hook is a question: state the answer, put any question last")
    if re.match(r"\s*(here'?s|here is) (what|how)\b", norm(hook), re.I):
        p.append("hook opens with \"Here's what/how\"")
    return p


# ------------------------------------------------------------------ parsing ---
def sections(md):
    """{heading text: body} for every `## ` section."""
    out, cur = {}, None
    for line in md.splitlines():
        m = re.match(r"^##\s+(.*?)\s*$", line)
        if m:
            cur = m.group(1).strip().lower()
            out[cur] = []
        elif cur is not None:
            out[cur].append(line)
    return {k: "\n".join(v).strip("\n") for k, v in out.items()}


def paragraphs(text):
    return [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]


def table_rows(text):
    rows = []
    for line in text.splitlines():
        if not line.strip().startswith("|"):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if all(re.fullmatch(r":?-{3,}:?", c) for c in cells if c):
            continue
        rows.append(cells)
    return rows[1:] if rows else []  # drop the header row


def clean_cell(c):
    return norm(re.sub(r"[*`\"“”]", "", c)).strip(" .…")


def declared_terms(before):
    m = re.search(r"^\s*[-*]\s*Technical terms[^:]*:\s*(.*)$", before, re.I | re.M)
    if not m:
        return None
    raw = m.group(1).strip().strip(".")
    if raw.lower() in ("", "none", "-", "—"):
        return []
    return [t.strip().strip("`*") for t in raw.split(",") if t.strip()]


def facts_anchors(facts):
    """{'A', 'B', 'B3', …}: lettered sections and the numbered entries inside them."""
    found, cur = set(), None
    for line in facts.splitlines():
        m = re.match(r"^##\s+([A-F])[.)\s]", line)
        if m:
            cur = m.group(1)
            found.add(cur)
            continue
        if cur:
            n = re.match(r"^\s*(?:[-*]\s*)?(?:\*\*)?(?:%s)?(\d+)[.)]" % cur, line)
            if n:
                found.add(f"{cur}{n.group(1)}")
    return found


# ------------------------------------------------------------------- checks ---
def check(md, facts=None):
    fail, warn = [], []
    sec = sections(md)
    post = sec.get("post text")
    if post is None:
        return {"chars": 0}, ["no `## Post Text` section"], warn
    for need in ("before posting", "fact trace", "left out on purpose"):
        if need not in sec:
            fail.append(f"no `## {need.title()}` section")
    paras = paragraphs(post)
    text = "\n\n".join(paras)
    # Hashtags live under Before Posting, not in Post Text: a line starting "#Word" is read as a
    # heading by the Doc route (house-style's prepare step crashed on one, 2026-12-22). They are
    # appended when posting, so they count toward the length: a blank line plus the tags.
    m = re.search(r"^\s*[-*]\s*Hashtags[^:]*:\s*(.*)$", sec.get("before posting", ""), re.I | re.M)
    tags = HASHTAG.findall(m.group(1)) if m else []
    total = len(text) + (2 + len(" ".join(tags)) if tags else 0)
    metrics = {"chars": total}

    if not MIN_CHARS <= total <= MAX_CHARS:
        fail.append(f"post is {total} characters with its hashtags; the range is {MIN_CHARS}-{MAX_CHARS}")
    hook = paras[0] if paras else ""
    metrics["hook"] = len(hook)
    fail += hook_problems(hook)

    # Structure: hook, setup, 3 arrows, trap, rule, limit, honest miss, then optional credit/tags.
    arrows = [i for i, p in enumerate(paras) if p.startswith(ARROW)]
    metrics["arrows"] = len(arrows)
    if len(arrows) != ARROWS:
        fail.append(f"{len(arrows)} arrow lines; the format has exactly {ARROWS}")
    elif arrows != list(range(arrows[0], arrows[0] + ARROWS)):
        fail.append("the arrow lines are not consecutive")
    elif arrows[0] < 2:
        fail.append("no setup line between the hook and the first arrow")

    def first(pred, after):
        return next((i for i, p in enumerate(paras) if i > after and pred(p)), None)

    last_arrow = arrows[-1] if arrows else 0
    trap = first(lambda p: p.lower().startswith("the trap"), last_arrow)
    rule = first(lambda p: re.search(r"\brule\b", p, re.I), trap if trap is not None else last_arrow)
    limit = first(lambda p: p.lower().startswith("the limit"), rule if rule is not None else last_arrow)
    miss = first(lambda p: "honest miss" in p.lower(), limit if limit is not None else last_arrow)
    for name, idx in (("\"The trap\"", trap), ("the rule", rule), ("\"The limit\"", limit), ("\"honest miss\"", miss)):
        if idx is None:
            fail.append(f"{name} line missing or out of order (setup → arrows → trap → rule → limit → honest miss)")

    # Hashtags, error codes, paths, emails, links.
    metrics["hashtags"] = len(tags)
    if len(tags) > MAX_HASHTAGS:
        fail.append(f"{len(tags)} hashtags; at most {MAX_HASHTAGS}")
    if HASHTAG.search(text):
        fail.append("hashtags belong on the \"Hashtags:\" line under Before Posting, not in Post Text")
    for w in sorted(set(words(text)) & ERRNO):
        fail.append(f"error code in the post: {w}")
    for m in CODE.finditer(text):
        fail.append(f"error or status code in the post: {m.group(0)}")
    if EMAIL.search(text):
        fail.append("an email address is in the post")
    if PATH.search(text):
        fail.append("a file path is in the post")
    credit = None
    for i, p in enumerate(paras):
        if URL.search(p):
            if i != len(paras) - 1 or not re.search(r"\bby\b", p, re.I):
                fail.append("a link must sit in the last line, a credit naming its author (\"… by <author>\")")
            credit = i

    # Technical terms: declared <= 2 (FAIL), undeclared candidates (WARN).
    terms = declared_terms(sec.get("before posting", ""))
    if terms is None:
        fail.append("no \"Technical terms (at most 2): …\" line under Before Posting")
        terms = []
    metrics["terms"] = len(terms)
    if len(terms) > MAX_TERMS:
        fail.append(f"{len(terms)} technical terms declared; at most {MAX_TERMS}")
    lower = text.lower()
    for t in terms:
        if t.lower() not in lower:
            fail.append(f"declared term not in the post: {t}")
    declared = {w.lower() for t in terms for w in words(t)}
    body = "\n".join(p for i, p in enumerate(paras) if i != credit)
    cand = set()
    for w in words(body):
        lw = w.lower().rstrip("s") if w.lower() not in LEXICON else w.lower()
        if (w.lower() in LEXICON or lw in LEXICON) and w.lower() not in declared and lw not in declared:
            cand.add(w)
        elif re.fullmatch(r"[A-Z]{2,6}s?", w) and w.rstrip("s") not in COMMON_CAPS and w.lower() not in declared:
            cand.add(w)
        elif re.fullmatch(r"[a-z]+[A-Z]\w*", w):  # a code identifier; brand names (GitHub) pass
            cand.add(w)
    if re.search(r"\bpull requests?\b", body, re.I) and "pull" not in declared:
        cand.add("pull request")
    m = re.search(r"^\s*[-*]\s*Jargon kept on purpose[^:]*:\s*(.*)$", sec.get("before posting", ""), re.I | re.M)
    if not m:
        fail.append("no \"Jargon kept on purpose: …\" line under Before Posting (write \"none\" if none)")
    kept = m.group(1).lower() if m else ""
    for c in sorted(cand, key=str.lower):
        if c.lower() not in kept:
            warn.append(f"possible jargon: {c} (rephrase in plain words, or list it under \"Jargon kept on purpose\")")

    # Fact trace: every paragraph except the credit and hashtag-only lines has a row.
    rows = table_rows(sec.get("fact trace", ""))
    starts = []
    for r in rows:
        if len(r) < 2:
            fail.append(f"Fact Trace row has too few cells: {' | '.join(r)}")
            continue
        start, anchors = clean_cell(r[0]).lower(), [a.strip(" §") for a in re.split(r"[,;]", r[1])]
        if len(words(start)) < 3:
            fail.append(f"Fact Trace \"line starts\" cell needs at least 3 words: {r[0]}")
        bad = [a for a in anchors if not ANCHOR.match(a)]
        if bad or not any(anchors):
            fail.append(f"Fact Trace anchor is not a FACTS entry like B3: {r[1]}")
        elif facts is not None:
            known = facts_anchors(facts)
            for a in anchors:
                if a not in known:
                    fail.append(f"Fact Trace anchor {a} is not in the FACTS sheet")
                elif len(a) == 1 and any(k.startswith(a) and len(k) > 1 for k in known):
                    fail.append(f"Fact Trace anchor {a} names a whole section: name its entry ({a}1, {a}2, …)")
        starts.append(start)
    traced = 0
    for i, p in enumerate(paras):
        if i == credit:
            continue
        np_ = norm(re.sub(r"[*`\"“”]", "", p)).lower()
        if any(s and np_.startswith(s) for s in starts):
            traced += 1
        else:
            fail.append(f"no Fact Trace row for: {p[:70]}")
    metrics["traced"] = traced

    if facts is not None:
        for q in unverified_quotes(text, facts):
            fail.append(f"quote not word for word in FACTS: \"{q}\"")
    else:
        warn.append("no --facts given: trace anchors and quotes were not checked against FACTS")
    return metrics, fail, warn


def main(argv=None):
    ap = argparse.ArgumentParser(description="Check a LinkedIn nugget draft against the format rules.")
    ap.add_argument("nugget", nargs="?", help="the nugget Markdown (Doc source)")
    ap.add_argument("--facts", help="the FACTS sheet the trace points at")
    ap.add_argument("--hooks", help="file of 2-3 candidate hooks, one per line")
    a = ap.parse_args(argv)
    try:
        if a.hooks:
            hooks = [h.strip() for h in open(a.hooks, encoding="utf-8") if h.strip()]
            fail = [f"hook {i + 1}: {p}" for i, h in enumerate(hooks) for p in hook_problems(h)]
            if not 2 <= len(hooks) <= 3:
                fail.append(f"{len(hooks)} hooks; offer 2-3, each on a different idea")
            ok, worst = hooks_distinct(hooks)
            if not ok:
                fail.append(f"two hooks share {worst:.0%} of their content words: one idea twice, replace one")
            print(f"hooks={len(hooks)} lengths={[len(h) for h in hooks]} max_overlap={worst}")
            for f in fail:
                print(f"FAIL: {f}")
            return 1 if fail else 0
        if not a.nugget:
            ap.error("give a nugget file or --hooks")
        md = open(a.nugget, encoding="utf-8").read()
        facts = open(a.facts, encoding="utf-8").read() if a.facts else None
    except OSError as e:
        print(f"FAIL: cannot read input: {e}", file=sys.stderr)
        return 2
    metrics, fail, warn = check(md, facts)
    print(" ".join(f"{k}={v}" for k, v in metrics.items()))
    for f in fail:
        print(f"FAIL: {f}")
    for w in warn:
        print(f"WARN: {w}")
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
