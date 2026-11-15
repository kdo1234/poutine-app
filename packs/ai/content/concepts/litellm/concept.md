+++
slug = "litellm"
tier = "core"
review = "checked"
code = ["litellm"]

# Checked on 2026-09-26 against docs.litellm.ai (Getting Started, token usage / completion_cost, Router
# and fallbacks, drop_params) and LiteLLM's source (map_finish_reason: end_turn -> stop, max_tokens ->
# length). Model names in Real code are the ones LiteLLM's own examples use in September 2026.
why = "The support bot shouldn't be rewritten to try another provider's model; one call shape should reach them all."
key_points = ["The provider prefix in the model name picks the translation", "Replies always come back in OpenAI's shape", "Adds cost tracking, streaming and fallbacks through a Router"]

[pretest]
question = "Your bot calls an OpenAI model. What must change to try an Anthropic model through LiteLLM?"
answer = "The model string, like \"anthropic/…\", and that provider's API key."

[mistake]
wrong = "LiteLLM is a model provider: it hosts the models you call."
right = "It's a translator in your code. Your request still goes to OpenAI, Anthropic or Ollama, and they run and bill it."

[source]
title = "LiteLLM: Getting Started"
by = "BerriAI (LiteLLM)"
url = "https://docs.litellm.ai/docs/"
year = 2026

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "c", label = "completion(\"…/example-model\", messages)" }, { id = "o", label = "OpenAI body: system message first" }, { id = "a", label = "Anthropic body: top-level system" }, { id = "l", label = "Ollama body: settings in options" }, { id = "r", label = "reply in OpenAI's shape" }]
edges = [{ from = "c", to = "o", op = "openai/" }, { from = "c", to = "a", op = "anthropic/" }, { from = "c", to = "l", op = "ollama/" }, { from = "o", to = "r", op = "as is" }, { from = "a", to = "r", op = "translated" }, { from = "l", to = "r", op = "translated" }]

[[cards]]
id = "predict-change-model-openai-anthropic"
type = "predict"
front = "You change `model=\"openai/…\"` to `\"anthropic/…\"` in `litellm.completion`. What else in your code changes?"
back = "Nothing in the call or reply handling; just set Anthropic's API key."

[[cards]]
id = "name-anthropic-claude-sonnet-5"
type = "name"
front = "In `\"anthropic/claude-sonnet-5\"`, what does the part before the slash tell LiteLLM?"
back = "Which provider to call, so which request format to build."

[[cards]]
id = "predict-anthropic-s-reply-says"
type = "predict"
front = "Anthropic's reply says stop_reason \"end_turn\". What does LiteLLM's response say?"
back = "finish_reason \"stop\": OpenAI's name for a normal finish."

[[explainers]]
title = "BerriAI/litellm (README)"
by = "BerriAI"
url = "https://github.com/BerriAI/litellm"
kind = "code"
note = "One-page tour: the same completion call across providers, streaming, and the proxy."

[[explainers]]
title = "Router - Load Balancing"
by = "LiteLLM docs"
url = "https://docs.litellm.ai/docs/routing"
kind = "docs"
note = "How a Router spreads calls over deployments, retries, and falls back to another model."
+++

## In one sentence
LiteLLM (a library) lets one OpenAI-style call, `completion(model="provider/model", messages=...)`, reach any provider, and returns every reply in OpenAI's shape.

## Picture it
A travel plug adapter: one plug, any country's socket. Breaks down where: providers differ in more than shape; a setting one lacks raises an error, or, if you allow it, is silently dropped.

## How it works
LiteLLM reads the provider from the model name's prefix and builds that provider's request, as the chat APIs page did by hand:

- `anthropic/…`: the system message moves to a top-level `system` field, and `max_tokens` is required.
- `ollama/…`: settings go under `options`.

The reply is translated back: text at `response.choices[0].message.content`, tokens at `usage.prompt_tokens`, and Anthropic's `end_turn` becomes `finish_reason` "stop".

It adds `completion_cost(completion_response=response)`, which prices a reply from LiteLLM's table of model prices; `stream=True`, which yields OpenAI-style chunks; and a `Router` that falls back to another model when one fails.

## Worked example
`completion("anthropic/example-model", messages)`: provider "anthropic", model "example-model".
The system message leaves `messages` for a top-level `system` field; `max_tokens` is 100.
Anthropic replies `stop_reason: "end_turn"`, 1,000 input and 100 output tokens.
LiteLLM returns `finish_reason: "stop"`, `prompt_tokens: 1000`, `completion_tokens: 100`.
At made-up prices of $3 and $15 per million: 1,000 × 3 / 1,000,000 + 100 × 15 / 1,000,000 = $0.003 + $0.0015 = $0.0045.

```python check
import app_basics as ab
providers = ab.default_providers()
msgs = [{"role": "system", "content": "Answer from the docs."}, {"role": "user", "content": ab.QUESTION}]
r = ab.completion("anthropic/example-model", msgs, max_tokens=100, providers=providers)
body = providers["anthropic"].bodies[0]
assert body["model"] == "example-model" and body["system"] == "Answer from the docs." and body["max_tokens"] == 100
assert all(m["role"] != "system" for m in body["messages"])
assert r["choices"][0]["finish_reason"] == "stop" and r["usage"]["prompt_tokens"] == 1000 and r["usage"]["completion_tokens"] == 100
assert round(1000 * 3 / 1_000_000, 4) == 0.003 and round(100 * 15 / 1_000_000, 4) == 0.0015
assert round(ab.completion_cost(r, "anthropic/example-model"), 4) == 0.0045
```

## The name
- **LiteLLM**: a small ("lite") library for LLMs (large language models); it runs no model itself.
- **provider**: the company or server running the model: OpenAI, Anthropic, Amazon Bedrock, your own Ollama.

## Real code
LiteLLM's documented calls, with model names from its docs (September 2026). Keys come from environment variables like `OPENAI_API_KEY`. Not run here.

```python
from litellm import completion, completion_cost, Router

messages = [{"role": "user", "content": "What's the refund policy?"}]
for model in ["openai/gpt-5.6-terra", "anthropic/claude-sonnet-5", "bedrock/us.anthropic.claude-sonnet-5"]:
    response = completion(model=model, messages=messages)
    print(response.choices[0].message.content, completion_cost(completion_response=response))

for chunk in completion(model="ollama/llama3", messages=messages,
                        api_base="http://localhost:11434", stream=True):
    print(chunk.choices[0].delta.content or "", end="")

router = Router(
    model_list=[{"model_name": "main", "litellm_params": {"model": "openai/gpt-5.6-terra"}},
                {"model_name": "backup", "litellm_params": {"model": "anthropic/claude-sonnet-5"}}],
    fallbacks=[{"main": ["backup"]}],
)
response = router.completion(model="main", messages=messages)
```

## Try it
```python
import app_basics as ab                    # fake provider servers: nothing leaves your machine
providers = ab.default_providers()
msgs = [{"role": "system", "content": "Answer from the docs."}, {"role": "user", "content": ab.QUESTION}]
for model in ["openai/example-model", "anthropic/example-model", "ollama/example-model"]:
    r = ab.completion(model, msgs, max_tokens=100, providers=providers)
    provider = model.split("/")[0]
    print(provider, "was sent:", providers[provider].bodies[-1])
    print("  back:", r["choices"][0]["finish_reason"], round(ab.completion_cost(r, model), 4))
# Change: max_tokens=50. Predict which field changes in each body.
```

## Break it
- Call `ab.completion("example-model", msgs)` with no provider prefix: predict the error, and why LiteLLM needs the prefix or a known model name.
