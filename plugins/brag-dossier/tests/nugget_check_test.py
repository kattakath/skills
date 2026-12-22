#!/usr/bin/env python3
"""brag-dossier:linkedin-nugget's format checker, end to end: Markdown in, exit code and
FAIL/WARN lines out. Each case mutates the synthetic good fixture to break one rule.

    python3 plugins/brag-dossier/tests/nugget_check_test.py

The house-style Doc gate case needs markdownlint-cli2 (PATH or $HOUSE_STYLE_MARKDOWNLINT), as
house-style's own tests do. Without it that case FAILS rather than skipping, so CI cannot pass
on a check that never ran.
"""
import pathlib, shutil, subprocess, sys, tempfile

HERE = pathlib.Path(__file__).resolve().parent
PLUGIN = HERE.parent
CHECK = PLUGIN / "skills" / "linkedin-nugget" / "scripts" / "nugget_check.py"
TEMPLATE = PLUGIN / "skills" / "linkedin-nugget" / "assets" / "nugget.template.md"
DOC_MD = PLUGIN.parent / "house-style" / "skills" / "house-style" / "scripts" / "doc_md.py"
GOOD = (HERE / "fixtures" / "good.md").read_text(encoding="utf-8")
FACTS = HERE / "fixtures" / "FACTS.md"
TMP = pathlib.Path(tempfile.mkdtemp(prefix="nugget-test-"))

n = fail = 0


def check(ok, name, detail=""):
    global n, fail
    n += 1
    if not ok:
        fail += 1
        print(f"FAIL {name}\n{detail}")


def run(md=None, *args, path=None):
    if path is None:
        path = TMP / f"case{n}.md"
        path.write_text(md or "", encoding="utf-8")
    r = subprocess.run([sys.executable, "-I", str(CHECK), str(path), *args], capture_output=True, text=True, timeout=30)
    return r.returncode, r.stdout + r.stderr


def hooks(*lines):
    p = TMP / f"hooks{n}.txt"
    p.write_text("\n".join(lines) + "\n", encoding="utf-8")
    r = subprocess.run([sys.executable, "-I", str(CHECK), "--hooks", str(p)], capture_output=True, text=True, timeout=30)
    return r.returncode, r.stdout


def sub(old, new, text=GOOD):
    assert old in text, f"fixture lacks: {old!r}"
    return text.replace(old, new, 1)


def expect_fail(md, needle, name, *args):
    code, out = run(md, *args)
    check(code == 1 and needle in out, name, out)


# --- the good fixture passes, with FACTS, and with no WARN ---
code, out = run(GOOD, "--facts", str(FACTS))
check(code == 0 and "FAIL" not in out and "WARN" not in out, "good fixture passes clean", out)
check("chars=733" in out and "hook=51" in out and "traced=9" in out, "metrics line", out)

# --- length and hook ---
LONG = "One honest miss: our first fix shipped without a before number, so we could not prove its gain." + " Padding words here." * 14
expect_fail(sub("One honest miss: our first fix shipped without a before number, so we could not prove its gain.", LONG), "the range is 700-1000", "over 1,000 characters")
expect_fail(sub("We added a build cache, a store of earlier results, to speed up our app's builds on shared machines.", "We added a build cache."), "the range is 700-1000", "under 700 characters")
expect_fail(sub("Our build got 50% slower the day we made it faster.", "Our build got 50% slower " + "x" * 120), "over 140", "hook over 140 characters")
expect_fail(sub("Our build got 50% slower the day we made it faster.", "Our build got 50% slower the day we made it faster?"), "hook is a question", "hook is a question")
expect_fail(sub("Our build got 50% slower the day we made it faster.", "Here's how our build got 50% slower the day we made it faster."), "Here's what/how", "hook opens Here's how")

# --- structure ---
expect_fail(sub("→ Moving it to the local disk brought builds down to 4 minutes.\n\n", ""), "2 arrow lines", "two arrows")
expect_fail(sub("→ Moving it to the local disk", "So → Moving it to the local disk"), "2 arrow lines", "arrow not at line start")
expect_fail(sub("The trap: a speed-up", "A trap: a speed-up"), "\"The trap\" line missing", "trap missing")
expect_fail(sub("The limit: timing", "Limits: timing"), "\"The limit\" line missing", "limit missing")
expect_fail(sub("One honest miss:", "One miss:"), "\"honest miss\" line missing", "honest miss missing")
expect_fail(sub("We added a build cache", "→ We added a build cache"), "4 arrow lines", "four arrows")

# --- hashtags ---
expect_fail(sub("#BuildTools #DevEx", "#A #B #C #D"), "4 hashtags", "four hashtags")
expect_fail(sub("so nobody times it before and after.", "so nobody times it before and after. #Builds"), "not in Post Text", "hashtag in post text")

# --- error codes, paths, emails, links ---
expect_fail(sub("slower than the machine's own disk.", "slower than the machine's own disk (EPERM)."), "error code in the post: EPERM", "errno name")
expect_fail(sub("slower than the machine's own disk.", "slower than the machine's own disk (GH013)."), "GH013", "vendor error code")
expect_fail(sub("slower than the machine's own disk.", "slower than the machine's own disk (HTTP 403)."), "HTTP 403", "HTTP status")
expect_fail(sub("on shared machines.", "on shared machines in ~/builds."), "file path", "home path")
expect_fail(sub("on shared machines.", "on shared machines, ask ops@example.com."), "email address", "email")
expect_fail(sub("on shared machines.", "on shared machines (see https://example.com/x)."), "credit naming its author", "link mid-post")
CREDIT = "One honest miss: our first fix shipped without a before number, so we could not prove its gain.\n\nBuilt on fastcache by Jane Doe (MIT): github.com/example/fastcache"
code, out = run(sub("One honest miss: our first fix shipped without a before number, so we could not prove its gain.", CREDIT), "--facts", str(FACTS))
check(code == 0, "credited link in the last line passes untraced", out)
expect_fail(sub("One honest miss: our first fix shipped without a before number, so we could not prove its gain.", CREDIT.replace(" by Jane Doe", "")), "credit naming its author", "link without author credit")
expect_fail(sub("The limit: timing will not tell you if a cache hands back stale results.", "The limit: timing will not tell you if a cache hands back stale results. Built on fastcache by Jane Doe: github.com/example/fastcache"), "credit naming its author", "credit link not in the last line")
expect_fail(sub("| → The cache sat on | B3 |", "| → The cache sat on | B |"), "names a whole section", "bare section anchor", "--facts", str(FACTS))

# --- technical terms ---
expect_fail(sub("build cache, network drive", "build cache, network drive, local disk"), "3 technical terms declared", "three declared terms")
expect_fail(sub("build cache, network drive", "build cache, flux capacitor"), "declared term not in the post: flux capacitor", "declared term absent")
expect_fail(sub("- Technical terms (at most 2): build cache, network drive\n", ""), "Technical terms (at most 2)", "no terms line")
code, out = run(sub("on shared machines.", "on shared machines behind a proxy."), "--facts", str(FACTS))
check(code == 0 and "possible jargon: proxy" in out, "undeclared jargon is a WARN, not a FAIL", out)
code, out = run(sub("Jargon kept on purpose: none", "Jargon kept on purpose: proxy", sub("on shared machines.", "on shared machines behind a proxy.")), "--facts", str(FACTS))
check(code == 0 and "WARN" not in out, "jargon listed as kept on purpose is quiet", out)
expect_fail(sub("- Jargon kept on purpose: none\n", ""), "Jargon kept on purpose", "no jargon-kept line")
code, out = run(GOOD)
check(code == 0 and "no --facts given" in out, "without --facts the unchecked trace is a WARN", out)

# --- fact trace ---
expect_fail(sub("| → The cache sat on | B3 | run 102 |\n", ""), "no Fact Trace row for: → The cache sat on", "missing trace row")
expect_fail(sub("| → The cache sat on | B3 |", "| → The cache sat on | Z3 |"), "not a FACTS entry like B3", "bad anchor shape")
expect_fail(sub("| → The cache sat on | B3 |", "| → The cache sat on | B9 |"), "B9 is not in the FACTS sheet", "anchor absent from FACTS", "--facts", str(FACTS))
expect_fail(sub("| → The cache sat on | B3 |", "| The cache | B3 |"), "at least 3 words", "trace start too short")
expect_fail(sub('"measure before and after every speed-up"', '"measure twice before every speed-up"'), "quote not word for word in FACTS", "quote drifts from FACTS", "--facts", str(FACTS))
expect_fail(sub("## Left Out on Purpose", "## Notes"), "no `## Left Out On Purpose` section", "missing section")

# --- the template's placeholders never pass ---
code, out = run(path=TEMPLATE)
check(code == 1, "template placeholders fail", out)

# --- hooks mode ---
code, out = hooks("Our build got 50% slower the day we made it faster.", "A cache on a network drive cost us 3 minutes a build.")
check(code == 0, "two distinct hooks pass", out)
code, out = hooks("Our build got 50% slower the day we made it faster.", "Our build got slower the day we made it faster.")
check(code == 1 and "one idea twice" in out, "paraphrased hooks fail", out)
code, out = hooks("Why did our build get slower?", "A cache on a network drive cost us 3 minutes a build.")
check(code == 1 and "question" in out, "question hook fails", out)
code, out = hooks("Only one hook here.")
check(code == 1 and "offer 2-3" in out, "one hook fails", out)

# --- unreadable input exits 2 ---
code, out = run(path=TMP / "missing.md")
check(code == 2, "unreadable input exits 2", out)

# --- the house-style Doc gate accepts the template and the fixture (the dry run's route) ---
lint = shutil.which("markdownlint-cli2") or __import__("os").environ.get("HOUSE_STYLE_MARKDOWNLINT")
if not lint:
    check(False, "house-style Doc gate", "markdownlint-cli2 not found: set HOUSE_STYLE_MARKDOWNLINT")
else:
    for name, text in (("template", TEMPLATE.read_text(encoding="utf-8")), ("good", GOOD)):
        src = TMP / f"{name}.md"
        src.write_text(text, encoding="utf-8")
        r = subprocess.run([sys.executable, "-I", str(DOC_MD), "--prepare", str(src)], capture_output=True, text=True, timeout=120)
        check(r.returncode == 0, f"house-style --prepare passes the {name}", r.stdout + r.stderr)
    code, out = run(path=TMP / "good.doc.md")
    check(code == 0, "the prepared fixture still passes the checker", out)

print(f"{n - fail}/{n} passed")
sys.exit(1 if fail else 0)
