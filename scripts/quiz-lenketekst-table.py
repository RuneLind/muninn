#!/usr/bin/env python3
"""The parity table between huginn-nav's wikilink flattening and muninn's quiz normaliser.

    python3 -I scripts/quiz-lenketekst-table.py <huginn-nav>/scripts/wiki --write src/wiki/quiz/lenketekst-table.json
    python3 -I scripts/quiz-lenketekst-table.py <huginn-nav>/scripts/wiki --check src/wiki/quiz/lenketekst-table.json

The fag quiz (plan muninn-fag-quiz, D5) matches a question's `rests_on` quote
after flattening every wikilink the way the pod copy does: `lenketekst` in
`bygg-fagwiki-kopi.py`, applied over `WIKILENKE` from `fagwiki_lenker.py`. This
script runs that Python over the synthetic inputs below and writes, or checks,
the table `src/wiki/quiz/normalise.test.ts` holds the TypeScript to. `--check`
exits 1 when the Python no longer gives the committed outputs, which is what a
huginn-nav publish step runs before it ships a bank. The inputs are invented:
muninn is a public repo.
"""
import importlib.util
import json
import sys
from pathlib import Path

INPUTS = [
    "Plain sentence with no link.",
    "See [[Page Name]] for more.",
    "See [[Page Name|the alias]] for more.",
    "See [[folder/Sub Page]] here.",
    "See [[folder/Sub Page|shown text]] here.",
    "A heading link [[#Some heading]] inline.",
    "A heading link with alias [[#Some heading|alias text]].",
    "Target and heading [[Page#Section]] together.",
    "Target, heading and alias [[dir/Page#Section|Alias]].",
    "Escaped pipe in a table [[Page\\|alias in table]].",
    "Escaped pipe, empty alias [[Page\\|]].",
    "Empty alias [[Page|]] falls back.",
    "Blank alias [[Page|   ]] falls back.",
    "Spaces [[  Spaced Page  |  spaced alias  ]] trimmed.",
    "Embed ![[diagram]] and ![[img|caption]].",
    "Two links [[A]] and [[B|bee]] in one line.",
    "Empty link [[]] and [[#]] and [[|x]].",
    "Nested-looking [[a [b] c]] stays as text.",
    "Unclosed [[link on a line\nand]] the next line.",
    "Deep path [[concepts/sub/Deep Page.md]] with extension.",
    "Æøå in [[Ærlig side|lenke med æøå]] and [[mappe/Øvelse]].",
    "Hash only target [[##Double]] heading.",
    "Backslash in target [[Pa\\ge]] dropped.",
    "Alias with pipe [[Page|one|two]] keeps the rest.",
    "Trailing slash [[folder/]] target.",
]


def load(scripts_dir: Path):
    sys.path.insert(0, str(scripts_dir))
    spec = importlib.util.spec_from_file_location("bygg_fagwiki_kopi", scripts_dir / "bygg-fagwiki-kopi.py")
    if spec is None or spec.loader is None:
        raise SystemExit(f"cannot load bygg-fagwiki-kopi.py from {scripts_dir}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def table(scripts_dir: Path) -> dict:
    mod = load(scripts_dir)
    cases = [
        {"input": text, "flattened": mod.WIKILENKE.sub(lambda m: mod.lenketekst(m.group(2)), text)}
        for text in INPUTS
    ]
    return {
        "about": "Inputs and huginn-nav's lenketekst flattening of every wikilink in them. Written by scripts/quiz-lenketekst-table.py; do not edit by hand.",
        "cases": cases,
    }


def main(argv: list[str]) -> int:
    if len(argv) != 3 or argv[1] not in ("--write", "--check"):
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        print("usage: quiz-lenketekst-table.py <huginn-nav scripts/wiki dir> --write|--check <table.json>", file=sys.stderr)
        return 2
    scripts_dir, mode, out = Path(argv[0]).resolve(), argv[1], Path(argv[2])
    fresh = table(scripts_dir)
    if mode == "--write":
        out.write_text(json.dumps(fresh, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"wrote {len(fresh['cases'])} cases to {out}")
        return 0
    committed = json.loads(out.read_text(encoding="utf-8"))
    want = {c["input"]: c["flattened"] for c in committed.get("cases", [])}
    differ = [c for c in fresh["cases"] if want.get(c["input"]) != c["flattened"]]
    missing = [i for i in want if i not in {c["input"] for c in fresh["cases"]}]
    if differ or missing:
        for c in differ:
            print(f"differs: {json.dumps(c['input'], ensure_ascii=False)} -> python {json.dumps(c['flattened'], ensure_ascii=False)}, table {json.dumps(want.get(c['input']), ensure_ascii=False)}")
        for i in missing:
            print(f"not in the generator: {json.dumps(i, ensure_ascii=False)}")
        return 1
    print(f"parity: {len(fresh['cases'])} cases match {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
