+++
slug = "api-features"
tier = "core"
review = "checked"
code = ["api-features"]

# Field names checked on 2026-09-26: OpenAI Chat Completions reference and prompt-caching / batch guides
# (developers.openai.com); Anthropic tool use, structured outputs, prompt caching and batch docs
# (platform.claude.com); Ollama docs/api.md. Cache multipliers 0.1x / 1.25x are Anthropic's published ones;
# 5-minute default lifetime, refreshed free on each hit (Anthropic prompt-caching docs, checked 2026-09-26).
why = "Apps need replies they can parse and act on, cheaply; these features turn a chat model into a component."
key_points = ["Tools: the model writes a call; your app runs it", "Structured output masks every token that would break the schema", "Stable prefix first: cached reads and batches cost far less"]

[pretest]
question = "A schema says the answer must be \"mat\" or \"rug\". Can the model still answer \"moon\"?"
answer = "No: moon's logit is set to −∞ before sampling."

[mistake]
wrong = "Prompt caching saves the model's answer and sends it again when the same prompt comes back."
right = "It keeps the work done on the prompt's start (its keys and values). Every reply is still generated fresh, token by token."

[paper]
title = "Efficient Guided Generation for Large Language Models"
authors = ["Brandon T. Willard", "Rémi Louf"]
venue = "arXiv preprint"
year = 2023
arxiv = "2307.09702"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.66, 0.24, 0.10], [0.73, 0.27, 0.0]]
rowLabels = ["asked nicely (no mask)", "schema: mat or rug"]
colLabels = ["mat", "rug", "moon"]
caption = "Probabilities for the next token after {\"place\": \". The schema's mask sets moon's logit to −∞, so it gets exactly 0 and mat and rug share the rest."

[[cards]]
id = "predict-prompt-puts-today-s"
type = "predict"
front = "Your prompt puts today's date before a 10,000-token manual. Will the manual hit the cache tomorrow?"
back = "No: the prefix changes at the date, so everything after it misses."

[[cards]]
id = "why-can-structured-output-guarantee"
type = "why"
front = "Why can structured output guarantee valid JSON when asking in the prompt can't?"
back = "Constrained decoding sets every format-breaking token's logit to −∞, so it's never sampled."

[[cards]]
id = "code-write-allowed-prefix-vocab"
type = "code"
front = "Write `allowed(prefix, vocab, valid)`: which tokens keep the text on its way to a valid output?"
exercise = "allowed-tokens"
back = "`[any(v.startswith(prefix + t) for v in valid) for t in vocab]`."

[[explainers]]
title = "Tool use with Claude"
by = "Anthropic"
url = "https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview"
kind = "docs"
note = "The full tool-call loop: schema in, tool call out, your result sent back as a message."

[[explainers]]
title = "Fast JSON Decoding for Local LLMs with Compressed Finite State Machine"
by = "LMSYS (SGLang team)"
url = "https://www.lmsys.org/blog/2024-02-05-compressed-fsm/"
kind = "article"
note = "Figures show constrained decoding: a state machine lets only schema-valid next tokens through."

[[explainers]]
title = "Prompt caching"
by = "Anthropic"
url = "https://platform.claude.com/docs/en/build-with-claude/prompt-caching"
kind = "docs"
note = "Exact prices, lifetimes and minimum lengths for cached prefixes, and where to place stable text."
+++

## In one sentence
Chat APIs add tool calls, replies forced to match a JSON Schema, cheaper cached prompt starts, and half-price batches.

## Picture it
A form with drop-down menus, not a blank page. Breaks down where: a menu guarantees a valid choice, not a right one.

## How it works
**Tools** (functions your app offers, like `get_weather`): each has a name and a JSON Schema for its arguments (OpenAI `parameters`, Anthropic `input_schema`). The model replies with a call (name plus arguments); your app checks and runs it, then sends back the result.

**Structured output**: you pass a schema (OpenAI `response_format`, Anthropic `output_config`, Ollama `format`). Before each token, constrained decoding sets to −∞ the logit of every token that can't lead to valid output.

**Prompt caching**: a long, unchanged prefix's keys and values are kept between requests. Anthropic bills reading them at 0.1× the input price, but writing them at 1.25×, and drops them after 5 unused minutes. Put stable text first.

**Batches**: many requests sent together, answered within 24 hours, at half price.

## Worked example
Schema: `place` is "mat" or "rug". After `{"place": "`, logits mat 2, rug 1, moon 0.1 give 0.66, 0.24, 0.10.
"moon" can't lead to valid output: logit −∞. Softmax of 2 and 1: mat 0.73, rug 0.27, moon 0.
Tool arguments `{"town": "Paris"}` against required `city`: 2 errors, city missing and town unexpected.
At $2 per million input tokens, a 10,000-token prefix + 200 new tokens: 10,200 × 2 / 1,000,000 = $0.0204; as a batch, half: $0.0102.
The first call writes the cache, at 1.25×: 10,000 × 1.25 × 2 / 1,000,000 + $0.0004 (the 200 new tokens) = $0.0254, $0.005 extra.
A hit within 5 minutes: 10,000 × 0.1 × 2 / 1,000,000 + 200 × 2 / 1,000,000 = $0.002 + $0.0004 = $0.0024, 8.5 times cheaper. One such hit repays the write.

```python check
import apis
valid = apis.enum_outputs("place", ["mat", "rug"])
assert [round(p, 2) for p in torch.softmax(torch.tensor([2.0, 1.0, 0.1]), dim=-1).tolist()] == [0.66, 0.24, 0.1]
assert [round(p, 2) for p in apis.constrained_probs(torch.tensor([2.0, 1.0, 0.1]), '{"place": "', ["mat", "rug", "moon"], valid).tolist()] == [0.73, 0.27, 0.0]
assert len(apis.validate({"town": "Paris"}, apis.weather_tool()["parameters"])) == 2
assert round(10_200 * 2 / 1_000_000, 4) == 0.0204 == round(apis.prompt_cost(10_000, 200, 2.0), 4)
assert round(10_000 * 0.1 * 2 / 1_000_000, 4) == 0.002 and round(200 * 2 / 1_000_000, 4) == 0.0004 and round(apis.prompt_cost(10_000, 200, 2.0, "hit"), 4) == 0.0024
assert round(10_000 * 1.25 * 2 / 1_000_000 + 0.0004, 4) == 0.0254 == round(apis.prompt_cost(10_000, 200, 2.0, "write"), 4) and round(0.0254 - 0.0204, 4) == 0.005
assert apis.prompt_cost(10_000, 200, 2.0, "write") + apis.prompt_cost(10_000, 200, 2.0, "hit") < 2 * apis.prompt_cost(10_000, 200, 2.0)
assert round(0.0204 / 0.0024, 2) == 8.5 and round(apis.batch_cost(apis.prompt_cost(10_000, 200, 2.0)), 4) == 0.0102
```

## The name
- **JSON Schema**: a JSON description of an allowed shape: which fields, their types, which are required.

## Try it
```python
import apis
vocab, logits = apis.toy_vocab()           # '{"place": "', 'mat', 'rug', 'moon', '"}', 'Sure! '
valid = apis.enum_outputs("place", ["mat", "rug"])
print("no mask:", apis.generate(logits, vocab, valid, constrained=False))
print("schema: ", apis.generate(logits, vocab, valid))
print(apis.tool_call("openai", apis.canned_tool_reply("openai")))    # try "anthropic", "ollama"
schema = apis.weather_tool()["parameters"]
print(apis.validate({"city": "Paris"}, schema), apis.validate({"town": "Paris"}, schema))
for cache in [None, "write", "hit"]:
    print(cache, round(apis.prompt_cost(10_000, 200, 2.0, cache), 4))
# Change: valid to ["moon"]. Predict what the schema run writes.
```

## Break it
- Pass `constrained=False` with a schema that allows only "moon": predict the output, and whether `json.loads` accepts it.
- Put a timestamp at the very start of a long prompt: predict how many tokens hit the cache next time.

## Exercises
### allowed-tokens
Write `allowed(prefix, vocab, valid)`: a list with one True/False per vocabulary token, True if `prefix + token` is still the start of at least one string in `valid`.

```python
def allowed(prefix, vocab, valid):
    ...  # your code
```
```python solution
def allowed(prefix, vocab, valid):
    return [any(v.startswith(prefix + t) for v in valid) for t in vocab]
```
```python test
import apis
vocab = ['{"place": "', "mat", "rug", "moon", '"}']
valid = apis.enum_outputs("place", ["mat", "rug"])
assert allowed('{"place": "', vocab, valid) == [False, True, True, False, False]
assert allowed("", vocab, valid) == [True, False, False, False, False]
assert allowed('{"place": "mat', vocab, valid) == [False, False, False, False, True]

# Edge case: a finished output allows nothing more.
assert allowed('{"place": "mat"}', vocab, valid) == [False] * 5

# Used as the mask, it gives the page's numbers.
mask = torch.tensor([0.0 if ok else float("-inf") for ok in allowed('{"place": "', vocab[1:4], valid)])
assert [round(p, 2) for p in torch.softmax(torch.tensor([2.0, 1.0, 0.1]) + mask, dim=-1).tolist()] == [0.73, 0.27, 0.0]
```
