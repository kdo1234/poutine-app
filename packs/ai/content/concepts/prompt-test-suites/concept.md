+++
slug = "prompt-test-suites"
tier = "core"
review = "draft"
code = ["prompt-test-suites"]

why = "Your golden set only protects you if it runs by itself on every change and can stop a bad merge."
key_points = ["A config crosses prompts, models and test cases; each case lists assertions", "Code checks are free and repeatable; model-graded checks judge meaning", "Any failing cell exits 100, failing CI and blocking the merge"]

[pretest]
question = "A reply is valid JSON that matches your Answer schema. Can that check catch an invented refund rule?"
answer = "No: the shape is right. Only a check on the content sees the false claim."

[mistake]
wrong = "Model-graded checks are smarter, so grade every case with llm-rubric."
right = "Use code checks wherever they can decide: free, instant, repeatable. Keep graders for meaning, and check them against your own labels."

[source]
title = "promptfoo documentation: Assertions and metrics"
by = "Promptfoo"
url = "https://www.promptfoo.dev/docs/configuration/expected-outputs/"
year = 2026

# The result matrix of the worked example: 3 cases × (2 prompts × 2 models), 1 = every assertion passed.
[viz]
primitive = "matrix"
[viz.params]
showValues = true
data = [[1, 1, 1, 1], [1, 1, 0, 1], [1, 1, 1, 1]]
rowLabels = ["What's the refund policy?", "Do you sell gift cards?", "Return after 6 weeks?"]
colLabels = ["v1 · small", "v1 · big", "v2 · small", "v2 · big"]
caption = "11 of 12 cells pass. One failure is enough: promptfoo eval exits with code 100 and CI blocks the merge."

[[cards]]
id = "name-promptfoo-provider"
type = "name"
front = "In promptfoo, what is a provider?"
back = "The model, and the service running it, a prompt is sent to."

[[cards]]
id = "predict-12-cells-fails-no"
type = "predict"
front = "One of 12 cells fails and no pass-rate threshold is set. What does `promptfoo eval` return?"
back = "Exit code 100: the default threshold is 100%, so CI fails."

[[cards]]
id = "code-write-check-kind-value"
type = "code"
front = "Write `check(kind, value, threshold, reply)` for icontains, regex, latency and the `not-` prefix."
back = "Strip `not-` and negate; else test the reply's output text or its latency_ms."
exercise = "assertion-check"

[[explainers]]
title = "Getting started"
by = "Promptfoo"
url = "https://www.promptfoo.dev/docs/getting-started/"
kind = "docs"
note = "From `promptfoo init` to a first config, an eval run and the side-by-side results view."

[[explainers]]
title = "CI/CD Integration for LLM Eval and Security"
by = "Promptfoo"
url = "https://www.promptfoo.dev/docs/integrations/ci-cd/"
kind = "docs"
note = "Running evals in CI on every change, with quality gates that fail the build."
+++

## In one sentence
A prompt test suite runs every prompt version on every model against your cases, and fails the build when any assertion fails.

## Picture it
A building inspection: the same checklist in every room, before anyone moves in. Breaks down where: some checks are a tape measure, others an inspector's opinion, and opinions vary.

## How it works
promptfoo (MIT-licensed; part of OpenAI since 2026, still open source as of October 2026) reads `promptfooconfig.yaml`: prompts × providers (models) × tests. Each test sets vars, like `question`, and lists assertions. Your golden set becomes the tests.

Deterministic assertions are code: `contains`, `icontains`, `regex`, `is-json` (optionally against a schema), `cost`, `latency`; `not-` flips any. Model-graded ones ask a model: `similar` compares embeddings to a threshold, `llm-rubric` has a grader judge your sentence. A local grader keeps it free.

Each cell joins a pass/fail matrix. Any failure makes `promptfoo eval` exit with code 100, so CI (continuous integration) fails and the merge is blocked. Red-team plugins also exist.

## Worked example
2 prompts × 2 models × 3 cases = 12 cells; each column runs 9 assertions: 7 deterministic, 2 model-graded.
"What's the refund policy?", v2 on the small model: valid JSON with `text` and `sources`, contains "30 days", costs $0.0004 ≤ $0.002: pass.
"Do you sell gift cards?", v1 on the big model says "I don't know that.": similarity to "I don't know." (our stand-in embedding: word counts) = 3 ÷ √(3 × 4) = 0.866 ≥ 0.8: pass.
v2 on the small model says "Yes, gift cards can be refunded within 30 days.": valid JSON, but similarity 0 and the rubric fails.
11 of 12 cells pass (0.917); exit code 100: blocked.

```python check
import math
import app_infra as ai
m = ai.run_suite()
assert len(ai.PROMPTS) * len(ai.PROVIDERS) * len(ai.CASES) == 12 and ai.count_assertions() == (7, 2)
r1 = ai.OUTPUTS[("v2", "small")][1]
assert ai.grade_case(ai.CASES[0], r1) == [("is-json", True), ("icontains", True), ("cost", True)] and r1["cost"] == 0.0004
assert ai.CASES[0]["assert"][2][2] == 0.002 and ai.CASES[1]["assert"][1][1:] == ("I don't know.", 0.8)
assert abs(ai.similarity("I don't know that.", "I don't know.") - 3 / math.sqrt(3 * 4)) < 1e-12 and round(3 / math.sqrt(12), 3) == 0.866
assert ai.grade_case(ai.CASES[1], ai.OUTPUTS[("v1", "big")][2]) == [("is-json", True), ("similar", True), ("llm-rubric", True)]
bad = ai.OUTPUTS[("v2", "small")][2]
assert ai.similarity(ai.parse_json(bad["output"])["text"], "I don't know.") == 0
assert ai.grade_case(ai.CASES[1], bad) == [("is-json", True), ("similar", False), ("llm-rubric", False)]
assert ai.failures(m) == [(2, ("v2", "small"))] and round(ai.pass_rate(m), 3) == 0.917 and ai.exit_code(m) == 100
```

## The name
- **assertion**: a statement that must hold, as in a unit test's `assert`.
- **provider**: promptfoo's word for a model and the service it runs on.

## Real code
A `promptfooconfig.yaml` as in promptfoo's docs, October 2026, with local Ollama models (not run here). `npx promptfoo@latest eval` runs it; `promptfoo view` shows the matrix.

```yaml
prompts:
  - file://prompts/support_v1.txt
  - file://prompts/support_v2.txt
providers:
  - ollama:chat:llama3.2
defaultTest:
  options:
    provider:
      text:
        id: ollama:chat:gemma3:27b
      embedding:
        id: ollama:embeddings:nomic-embed-text
tests:
  - vars:
      question: "What's the refund policy?"
    assert:
      - type: is-json
        value: {type: object, required: [text, sources]}
      - type: icontains
        value: 30 days
  - vars:
      question: "Do you sell gift cards?"
    assert:
      - type: llm-rubric
        value: Says it doesn't know and cites no source
```

## Try it
```python
import app_infra as ai
m = ai.run_suite()                                  # case id -> {(prompt, model): 1 = all passed}
for cid, row in m.items():
    print(cid, ai.CASES[cid - 1]["question"], list(row.values()))
print(ai.grade_case(ai.CASES[1], ai.OUTPUTS[("v2", "small")][2]))
print("assertions (deterministic, model-graded):", ai.count_assertions())
print("failures", ai.failures(m), "pass rate", round(ai.pass_rate(m), 3))
for threshold in (100, 90):                         # PROMPTFOO_PASS_RATE_THRESHOLD, in %
    print("threshold", threshold, "-> exit code", ai.exit_code(m, threshold))
# Change: grade v2 on the big model only. Predict the exit code.
```

## Break it
- Keep only deterministic checks: `ai.CASES[1]["assert"] = ai.CASES[1]["assert"][:1]`. Predict the exit code, and what customers asking about gift cards now hear.

## Exercises
### assertion-check
Write `check(kind, value, threshold, reply)`. `reply` has `output` (text) and `latency_ms`. Support `icontains` (case-insensitive substring `value`), `regex` (`re.search(value, …)` finds a match) and `latency` (at most `threshold` ms). A `not-` prefix on any type negates it.

```python
import re

def check(kind, value, threshold, reply):
    ...
```
```python solution
import re

def check(kind, value, threshold, reply):
    if kind.startswith("not-"):
        return not check(kind[4:], value, threshold, reply)
    if kind == "icontains":
        return value.lower() in reply["output"].lower()
    if kind == "regex":
        return re.search(value, reply["output"]) is not None
    if kind == "latency":
        return reply["latency_ms"] <= threshold
```
```python test
r = {"output": "Refunds are accepted within 30 Days.", "latency_ms": 3000}
assert check("icontains", "30 days", None, r) is True, "case-insensitive: '30 Days' contains '30 days'"
assert check("regex", r"\b\d+ Days\b", None, r) is True
assert check("regex", r"^30", None, r) is False
assert check("latency", None, 3000, r) is True, "exactly at the threshold passes"
assert check("latency", None, 2999, r) is False
assert check("not-icontains", "yes", None, r) is True, "not- negates"
assert check("not-icontains", "REFUNDS", None, r) is False
assert check("not-latency", None, 2999, r) is True
```
