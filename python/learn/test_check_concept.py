"""pytest for the v9 card rules in `check_concept.py` (PLAN.md §14.2 M1, design §11.1).

    .venv-torch/bin/python -m pytest python/learn/test_check_concept.py
"""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(__file__))
import check_concept as cc  # noqa: E402


_card_ids = iter(range(10_000))


def card(**fields):
    return {"id": f"c{next(_card_ids)}", "type": "name", "front": "Why is it called softmax?", "back": "A smooth max.", **fields}


def errors(cards, exercises=None):
    return cc.check_cards({"cards": cards}, exercises or {})


def test_good_cards_pass():
    assert errors([
        card(),
        card(type="predict", front="softmax([0, 0]) = ▢", back="[0.5, 0.5]"),
        card(type="order", front="In what order do these run?", back="a, b", items=["a", "b"]),
    ]) == []


def test_front_must_be_a_question_or_blank():
    assert errors([card(front="Softmax turns scores into probabilities.")]) == [
        "card 0: the front must be a question (end with '?') or contain a ▢ blank"]
    assert errors([card(front="What is *softmax?*")]) == []          # trailing emphasis is fine
    assert errors([card(type="code", front="Complete `softmax`.", exercise="ex")], {"ex": ("", {})}) == []


def test_back_word_limit_applies_to_name_why_predict():
    long_back = " ".join(["word"] * 16)
    assert errors([card(type="why", back=long_back)]) == ["card 0: a why card's back is 16 words (limit 15)"]
    assert errors([card(type="fact", back=long_back)]) == []


def test_no_lists_on_a_back():
    assert errors([card(type="fact", back="- one\n- two")]) == [
        "card 0: the back is a list — one fact per card, nothing to recite"]


def test_at_most_three_cards():
    assert errors([card()] * 4)[0] == "4 cards (at most 3)"


def test_new_type_fields():
    assert errors([card(type="order", front="Order?", back="a")]) == [
        "card 0: an order card needs items = [...] (>= 2, in the correct order)"]
    assert errors([card(type="bug", front="What is wrong?", exercise="missing")]) == [
        "card 0: exercise 'missing' not found"]
    assert errors([card(type="picture", front="Which token?")]) == [
        "card 0: a picture card needs a [cards.viz] table"]
    assert errors([card(type="term")]) == [
        "card 0: type 'term' is generated from glossary.toml, never authored"]
    assert errors([card(items=["a", "b"])]) == ["card 0: 'items' is only for order cards"]


def test_picture_viz_is_validated():
    ok = card(type="picture", front="Which is largest?",
              viz={"primitive": "distribution", "params": {"labels": ["a", "b"], "logits": [1.0, 2.0]}})
    assert errors([ok]) == []
    bad = card(type="picture", front="Which is largest?", viz={"primitive": "nope"})
    assert errors([bad]) and all(e.startswith("card 0: viz:") for e in errors([bad]))


V7_PAGE = """+++
slug = "demo"
review = "draft"
name = "Demo"

[[cards]]
id = "c0"
type = "name"
front = "Demo is a thing."
back = "A thing."
+++

## Explain
Old shape.
"""


@pytest.fixture
def v7_pack(tmp_path, monkeypatch):
    page = tmp_path / "concepts" / "demo" / "concept.md"
    page.parent.mkdir(parents=True)
    page.write_text(V7_PAGE)
    monkeypatch.setattr(cc, "PACK", tmp_path)
    cur = {"step": [{"n": 1, "uses": ["demo"]}], "concept": [{"id": "demo", "needs": [], "kind": "math"}]}
    return cur


def test_a_v7_shaped_page_fails_the_ordinary_rules(v7_pack):
    errs = cc.check("demo", v7_pack, {"marks": set(), "order": {"demo": 1}, "notation": []})
    assert "frontmatter 'name' was removed in v8 — use '## The name'" in errs
    assert "card 0: the front must be a question (end with '?') or contain a ▢ blank" in errs


# PLAN.md §16: why this matters, a question before the page, and key points.
def aids(**fields):
    base = {
        "why": "It turns scores into probabilities.",
        "pretest": {"question": "Does adding 100 to every score change softmax?", "answer": "No."},
        "key_points": ["Exponentiate, then divide by the total", "The largest score gets the most"],
        "mistake": {"wrong": "Softmax keeps only the largest score.", "right": "Every score gets a share; the largest gets the most."},
        "explainers": [{"title": "Softmax, visually", "by": "A Teacher", "url": "https://example.org/softmax", "kind": "video", "note": "Shows the shares move."}],
    }
    base.update(fields)
    return cc.check_learning_aids(base)


def test_learning_aids_pass():
    assert aids() == []


def test_learning_aids_are_required():
    errs = cc.check_learning_aids({})
    assert any("why" in e for e in errs) and any("pretest" in e for e in errs) and any("key_points" in e for e in errs)
    assert any("[mistake]" in e for e in errs)
    assert any("[[explainers]]" in e for e in errs)


def test_learning_aid_limits():
    assert any("21 words" in e for e in aids(why=" ".join(["word"] * 21)))
    assert any("must end with '?'" in e for e in aids(pretest={"question": "Tell me", "answer": "No."}))
    assert any("key_points must be" in e for e in aids(key_points=["only one"]))
    assert any("key_points[0] is 13 words" in e for e in aids(key_points=[" ".join(["w"] * 13), "fine"]))
    assert any("mistake.wrong is 21 words" in e for e in aids(mistake={"wrong": " ".join(["w"] * 21), "right": "Fine."}))
    assert any("mistake.right is 26 words" in e for e in aids(mistake={"wrong": "Fine.", "right": " ".join(["w"] * 26)}))
    assert any("[mistake]" in e for e in aids(mistake={"wrong": "Only one side."}))


# PLAN.md §17 item 5: rebuild-from-memory tasks are checked like exercises.
def test_rebuild_passes_and_bad_rebuild_is_reported(tmp_path):
    cur = cc.load_curriculum()
    order = cc.path_order(cur)
    assert cc.check_rebuild(cc.PACK / "rebuilds" / "quantize.md", cur, order) == []
    bad = tmp_path / "broken.md"
    bad.write_text('+++\nid = "other"\nphase = 99\ntitle = "T"\npages = ["nope"]\nhints = []\n+++\n\nWrite it.\n\n'
                   '```python\ndef f():\n    return 1\n```\n```python solution\ndef f():\n    return 1\n```\n```python test\nassert f() == 1\n```\n')
    errs = cc.check_rebuild(bad, cur, order)
    assert "id must match the file name ('broken')" in errs
    assert "phase 99 is not a curriculum phase" in errs
    assert "page 'nope' is not in curriculum.toml" in errs
    assert "hints must be 1-3 strings" in errs
    assert "starter PASSES test (test too weak)" in errs


def test_cards_need_a_unique_stable_id():
    no_id = {"type": "name", "front": "Why?", "back": "B."}
    assert any("stable 'id'" in e for e in errors([no_id]))
    twice = [card(id="same"), card(id="same")]
    assert any("used twice" in e for e in errors(twice))
