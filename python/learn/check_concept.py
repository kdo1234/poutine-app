"""Check authored Learn concepts (v8 page shape) before they reach the pack build.

Usage (from the repo root):
    .venv-torch/bin/python python/learn/check_concept.py softmax bpe ...
    ... --all                 # every concept in curriculum.toml, in path order
    ... --all --minitorch     # same checks with minitorch installed as `torch` (what the app runs);
                              # also enforces the 1-second limit on each `## Try it`
    ... --abbrev              # every abbreviation spelled out at its first use, in path order

Rules (docs/learn-module-design.md §10.5):
- Shape: the §10.1 sections in order, with their word limits; Explain (sentence + picture + how +
  name) <= 180 words. Words are counted in the visible prose only (code, math and markdown removed).
- Formulas: at most one `$$…$$` per page, followed by a paragraph starting "In words:". Pages before
  `reading-formulas` in path order contain no `$` math at all.
- Notation gate: packs/<pack>/content/notation.toml gives each symbol an owner page; a page may only use
  symbols whose owner is the page itself or in its transitive `needs`.
- Cards (v9 §11.1, PLAN.md §14.2 M1): at most 3 per page; the front is a question (ends with "?") or
  has a ▢ blank (code and bug cards, whose front is a task, are exempt); the back is <= 15 words for
  name / why / predict cards and never a bullet list; `order` cards list >= 2 `items`, `bug` cards
  name an exercise, `picture` cards carry a valid [cards.viz]; `term` cards are generated, never authored.
- The worked example's hidden ```python check block passes.
- No training, no model: Try it and exercises may not reference the retired model or training loops,
  no optimizer may step more than 10 parameters, and each Try it runs in < 1 s under --minitorch.
- Size: Try it <= 10 code lines; an exercise solution <= 10 lines.
- Break it (v9, §11.2, optional): between Try it and Exercises; 1–2 bullets, each <= 25 words.
"""
import json, os, re, subprocess, sys, tempfile, tomllib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from learn_paths import REPO as ROOT, PACK_CONTENT as PACK, PACK_PYTHON, RUNTIME_DIR  # noqa: E402

SNAPSHOT_DIR = PACK / "snapshots"
# Every teaching module in the pack's python/ folder: nothing to register by hand.
REFS = sorted(PACK_PYTHON.glob("*.py"))
CARD_TYPES = {"fact", "name", "formula", "shape", "code", "predict", "order", "why", "bug", "picture"}
GENERATED_CARD_TYPES = {"term"}           # made from glossary.toml when a page is done (M5), never authored
SHORT_BACK_TYPES = {"name", "why", "predict", "term"}
TASK_FRONT_TYPES = {"code", "bug"}        # the front is an instruction for an exercise, not a question
EXERCISE_CARD_TYPES = {"code", "bug"}
BACK_WORDS = 15
BLANK = "▢"
REVIEW = {"draft", "checked", "approved"}
TIERS = {"core", "term"}
PY = sys.executable

SECTIONS = ["In one sentence", "Picture it", "How it works", "Worked example", "The name", "Real code", "Try it", "Break it", "Exercises"]
REQUIRED = {"In one sentence", "Picture it", "How it works", "The name", "Try it"}
WORD_LIMITS = {"In one sentence": 25, "Picture it": 50, "How it works": 120, "The name": 40}
EXPLAIN_SECTIONS = ["In one sentence", "Picture it", "How it works", "The name"]
EXPLAIN_LIMIT = 180
REAL_CODE_LINES, REAL_CODE_WORDS = 25, 40  # PLAN.md §21: optional `## Real code`
MAX_CARDS = 3
HOW_CODE_LINES = 6
WORKED_LINES = 6
TRY_IT_LINES = 10
SOLUTION_LINES = 10
TRY_IT_SECONDS = 1.0
BREAK_IT_BULLETS = (1, 2)
BREAK_IT_WORDS = 25
MAX_OPTIMIZER_PARAMS = 10

# The retired model and the training entry points (design §10.5, criticality audit §5).
FORBIDDEN = [
    (r"\bMODEL_DIR\b", "MODEL_DIR (there is no model)"),
    (r"\bload_weights\s*\(", "load_weights( (there is no model)"),
    (r"\bload_pretrained\s*\(", "load_pretrained( (there is no model)"),
    (r"tiny[-_]gpt2", "tiny-gpt2 (there is no model)"),
    (r"\btrain_tiny\b", "train_tiny (no training runs)"),
    (r"\bref\.train\s*\(", "ref.train( (no training runs)"),
    (r"(?<![.\w])train\s*\(\s*model\b", "train(model, …) (no training runs)"),
    (r"\bsft\.sft\s*\(|(?<![.\w])sft\s*\(\s*model\b", "sft( (no training runs)"),
    (r"\b(rlhf_ppo|train_reward_model|train_dpo|reinforce)\s*\(", "an RL / preference training loop"),
    (r"(?<![.\w])grpo\s*\(", "grpo( (an RL training loop)"),
]

MINITORCH = "--minitorch" in sys.argv

# ───────────────────────── curriculum ─────────────────────────

def load_curriculum():
    return tomllib.loads((PACK / "curriculum.toml").read_text(encoding="utf-8"))

def path_order(cur):
    """Port of src/learn/domain/path.ts computePath: id -> 1-based learning order."""
    by_id = {c["id"]: c for c in cur["concept"]}
    order = {}
    def expand(cid):
        if cid in order:
            return
        for need in by_id[cid]["needs"]:
            expand(need)
        order[cid] = len(order) + 1
    for step in sorted(cur["step"], key=lambda s: s["n"]):
        for used in step["uses"]:
            expand(used)
    return order

def transitive_needs(cur, cid):
    by_id = {c["id"]: c for c in cur["concept"]}
    seen, stack = set(), list(by_id[cid]["needs"])
    while stack:
        n = stack.pop()
        if n not in seen:
            seen.add(n)
            stack.extend(by_id[n]["needs"])
    return seen

def markers():
    return {m for ref in REFS if ref.exists() for m in re.findall(r"#\s*<concept:([a-z0-9-]+)>", ref.read_text(encoding="utf-8"))}

def load_notation():
    path = PACK / "notation.toml"
    return tomllib.loads(path.read_text(encoding="utf-8"))["symbol"] if path.exists() else []

# ───────────────────────── page text ─────────────────────────

def parse(path):
    text = path.read_text(encoding="utf-8")
    m = re.match(r"\+\+\+\n(.*?)\n\+\+\+\n(.*)", text, re.S)
    if not m:
        raise ValueError("missing +++ TOML frontmatter")
    return tomllib.loads(m.group(1)), m.group(2)

def sections(body):
    """[(heading, text)] for every `## ` heading, in page order (fenced code is not scanned for headings)."""
    out, current, fence = [], None, False
    for line in body.splitlines():
        if line.lstrip().startswith("```"):
            fence = not fence
        m = None if fence else re.match(r"^##\s+(.+?)\s*$", line)
        if m:
            current = [m.group(1), []]
            out.append(current)
        elif current is not None:
            current[1].append(line)
    return [(h, "\n".join(lines).strip()) for h, lines in out]

FENCE = re.compile(r"```[^\n]*\n.*?```", re.S)
DISPLAY_MATH = re.compile(r"\$\$.+?\$\$", re.S)
INLINE_MATH = re.compile(r"(?<![\\$])\$(?!\$)(.+?)(?<![\\$])\$")

def strip_code(text):
    return re.sub(r"`[^`\n]*`", " ", FENCE.sub(" ", text))

def math_spans(text):
    text = strip_code(text)
    return DISPLAY_MATH.findall(text) + INLINE_MATH.findall(DISPLAY_MATH.sub(" ", text))

def prose(text):
    """Visible prose: code, math and markdown removed."""
    text = strip_code(text)
    text = INLINE_MATH.sub(" ", DISPLAY_MATH.sub(" ", text))
    text = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", text)      # images → alt text
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)       # links → link text
    text = re.sub(r"<[^>]+>", " ", text)                       # html tags
    text = re.sub(r"^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+", "", text, flags=re.M)
    return re.sub(r"[*_~|]", " ", text)

def word_count(text):
    return sum(1 for tok in prose(text).split() if re.search(r"\w", tok))

def code_lines(code):
    return [ln for ln in code.strip().splitlines() if ln.strip() and not ln.strip().startswith("#")]

def fence_body(block):
    """The code between a fenced block's opening line and its closing ```."""
    return block.split("\n", 1)[1][:-3] if "\n" in block else ""

def python_block(text, tag=""):
    m = re.search(r"```python" + (r"[ \t]+" + tag if tag else "") + r"[ \t]*\n(.*?)```", text, re.S)
    return m.group(1) if m else None

def exercises(text):
    """{exercise id: (prompt markdown, {"starter"|"solution"|"test": code})}"""
    out = {}
    for part in re.split(r"^### ", text, flags=re.M)[1:]:
        ex_id = part.splitlines()[0].strip()
        blocks = {}
        for tag, code in re.findall(r"```python( solution| test)?\n(.*?)```", part, re.S):
            blocks[tag.strip() or "starter"] = code
        head = part.split("```", 1)[0]
        out[ex_id] = (head.split("\n", 1)[1] if "\n" in head else "", blocks)
    return out

# ───────────────────────── running snippets ─────────────────────────

# Installed after `import torch`: any optimizer stepping more than a toy's worth of parameters fails.
GUARD = f"""
def _learn_no_training_guard():
    optim = getattr(torch, "optim", None)
    for _name in dir(optim) if optim else []:
        _cls = getattr(optim, _name)
        if isinstance(_cls, type) and "step" in vars(_cls):
            def _step(self, *a, _orig=vars(_cls)["step"], **k):
                n = sum(p.numel() for g in getattr(self, "param_groups", []) for p in g["params"])
                if n > {MAX_OPTIMIZER_PARAMS}:
                    raise RuntimeError(f"no-training rule: an optimizer step on {{n}} parameters (toys only: <= {MAX_OPTIMIZER_PARAMS})")
                return _orig(self, *a, **k)
            _cls.step = _step
_learn_no_training_guard()
"""

def prelude():
    # Mirror the in-app kernel: the runtime and the pack's modules on sys.path, torch/nn/F imported, and SNAPSHOT_DIR
    # pointing at the pack's snapshots (the app serves them at /learn/snapshots/ for lab.snapshot).
    lines = ["import os, sys, time as _learn_time", f"sys.path.insert(0, {str(RUNTIME_DIR)!r})",
             f"sys.path.insert(0, {str(PACK_PYTHON)!r})",
             f"SNAPSHOT_DIR = {str(SNAPSHOT_DIR)!r}", "os.environ['LEARN_SNAPSHOT_DIR'] = SNAPSHOT_DIR"]
    if MINITORCH:
        lines.append("import minitorch; minitorch.install()")
    lines += ["import torch", "import torch.nn as nn", "import torch.nn.functional as F", "import lab",
              "lab.SNAPSHOT_DIR = SNAPSHOT_DIR", GUARD, "_learn_t0 = _learn_time.perf_counter()"]
    return "\n".join(lines) + "\n"

ELAPSED = "__LEARN_ELAPSED__="

def run_py(code):
    """(ok, output tail, seconds spent in `code` itself — the prelude's imports excluded)."""
    epilogue = f"\nprint({ELAPSED!r} + repr(_learn_time.perf_counter() - _learn_t0), file=sys.stderr)\n"
    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8") as f:
        f.write(prelude() + code + epilogue)
    try:
        r = subprocess.run([PY, f.name], capture_output=True, text=True, encoding="utf-8", errors="replace",
                           env={**os.environ, "PYTHONUTF8": "1"}, timeout=300)
    except subprocess.TimeoutExpired:
        return False, "timed out after 300 s", 300.0
    m = re.search(re.escape(ELAPSED) + r"([0-9.e-]+)", r.stderr)
    elapsed = float(m.group(1)) if m else 0.0
    err = re.sub(re.escape(ELAPSED) + r".*\n?", "", r.stderr)
    return r.returncode == 0, (err or r.stdout)[-400:], elapsed

def viz_errors(spec):
    js = ("import { validateVizSpec } from './src/learn/viz/spec.ts';"
          "const s = JSON.parse(process.argv[1]);"
          "console.log(JSON.stringify(validateVizSpec(s)));")
    r = subprocess.run(["node", "--input-type=module", "-e", js, json.dumps(spec)],
                       cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        return [f"viz validator failed to run: {r.stderr[-300:]}"]
    return json.loads(r.stdout.strip().splitlines()[-1])

def forbidden(code):
    return [label for pattern, label in FORBIDDEN if re.search(pattern, code)]

# ───────────────────────── the checks ─────────────────────────

def check_frontmatter(slug, fm, marks, exs):
    errs = []
    if fm.get("slug") != slug: errs.append("slug mismatch")
    if fm.get("review") not in REVIEW: errs.append("review must be draft|checked|approved")
    if fm.get("tier") not in TIERS: errs.append('tier must be "core" or "term"')
    for k in ("name", "roots"):
        if k in fm: errs.append(f"frontmatter '{k}' was removed in v8 — use '## The name'")
    p, src = fm.get("paper"), fm.get("source")
    if not p and not src: errs.append("missing [paper] (or [source] for a product with no paper, PLAN.md §21)")
    elif p:
        for k in ("title", "authors", "venue", "year"):
            if not p.get(k): errs.append(f"paper.{k} missing")
    else:
        for k in ("title", "by", "url", "year"):
            if not src.get(k): errs.append(f"source.{k} missing")
        if src.get("url") and not str(src["url"]).startswith("https://"): errs.append("source.url must be an https URL")
    for mk in fm.get("code", []):
        if mk not in marks: errs.append(f"code marker '{mk}' not in the reference files")
    if "viz" not in fm: errs.append("missing [viz] (exactly one visual)")
    else: errs += [f"viz: {e}" for e in viz_errors(fm["viz"])]
    errs += check_learning_aids(fm)
    return errs


WHY_WORDS, PRETEST_QUESTION_WORDS, PRETEST_ANSWER_WORDS = 20, 25, 15
KEY_POINTS, KEY_POINT_WORDS = (2, 3), 12
MISTAKE_WRONG_WORDS, MISTAKE_RIGHT_WORDS = 20, 25
EXPLAINERS, EXPLAINER_NOTE_WORDS = (1, 3), 18
EXPLAINER_KINDS = {"video", "article", "interactive", "course", "docs", "code"}


def check_learning_aids(fm):
    """PLAN.md §16: every page has a 'why this matters' line, a question before the page, and
    2-3 key points for 'Explain it back'."""
    errs = []
    why = fm.get("why")
    if not isinstance(why, str) or not why.strip(): errs.append("missing 'why' (why this matters, §16.2 item 7)")
    elif word_count(why) > WHY_WORDS: errs.append(f"'why' is {word_count(why)} words (limit {WHY_WORDS})")
    pre = fm.get("pretest")
    if not isinstance(pre, dict) or not pre.get("question") or not pre.get("answer"):
        errs.append("missing [pretest] with question and answer (§16.1 item 2)")
    else:
        q, a = pre["question"], pre["answer"]
        if not QUESTION_END.search(q.strip()): errs.append("pretest.question must end with '?'")
        if word_count(q) > PRETEST_QUESTION_WORDS: errs.append(f"pretest.question is {word_count(q)} words (limit {PRETEST_QUESTION_WORDS})")
        if word_count(a) > PRETEST_ANSWER_WORDS: errs.append(f"pretest.answer is {word_count(a)} words (limit {PRETEST_ANSWER_WORDS})")
    points = fm.get("key_points")
    lo, hi = KEY_POINTS
    if not isinstance(points, list) or not (lo <= len(points) <= hi) or not all(isinstance(p, str) and p.strip() for p in points):
        errs.append(f"key_points must be {lo}-{hi} strings (§16.1 item 3)")
    else:
        for i, p in enumerate(points):
            if word_count(p) > KEY_POINT_WORDS: errs.append(f"key_points[{i}] is {word_count(p)} words (limit {KEY_POINT_WORDS})")
    mistake = fm.get("mistake")
    if not isinstance(mistake, dict) or not str(mistake.get("wrong", "")).strip() or not str(mistake.get("right", "")).strip():
        errs.append("missing [mistake] with wrong and right (common mistake, PLAN.md §17 item 3)")
    else:
        if word_count(mistake["wrong"]) > MISTAKE_WRONG_WORDS: errs.append(f"mistake.wrong is {word_count(mistake['wrong'])} words (limit {MISTAKE_WRONG_WORDS})")
        if word_count(mistake["right"]) > MISTAKE_RIGHT_WORDS: errs.append(f"mistake.right is {word_count(mistake['right'])} words (limit {MISTAKE_RIGHT_WORDS})")
    errs += check_explainers(fm.get("explainers"))
    return errs

def check_explainers(entries):
    """PLAN.md §20: 1-3 outside explainers, each an https link with a short note."""
    lo, hi = EXPLAINERS
    if not isinstance(entries, list) or not (lo <= len(entries) <= hi):
        return [f"[[explainers]] must list {lo}-{hi} outside explainers (PLAN.md §20)"]
    errs, seen = [], set()
    for i, e in enumerate(entries):
        if not isinstance(e, dict) or not all(str(e.get(k, "")).strip() for k in ("title", "by", "url", "kind", "note")):
            errs.append(f"explainers[{i}] needs title, by, url, kind and note"); continue
        if not re.match(r"^https://\S+$", e["url"]): errs.append(f"explainers[{i}].url must be an https URL")
        if e["url"] in seen: errs.append(f"explainers[{i}] repeats a URL")
        seen.add(e["url"])
        if e["kind"] not in EXPLAINER_KINDS: errs.append(f"explainers[{i}].kind must be one of {sorted(EXPLAINER_KINDS)}")
        if word_count(e["note"]) > EXPLAINER_NOTE_WORDS: errs.append(f"explainers[{i}].note is {word_count(e['note'])} words (limit {EXPLAINER_NOTE_WORDS})")
    return errs

QUESTION_END = re.compile(r"\?[\s*_`'\")\]»”]*$")
BULLET_LINE = re.compile(r"^\s*([-*+•]|\d+[.)])\s+", re.M)

def check_cards(fm, exs):
    """Card rules (design §11.1, PLAN.md §14.2 M1): one message per problem, prefixed with the card index."""
    errs = []
    cards = fm.get("cards", [])
    if len(cards) > MAX_CARDS: errs.append(f"{len(cards)} cards (at most {MAX_CARDS})")
    seen_ids = set()
    for i, c in enumerate(cards):
        kind, front, back = c.get("type"), c.get("front"), c.get("back")
        cid = c.get("id")
        if not isinstance(cid, str) or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", cid):
            errs.append(f"card {i}: needs a stable 'id' (lowercase letters, digits and hyphens)")
        elif cid in seen_ids:
            errs.append(f"card {i}: id '{cid}' is used twice on this page")
        else:
            seen_ids.add(cid)
        if kind in GENERATED_CARD_TYPES:
            errs.append(f"card {i}: type '{kind}' is generated from glossary.toml, never authored"); continue
        if kind not in CARD_TYPES:
            errs.append(f"card {i}: bad type {kind}"); continue
        if not isinstance(front, str) or not isinstance(back, str) or not front.strip() or not back.strip():
            errs.append(f"card {i}: front/back required"); continue
        if kind not in TASK_FRONT_TYPES and BLANK not in front and not QUESTION_END.search(front.strip()):
            errs.append(f"card {i}: the front must be a question (end with '?') or contain a {BLANK} blank")
        if kind in SHORT_BACK_TYPES and word_count(back) > BACK_WORDS:
            errs.append(f"card {i}: a {kind} card's back is {word_count(back)} words (limit {BACK_WORDS})")
        if BULLET_LINE.search(back):
            errs.append(f"card {i}: the back is a list — one fact per card, nothing to recite")
        if kind in EXERCISE_CARD_TYPES and c.get("exercise") not in exs:
            errs.append(f"card {i}: exercise '{c.get('exercise')}' not found")
        if kind == "order":
            items = c.get("items")
            if not isinstance(items, list) or len(items) < 2 or not all(isinstance(x, str) and x.strip() for x in items):
                errs.append(f"card {i}: an order card needs items = [...] (>= 2, in the correct order)")
            elif len(set(items)) != len(items):
                errs.append(f"card {i}: order items must be distinct")
        elif "items" in c:
            errs.append(f"card {i}: 'items' is only for order cards")
        if kind == "picture":
            if not isinstance(c.get("viz"), dict):
                errs.append(f"card {i}: a picture card needs a [cards.viz] table")
            else:
                errs += [f"card {i}: viz: {e}" for e in viz_errors(c["viz"])]
        elif "viz" in c:
            errs.append(f"card {i}: [cards.viz] is only for picture cards")
    return errs

def check_break_it(secs):
    """`## Break it` (design §11.2, optional): 1–2 bullets, each <= 25 words."""
    text = dict(secs).get("Break it")
    if text is None:
        return []
    bullets, stray = [], False
    for ln in text.splitlines():
        if re.match(r"^[-*]\s+", ln):
            bullets.append(re.sub(r"^[-*]\s+", "", ln))
        elif ln.strip() and bullets and ln.startswith((" ", "\t")):
            bullets[-1] += " " + ln.strip()
        elif ln.strip():
            stray = True
    errs = ["'## Break it' must be a bullet list"] if stray else []
    low, high = BREAK_IT_BULLETS
    if not low <= len(bullets) <= high:
        errs.append(f"'## Break it' has {len(bullets)} bullets (expected {low}–{high})")
    for i, bullet in enumerate(bullets, 1):
        n = word_count(bullet)
        if n > BREAK_IT_WORDS:
            errs.append(f"'## Break it' bullet {i} is {n} words (limit {BREAK_IT_WORDS})")
    return errs

def check_shape(fm, secs):
    errs = []
    heads = [h for h, _ in secs]
    for h in heads:
        if h not in SECTIONS: errs.append(f"unexpected section '## {h}' (v8 sections: {', '.join(SECTIONS)})")
    for h in sorted(set(heads)):
        if heads.count(h) > 1: errs.append(f"section '## {h}' appears {heads.count(h)} times")
    known = [SECTIONS.index(h) for h in heads if h in SECTIONS]
    if known != sorted(known): errs.append("sections out of order (expected: " + " → ".join(SECTIONS) + ")")
    required = REQUIRED | ({"Worked example"} if fm.get("tier") == "core" else set())
    for h in SECTIONS:
        if h in required and h not in heads:
            errs.append(f"missing section '## {h}'" + (' (required for tier = "core")' if h == "Worked example" else ""))
    text = dict(secs)
    for h, limit in WORD_LIMITS.items():
        n = word_count(text.get(h, ""))
        if n > limit: errs.append(f"'## {h}' is {n} words (limit {limit})")
    total = sum(word_count(text.get(h, "")) for h in EXPLAIN_SECTIONS)
    if total > EXPLAIN_LIMIT: errs.append(f"Explain (sentence + picture + how + name) is {total} words (limit {EXPLAIN_LIMIT})")
    if "Picture it" in text and "breaks down where" not in prose(text["Picture it"]).lower():
        errs.append("'## Picture it' must say where the analogy breaks down (\"Breaks down where: …\")")
    for ln in text.get("The name", "").splitlines():
        if ln.strip() and not re.match(r"^\s*[-*]\s+", ln):
            errs.append("'## The name' must be a bullet list, one bullet per term")
            break
    for block in FENCE.findall(text.get("How it works", "")):
        n = len([ln for ln in fence_body(block).splitlines() if ln.strip()])
        if n > HOW_CODE_LINES: errs.append(f"'## How it works' quotes {n} code lines (limit {HOW_CODE_LINES})")
    real = text.get("Real code", "")
    if real:
        blocks = FENCE.findall(real)
        prose_words = word_count(FENCE.sub("", real))
        code_lines = sum(len([ln for ln in fence_body(b).splitlines() if ln.strip()]) for b in blocks)
        if not blocks: errs.append("'## Real code' needs one fenced code block (real library code, not run)")
        if code_lines > REAL_CODE_LINES: errs.append(f"'## Real code' is {code_lines} code lines (limit {REAL_CODE_LINES})")
        if prose_words > REAL_CODE_WORDS: errs.append(f"'## Real code' has {prose_words} words of prose (limit {REAL_CODE_WORDS})")
    worked = text.get("Worked example", "")
    visible = FENCE.sub("", worked).strip()
    n = len([ln for ln in visible.splitlines() if ln.strip()])
    if n > WORKED_LINES: errs.append(f"'## Worked example' is {n} lines (limit {WORKED_LINES})")
    if visible and python_block(worked, "check") is None:
        errs.append("'## Worked example' needs a hidden ```python check block that recomputes its numbers")
    return errs

def check_formulas(slug, secs, order, cur, notation):
    errs = []
    text = dict(secs)
    reading = "\n\n".join(text.get(h, "") for h in SECTIONS if h not in ("Real code", "Try it", "Break it", "Exercises"))
    prompts = "\n\n".join(prompt for prompt, _ in exercises(text.get("Exercises", "")).values())
    visible = strip_code(reading + "\n\n" + prompts)
    displays = list(DISPLAY_MATH.finditer(visible))
    if len(displays) > 1: errs.append(f"{len(displays)} display formulas ($$…$$) — at most one per page")
    for m in displays:
        if not re.sub(r"^[\s*_]+", "", visible[m.end():]).startswith("In words:"):
            errs.append('a $$…$$ formula must be followed by a paragraph starting "In words:"')
    rf = order.get("reading-formulas")
    if rf and order.get(slug, 0) < rf and "$" in visible:
        errs.append("uses $ math before 'reading-formulas' in the path (code and words only here)")
    allowed = {slug} | transitive_needs(cur, slug)
    spans, outside = math_spans(visible), prose(visible)
    for sym in notation:
        hit = (sym.get("math") and any(re.search(sym["math"], s) for s in spans)) or \
              (sym.get("text") and re.search(sym["text"], outside))
        if not hit:
            continue
        if sym["owner"] == "none":
            errs.append(f"notation: uses {sym['symbol']}, which no page teaches")
        elif sym["owner"] not in allowed:
            errs.append(f"notation: uses {sym['symbol']} before its owner page '{sym['owner']}' (not in this page's transitive needs)")
    return errs

def check_runtime(slug, by_id, secs):
    """Try it, the worked-example check, exercises, and the no-training rule."""
    errs = []
    text = dict(secs)
    worked_check = python_block(text.get("Worked example", ""), "check")
    if worked_check is not None:
        ok, out, _ = run_py(worked_check)
        if not ok: errs.append(f"worked example check FAILS: {out}")
    snippet = python_block(text.get("Try it", ""))
    if snippet is None:
        errs.append("missing '## Try it' section with a ```python block (seeds this concept's notebook)")
    elif not snippet.strip():
        errs.append("'## Try it' python block is empty")
    else:
        n = len(code_lines(snippet))
        if n > TRY_IT_LINES: errs.append(f"'## Try it' is {n} code lines (limit {TRY_IT_LINES})")
        errs += [f"'## Try it' references {label}" for label in forbidden(snippet)]
        ok, out, seconds = run_py(snippet)
        if not ok: errs.append(f"'## Try it' snippet fails to run: {out}")
        elif MINITORCH and seconds > TRY_IT_SECONDS:
            errs.append(f"'## Try it' takes {seconds:.2f} s under minitorch (limit {TRY_IT_SECONDS:.0f} s)")
    exs = exercises(text.get("Exercises", ""))
    if by_id[slug]["kind"] == "project" and not exs: errs.append("project concept needs an exercise")
    for ex_id, (_, b) in exs.items():
        if not {"starter", "solution", "test"} <= b.keys():
            errs.append(f"exercise {ex_id}: needs python, python solution, python test blocks"); continue
        n = len(code_lines(b["solution"]))
        if n > SOLUTION_LINES: errs.append(f"exercise {ex_id}: solution is {n} lines (limit {SOLUTION_LINES})")
        errs += [f"exercise {ex_id} references {label}" for label in forbidden("\n".join(b.values()))]
        ok, out, _ = run_py(b["solution"] + "\n" + b["test"])
        if not ok: errs.append(f"exercise {ex_id}: solution FAILS test: {out}")
        ok, _, _ = run_py(b["starter"] + "\n" + b["test"])
        if ok: errs.append(f"exercise {ex_id}: starter PASSES test (test too weak)")
    return errs

def check(slug, cur, ctx):
    """(errors, warnings) for one concept."""
    by_id = {c["id"]: c for c in cur["concept"]}
    path = PACK / "concepts" / slug / "concept.md"
    if slug not in by_id:
        return [f"unknown slug {slug}"], []
    if not path.exists():
        return ["concept.md missing"]
    try:
        fm, body = parse(path)
    except Exception as e:
        return [f"frontmatter: {e}"]
    secs = sections(body)
    exs = exercises(dict(secs).get("Exercises", ""))
    card_errs = check_cards(fm, exs)
    errs = check_frontmatter(slug, fm, ctx["marks"], exs)
    errs += card_errs
    errs += check_shape(fm, secs)
    errs += check_break_it(secs)
    errs += check_formulas(slug, secs, ctx["order"], cur, ctx["notation"])
    errs += check_runtime(slug, by_id, secs)
    return errs

# ───────────────────────── abbreviations ─────────────────────────

def strip_markup(text):
    """Emphasis and code markers removed, so "**w**ord **t**oken" reads as "word token"."""
    return re.sub(r"[*_`]", "", text)

def visible_text(body):
    """Body text the learner actually reads: hidden `solution` / `test` / `check` blocks are dropped,
    so an expansion buried in a hidden block can't satisfy the first-use rule."""
    return re.sub(r"```python[ \t]+(?:solution|test|check)\n.*?```", "", body, flags=re.S)

def check_abbreviations():
    """Every abbreviation must be spelled out by the first concept (in path order) that uses it."""
    entries = tomllib.loads((PACK / "abbreviations.toml").read_text(encoding="utf-8"))["abbr"]
    rank = path_order(load_curriculum())
    order = []
    for cid in sorted(rank, key=rank.get):
        path = PACK / "concepts" / cid / "concept.md"
        if path.exists():
            _, body = parse(path)
            order.append((cid, strip_markup(visible_text(body))))
    # `exact` entries ignore $…$ math, where the same letters are a symbol (PPO's L^CLIP), not the name.
    prose_of = {cid: INLINE_MATH.sub(" ", DISPLAY_MATH.sub(" ", text)) for cid, text in order}
    problems = []
    for entry in entries:
        abbr, expansion = entry["abbr"], entry["expansion"]
        # All-caps abbreviations match any case ("gpu"), unless `exact = true` (CLIP vs the verb "clip").
        exact = entry.get("exact", False)
        caseless = abbr.isupper() and not exact
        needle = re.compile(r"(?<![A-Za-z0-9_])" + re.escape(abbr) + r"(?![A-Za-z0-9_])", re.I if caseless else 0)
        first = next(((cid, text) for cid, text in order
                      if needle.search(prose_of[cid] if exact else text)), None)
        if first is None:
            continue  # unused: fine, the list is a superset
        cid, text = first
        if expansion.lower().replace("-", " ") not in text.lower().replace("-", " "):
            problems.append((cid, abbr, expansion))
    return problems

# ───────────────────────── main ─────────────────────────

FLAGS = {"--minitorch", "--all", "--abbrev", "--rebuilds"}

# ───────────────────────── rebuild from memory (PLAN.md §17 item 5) ─────────────────────────

REBUILD_PROMPT_WORDS, REBUILD_HINT_WORDS, REBUILD_HINTS, REBUILD_SOLUTION_LINES = 70, 30, (1, 3), 25

def rebuild_files():
    return sorted((PACK / "rebuilds").glob("*.md"))

def check_rebuild(path, cur, order):
    """A rebuild task: frontmatter, word limits, and (like an exercise) the starter fails its test
    while the solution passes it."""
    errs = []
    try:
        fm, body = parse(path)
    except (ValueError, tomllib.TOMLDecodeError) as e:
        return [f"bad frontmatter: {e}"]
    if fm.get("id") != path.stem: errs.append(f"id must match the file name ('{path.stem}')")
    if fm.get("phase") not in {s["phase"] for s in cur["step"]}: errs.append(f"phase {fm.get('phase')!r} is not a curriculum phase")
    if not str(fm.get("title", "")).strip(): errs.append("missing title")
    pages = fm.get("pages")
    if not isinstance(pages, list) or not pages: errs.append("pages must list the page slugs it draws on")
    else: errs += [f"page '{p}' is not in curriculum.toml" for p in pages if p not in order]
    hints = fm.get("hints")
    lo, hi = REBUILD_HINTS
    if not isinstance(hints, list) or not (lo <= len(hints) <= hi) or not all(isinstance(h, str) and h.strip() for h in hints):
        errs.append(f"hints must be {lo}-{hi} strings")
    else:
        errs += [f"hints[{i}] is {word_count(h)} words (limit {REBUILD_HINT_WORDS})" for i, h in enumerate(hints) if word_count(h) > REBUILD_HINT_WORDS]
    prompt = body.split("```", 1)[0].strip()
    if not prompt: errs.append("missing the task text before the code")
    elif word_count(prompt) > REBUILD_PROMPT_WORDS: errs.append(f"task text is {word_count(prompt)} words (limit {REBUILD_PROMPT_WORDS})")
    starter, solution, test = python_block(body), python_block(body, "solution"), python_block(body, "test")
    if None in (starter, solution, test):
        return errs + ["needs python, python solution and python test blocks"]
    n = len(code_lines(solution))
    if n > REBUILD_SOLUTION_LINES: errs.append(f"solution is {n} lines (limit {REBUILD_SOLUTION_LINES})")
    errs += [f"references {label}" for label in forbidden(starter + solution + test)]
    ok, out, _ = run_py(solution + "\n" + test)
    if not ok: errs.append(f"solution FAILS test: {out}")
    ok, _, _ = run_py(starter + "\n" + test)
    if ok: errs.append("starter PASSES test (test too weak)")
    return errs

def run_rebuild_checks(cur, order):
    files = rebuild_files()
    bad = 0
    for path in files:
        errs = check_rebuild(path, cur, order)
        print(("FAIL " if errs else "OK   ") + f"rebuild:{path.stem}")
        for x in errs: print("     - " + x)
        bad += bool(errs)
    print(f"{len(files)} rebuild(s) checked: {len(files) - bad} passed, {bad} failed")
    return bad

def main(args):
    unknown_flags = [a for a in args if a.startswith("--") and a not in FLAGS]
    if unknown_flags:
        sys.exit(f"unknown flag(s): {' '.join(unknown_flags)}")
    if "--abbrev" in args:
        problems = check_abbreviations()
        for cid, abbr, expansion in problems:
            print(f"FAIL {cid}: first use of '{abbr}' does not spell it out ('{expansion}')")
        print(f"{len(problems)} abbreviation(s) unexplained at first use")
        sys.exit(1 if problems else 0)
    cur = load_curriculum()
    order = path_order(cur)
    ctx = {"marks": markers(), "order": order, "notation": load_notation()}
    slugs = [a for a in args if not a.startswith("--")]
    if "--rebuilds" in args and not slugs and "--all" not in args:
        sys.exit(1 if run_rebuild_checks(cur, order) else 0)
    if "--all" in args:
        slugs = sorted(order, key=order.get)
        ids = {c["id"] for c in cur["concept"]}
        retired = [p.parent.name for p in (PACK / "concepts").glob("*/concept.md") if p.parent.name not in ids]
        if retired:
            print(f"note: skipped {len(retired)} retired page folder(s) not in curriculum.toml (merged or cut ids)")
    bad = 0
    for s in slugs:
        errs = check(s, cur, ctx)
        print(("FAIL " if errs else "OK   ") + s)
        for x in errs: print("     - " + x)
        bad += bool(errs)
    print(f"{len(slugs)} checked: {len(slugs) - bad} passed, {bad} failed")
    if "--all" in args or "--rebuilds" in args:
        bad += run_rebuild_checks(cur, order)
    sys.exit(1 if bad else 0)

if __name__ == "__main__":
    main(sys.argv[1:])
