"""`check_concept.check_explainers`: the page's 1-3 outside explainers (PLAN.md §20)."""

import check_concept as cc


def entry(**over):
    e = {"title": "Softmax, visually", "by": "A Teacher", "url": "https://example.org/softmax", "kind": "video", "note": "Shows the shares move."}
    e.update(over)
    return e


def test_one_to_three_good_entries_pass():
    assert cc.check_explainers([entry()]) == []
    assert cc.check_explainers([entry(), entry(url="https://example.org/b"), entry(url="https://example.org/c")]) == []


def test_count_is_1_to_3():
    assert cc.check_explainers(None) == ["[[explainers]] must list 1-3 outside explainers (PLAN.md §20)"]
    four = [entry(url=f"https://example.org/{i}") for i in range(4)]
    assert cc.check_explainers(four) == ["[[explainers]] must list 1-3 outside explainers (PLAN.md §20)"]


def test_fields_url_kind_note_and_repeats():
    assert cc.check_explainers([entry(by="")]) == ["explainers[0] needs title, by, url, kind and note"]
    assert cc.check_explainers([entry(url="http://example.org")]) == ["explainers[0].url must be an https URL"]
    assert cc.check_explainers([entry(), entry()]) == ["explainers[1] repeats a URL"]
    assert "kind must be one of" in cc.check_explainers([entry(kind="podcast")])[0]
    assert cc.check_explainers([entry(note=" ".join(["w"] * 19))]) == ["explainers[0].note is 19 words (limit 18)"]
