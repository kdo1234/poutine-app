"""Tests for app_basics.py (Software course, steps 200-202 and 210): each function's key claim,
under real PyTorch and under minitorch (the `M` fixture below runs every test twice; only apis.py,
which app_basics imports, touches torch). Nothing here calls the network.

Run:  python -m pytest packs/ai/python/tests/test_app_basics.py
"""

import contextlib
import importlib
import json
import os
import re
import sys
import time
from types import SimpleNamespace

import pytest

from lesson_backends import LEARN, known_concept_ids

import minitorch  # noqa: E402  (lesson_backends put python/learn on sys.path)

_LOADED = {}


def _load(backend):
    """Import app_basics.py (and apis.py) afresh with `torch` = real torch or minitorch."""
    if backend in _LOADED:
        return _LOADED[backend]
    saved = {n: sys.modules.pop(n) for n in ("app_basics", "apis") if n in sys.modules}
    try:
        ctx = minitorch.as_torch() if backend == "minitorch" else contextlib.nullcontext()
        with ctx:
            ab = importlib.import_module("app_basics")
    finally:
        for n in ("app_basics", "apis"):
            sys.modules.pop(n, None)
        sys.modules.update(saved)
    ns = SimpleNamespace(ab=ab, name=backend)
    _LOADED[backend] = ns
    return ns


@pytest.fixture(scope="module", params=["torch", "minitorch"])
def M(request):
    return _load(request.param)


def errs(exc):
    return [(e["loc"], e["type"]) for e in exc.errors()]


# ================================================================== the running example

def test_support_bot_answers_from_the_refund_doc(M):
    ab = M.ab
    answer, trace = ab.support_bot(ab.QUESTION)
    assert answer == {"text": ab.DOCS["refunds.md"], "sources": ["refunds.md"]}
    assert [step for step, _ in trace] == ["validate input", "retrieve", "model call + validate output"]
    assert trace[1][1] == ["refunds.md"]


def test_support_bot_rejects_an_empty_question(M):
    ab = M.ab
    with pytest.raises(ab.ValidationError) as e:
        ab.support_bot("")
    assert errs(e.value) == [(("text",), "string_too_short")]


def test_retrieve_and_unknown_question(M):
    ab = M.ab
    assert ab.retrieve("When will my order ship?") == ["shipping.md"]
    assert ab.retrieve("zebra") == []
    answer, _ = ab.support_bot("zebra")
    assert answer == {"text": "I don't know.", "sources": []}


# ================================================================== pydantic

def test_validate_converts_like_pydantic_lax_mode(M):
    ab = M.ab
    spec = {"days": int}
    for good in ["30", " 30 ", "30.0", 30.0, 30, True]:
        assert ab.validate({"days": good}, spec)["days"] == (1 if good is True else 30)
    for bad, kind in [(30.5, "int_from_float"), ("thirty", "int_parsing"), (None, "int_type")]:
        with pytest.raises(ab.ValidationError) as e:
            ab.validate({"days": bad}, spec)
        assert errs(e.value) == [(("days",), kind)]


def test_validate_collects_every_error_once(M):
    ab = M.ab
    with pytest.raises(ab.ValidationError) as e:
        ab.validate({"text": 3, "sources": ["refunds.md", 5]}, ab.ANSWER, "Answer")
    assert errs(e.value) == [(("text",), "string_type"), (("sources", 1), "string_type")]
    assert str(e.value).splitlines()[0] == "2 validation errors for Answer"
    with pytest.raises(ab.ValidationError) as e:
        ab.validate({"text": "hi"}, ab.ANSWER, "Answer")
    assert str(e.value) == "1 validation error for Answer\nsources\n  Field required [type=missing]"


def test_int_is_not_turned_into_a_string_and_a_str_is_not_a_list(M):
    ab = M.ab
    with pytest.raises(ab.ValidationError) as e:
        ab.validate({"text": "hi", "sources": "refunds.md"}, ab.ANSWER)
    assert errs(e.value) == [(("sources",), "list_type")]


def test_min_length_rules(M):
    ab = M.ab
    with pytest.raises(ab.ValidationError) as e:
        ab.validate({"text": "", "sources": []}, ab.STRICT_ANSWER)
    assert errs(e.value) == [(("text",), "string_too_short"), (("sources",), "too_short")]
    assert ab.validate({"text": "a", "sources": ["b"]}, ab.STRICT_ANSWER) == {"text": "a", "sources": ["b"]}


def test_json_round_trip_and_schema(M):
    ab = M.ab
    a = ab.validate_json('{"text": "hi", "sources": ["refunds.md"]}', ab.ANSWER)
    assert ab.dump_json(a) == '{"text":"hi","sources":["refunds.md"]}'
    with pytest.raises(ab.ValidationError) as e:
        ab.validate_json('{"text": "hi", sources', ab.ANSWER)
    assert errs(e.value) == [((), "json_invalid")]
    assert ab.json_schema(ab.ANSWER, "Answer") == {
        "properties": {"text": {"title": "Text", "type": "string"},
                       "sources": {"items": {"type": "string"}, "title": "Sources", "type": "array"}},
        "required": ["text", "sources"], "title": "Answer", "type": "object"}


def test_parity_with_real_pydantic_when_installed():
    """The toy's errors and schema match the real library for every case it covers (skipped
    where Pydantic isn't installed, e.g. the torch venv; it was run against Pydantic 2.13)."""
    pydantic = pytest.importorskip("pydantic")
    ab = _load("torch").ab

    class Answer(pydantic.BaseModel):
        text: str
        sources: list[str]

    class Strict(pydantic.BaseModel):
        text: str = pydantic.Field(min_length=1)
        sources: list[str] = pydantic.Field(min_length=1)

    class Days(pydantic.BaseModel):
        days: int

    assert json.dumps(Answer.model_json_schema()) == json.dumps(ab.json_schema(ab.ANSWER, "Answer"))
    assert json.dumps(Strict.model_json_schema()) == json.dumps(ab.json_schema(ab.STRICT_ANSWER, "Strict"))
    cases = [(Answer, ab.ANSWER, d) for d in [{"text": "x"}, {"text": 3, "sources": ["a", 5]}, {}, "no"]]
    cases += [(Strict, ab.STRICT_ANSWER, {"text": "", "sources": []})]
    cases += [(Days, {"days": int}, {"days": v}) for v in ["30", 30.0, 30.5, "30.0", True, "thirty", None]]
    for model, spec, data in cases:
        try:
            real = model.model_validate(data).model_dump()
        except pydantic.ValidationError as e:
            real = [(x["loc"], x["type"], x["msg"]) for x in e.errors()]
        try:
            mine = ab.validate(data, spec, model.__name__)
        except ab.ValidationError as e:
            mine = [(x["loc"], x["type"], x["msg"]) for x in e.errors()]
        assert real == mine, data


# ================================================================== structured output

def test_retry_sends_the_error_back_then_succeeds(M):
    ab = M.ab
    model = ab.scripted_model(['{"text": "Refunds within 30 days."}',
                               '{"text": "Refunds within 30 days.", "sources": ["refunds.md"]}'])
    answer, attempts = ab.ask_typed(model, ab.QUESTION, ab.ANSWER)
    assert attempts == 2 and answer["sources"] == ["refunds.md"]
    first, second = model.calls
    assert len(first) == 2 and '"required": ["text", "sources"]' in first[0]["content"]
    assert len(second) == 4 and second[2]["role"] == "assistant"
    assert "sources\n  Field required [type=missing]" in second[3]["content"]


def test_retry_gives_up_after_max_retries(M):
    ab = M.ab
    model = ab.scripted_model(["Sure! Here it is.", "not json", '{"text": 1}'])
    with pytest.raises(ab.ValidationError) as e:
        ab.ask_typed(model, ab.QUESTION, ab.ANSWER, max_retries=2)
    assert len(model.calls) == 3
    assert errs(e.value) == [(("text",), "string_type"), (("sources",), "missing")]
    model = ab.scripted_model(["oops", "oops"])
    with pytest.raises(ab.ValidationError):
        ab.ask_typed(model, ab.QUESTION, ab.ANSWER, max_retries=0)
    assert len(model.calls) == 1


# ================================================================== litellm

def test_one_call_three_request_shapes_one_reply_shape(M):
    ab = M.ab
    providers = ab.default_providers()
    msgs = [{"role": "system", "content": "Answer from the docs."}, {"role": "user", "content": ab.QUESTION}]
    replies = {p: ab.completion(f"{p}/example-model", msgs, 50, providers) for p in ("openai", "anthropic", "ollama")}
    for r in replies.values():
        assert r["choices"][0]["message"]["content"] == ab.REFUND_TEXT
        assert r["choices"][0]["finish_reason"] == "stop"
        assert r["usage"] == {"prompt_tokens": 1000, "completion_tokens": 100, "total_tokens": 1100}
    sent = {p: providers[p].bodies[0] for p in providers}
    assert sent["openai"]["messages"][0]["role"] == "system" and sent["openai"]["max_completion_tokens"] == 50
    assert sent["anthropic"]["system"] == "Answer from the docs." and sent["anthropic"]["max_tokens"] == 50
    assert all(m["role"] != "system" for m in sent["anthropic"]["messages"])
    assert sent["ollama"]["options"] == {"num_predict": 50}
    assert sent["anthropic"]["model"] == "example-model"          # the "anthropic/" prefix is stripped


def test_finish_reasons_map_to_openai_names(M):
    ab = M.ab
    raw = {"type": "message", "model": "m", "content": [{"type": "text", "text": "Ref"}],
           "stop_reason": "max_tokens", "usage": {"input_tokens": 5, "output_tokens": 1}}
    assert ab.to_openai("anthropic", raw)["choices"][0]["finish_reason"] == "length"


def test_completion_cost(M):
    ab = M.ab
    r = ab.completion("anthropic/example-model", [{"role": "user", "content": "hi"}])
    assert round(ab.completion_cost(r, "anthropic/example-model"), 6) == 0.0045   # 1000*3/1e6 + 100*15/1e6
    r = ab.completion("openai/example-model", [{"role": "user", "content": "hi"}])
    assert round(ab.completion_cost(r, "openai/example-model"), 6) == 0.003


# ================================================================== gateway

def gateway(ab, down=(), budget=0.01, cache=True):
    providers = {p: ab.fake_provider(p, down=p in down) for p in ("openai", "anthropic", "ollama")}
    return ab.Gateway({"fast": "openai/example-model", "backup": "anthropic/example-model"},
                      {"sk-team-a": {"max_budget": budget}}, fallbacks={"fast": ["backup"]},
                      providers=providers, cache=cache)


def test_budget_is_checked_before_each_call(M):
    ab = M.ab
    gw = gateway(ab, down=["openai"])                           # every call falls back to anthropic
    statuses = [gw.chat("sk-team-a", "fast", ab.ask(n))[0] for n in range(5)]
    assert statuses == [200, 200, 200, 400, 400]                # before call 3 the spend is 0.009 < 0.01
    spend = [round(sum(c for *_, c in gw.log[:i + 1]), 4) for i in range(5)]
    assert spend == [0.0045, 0.009, 0.0135, 0.0135, 0.0135]    # so spend ends above the budget
    assert round(gw.keys["sk-team-a"]["spend"], 4) == 0.0135


def test_spend_can_pass_the_budget_by_one_call(M):
    ab = M.ab
    gw = gateway(ab, budget=0.006)                              # openai up: 0.003 per call
    statuses = [gw.chat("sk-team-a", "fast", ab.ask(n))[0] for n in range(3)]
    assert statuses == [200, 200, 400]                          # 0.006 is not below 0.006: refused
    assert round(gw.keys["sk-team-a"]["spend"], 4) == 0.006 and gw.log[0][2] == "fast"


def test_fallback_cache_and_bad_key(M):
    ab = M.ab
    gw = gateway(ab, down=["openai"])
    status, reply = gw.chat("sk-team-a", "fast", ab.ask(1))
    assert status == 200 and gw.log[-1][2] == "backup"
    assert gw.chat("sk-team-a", "fast", ab.ask(1)) == (200, reply) and gw.log[-1][2:] == ("cache", 200, 0.0)
    assert gw.chat("sk-nope", "fast", ab.ask(1))[0] == 401
    gw = gateway(ab, down=["openai", "anthropic"])
    assert gw.chat("sk-team-a", "fast", ab.ask(1))[0] == 503


# ================================================================== self-hosted serving

def test_gpu_hour_arithmetic(M):
    ab = M.ab
    assert 2000 * 3600 == 7_200_000
    assert round(ab.self_host_price(4.0, 2000), 2) == 0.56
    assert round(ab.self_host_price(4.0, 2000, busy=0.25), 2) == 2.22
    assert round(ab.break_even_busy(4.0, 2000, 1.0), 2) == 0.56
    assert ab.self_host_price(4.0, 2000, 0.5) == 2 * ab.self_host_price(4.0, 2000)


def test_prefix_cache_counts_shared_tokens_once(M):
    ab = M.ab
    system = "You are the support bot . Answer from the docs ."   # 11 words
    prompts = [system + " refund policy ?", system + " shipping time ?", system + " warranty ?"]
    assert ab.prefill_tokens(prompts, prefix_cache=False) == 14 + 14 + 13
    assert ab.prefill_tokens(prompts) == 11 + 3 + 3 + 2
    assert ab.prefill_tokens([]) == 0


# ================================================================== the file itself

def test_everything_is_fast(M):
    ab = M.ab
    t0 = time.perf_counter()
    ab.support_bot(ab.QUESTION)
    gw = gateway(ab, down=["openai"])
    for n in range(20):
        gw.chat("sk-team-a", "fast", ab.ask(n))
    assert time.perf_counter() - t0 < 1.0


MARKER = re.compile(r"#\s*<(/?)concept:([^>]*)>")
PAGES = {"ai-app-overview", "pydantic", "structured-output-validation", "litellm", "llm-gateway",
         "self-hosted-serving"}


def test_markers_well_formed():
    ids = known_concept_ids()
    stack, seen = [], set()
    with open(os.path.join(LEARN, "app_basics.py"), encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            if not re.match(r"\s*#\s*</?concept:", line):
                continue
            m = MARKER.search(line)
            assert m and line.strip() == m.group(0), f"line {n}: {line!r}"
            closing, cid = m.group(1) == "/", m.group(2)
            assert cid in ids, f"line {n}: unknown concept id {cid!r}"
            if closing:
                assert stack and stack[-1][0] == cid, f"line {n}: unbalanced close {cid}"
                assert n - stack[-1][1] > 1, f"line {n}: empty region {cid}"
                stack.pop()
            else:
                assert cid not in [s[0] for s in stack], f"line {n}: {cid} nested in itself"
                stack.append((cid, n))
                seen.add(cid)
    assert not stack, f"unclosed: {stack}"
    assert seen == PAGES


def test_marker_regions_are_short():
    """A page shows each region; keep them readable (<= 8 lines each)."""
    with open(os.path.join(LEARN, "app_basics.py"), encoding="utf-8") as f:
        lines = f.read().splitlines()
    open_at = {}
    for n, line in enumerate(lines):
        m = MARKER.search(line)
        if m and line.strip() == m.group(0):
            if m.group(1):
                assert n - open_at[m.group(2)] - 1 <= 8, f"{m.group(2)} region at line {n} too long"
            else:
                open_at[m.group(2)] = n
