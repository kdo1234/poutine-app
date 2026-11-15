"""`check_concept.check_break_it`: the optional `## Break it` section (design doc §11.2)."""

import check_concept as cc


def secs(body):
    return [("Try it", "```python\nx = 1\n```"), ("Break it", body)]


def test_absent_section_is_fine():
    assert cc.check_break_it([("Try it", "")]) == []


def test_one_or_two_short_bullets_pass():
    assert cc.check_break_it(secs("- Delete the `- max` and set a score to 1000: what prints?\n")) == []
    assert cc.check_break_it(secs("- First prompt.\n- Second prompt,\n  wrapped onto a second line.\n")) == []


def test_bullet_count_is_1_to_2():
    assert cc.check_break_it(secs("")) == ["'## Break it' has 0 bullets (expected 1–2)"]
    assert cc.check_break_it(secs("- a\n- b\n- c\n")) == ["'## Break it' has 3 bullets (expected 1–2)"]


def test_each_bullet_is_at_most_25_words():
    long = "- " + " ".join(["word"] * 26)
    assert cc.check_break_it(secs(long)) == ["'## Break it' bullet 1 is 26 words (limit 25)"]


def test_prose_outside_bullets_is_rejected():
    assert cc.check_break_it(secs("Try this:\n- a\n")) == ["'## Break it' must be a bullet list"]


def test_break_it_sits_between_try_it_and_exercises():
    order = cc.SECTIONS
    assert order.index("Try it") < order.index("Break it") < order.index("Exercises")
