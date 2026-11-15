+++
slug = "llm-gateway"
tier = "core"
review = "checked"
code = ["llm-gateway"]

# Checked on 2026-09-26 against docs.litellm.ai: the proxy quick start (litellm --config, port 4000),
# Virtual Keys (/key/generate, master_key, a Postgres DATABASE_URL), budgets and rate limits (max_budget,
# rpm_limit), Router fallbacks (router_settings: fallbacks), caching (litellm_settings: cache, Redis by
# default) and logging (success_callback: ["langfuse"]); and LiteLLM's auth_checks.py, which refuses a key
# when spend >= max_budget before the call, so the call that crosses the budget still runs.
why = "Many teams' bots share one set of provider keys; someone has to cap spend, survive outages and log every call."
key_points = ["One server holds the real keys; teams get virtual keys", "Per-key budgets and rate limits, checked before each call", "Fallbacks, caching and cost logs, set once in config.yaml"]

[pretest]
question = "A gateway key has a $0.01 budget and has spent $0.009. Will the next $0.0045 call run?"
answer = "Yes: spend is checked before each call; the call after it is refused."

[mistake]
wrong = "A gateway budget stops spending exactly at the limit."
right = "Spend is checked before each call, so the call that crosses the limit still runs; only the calls after it are refused."

[source]
title = "LiteLLM AI Gateway (LLM Proxy)"
by = "BerriAI (LiteLLM)"
url = "https://docs.litellm.ai/docs/simple_proxy"
year = 2026

[viz]
primitive = "line"
[viz.params]
xRange = [1, 5]
axes = { x = "call number", y = "key's spend ($)" }
[[viz.params.series]]
label = "spend after the call (each fallback call costs $0.0045)"
x = [1, 2, 3, 4, 5]
y = [0.0045, 0.009, 0.0135, 0.0135, 0.0135]
[[viz.params.series]]
label = "max_budget $0.01"
x = [1, 5]
y = [0.01, 0.01]
[[viz.params.points]]
x = 3
y = 0.0135
label = "call 3 runs: 0.009 < 0.01 before it"
[[viz.params.points]]
x = 4
y = 0.0135
label = "call 4 refused"

[[cards]]
id = "predict-main-model-s-provider"
type = "predict"
front = "The `main` model's provider is down, and `main` has the fallback `backup`. What does the app get?"
back = "A normal reply, from backup; the gateway's log records the switch."

[[cards]]
id = "why-give-each-team-virtual"
type = "why"
front = "Why give each team a virtual key instead of the real provider key?"
back = "Each gets its own budget, limits and logs; the real key stays in the gateway."

[[cards]]
id = "predict-apps-send-same-request"
type = "predict"
front = "Two apps send the same request, word for word, to a gateway with caching on. What does the second cost?"
back = "Nothing: the stored reply comes back without calling the model."

[[explainers]]
title = "Building A Generative AI Platform (Gateway)"
by = "Chip Huyen"
url = "https://huyenchip.com/2024/07/25/genai-platform.html#gateway"
kind = "article"
note = "Why a gateway sits between apps and model APIs: access control, cost limits, fallbacks, one interface."

[[explainers]]
title = "Virtual Keys"
by = "LiteLLM docs"
url = "https://docs.litellm.ai/docs/proxy/virtual_keys"
kind = "docs"
note = "Creating per-team keys with model lists and budgets, and reading back each key's spend."
+++

## In one sentence
An LLM gateway is one server all your apps call; it adds team keys, budgets, rate limits, fallbacks, caching and cost logs.

## Picture it
A company mail room: staff hand in parcels with a team code; the desk checks the budget, picks a courier (a backup if one is closed) and logs the cost. Breaks down where: if the mail room shuts, nothing ships.

## How it works
The LiteLLM Proxy is LiteLLM run as a server; apps call it with OpenAI's client library. A settings file, `config.yaml`, sets:

- `model_list`: names apps use (`main`) mapped to real models;
- fallbacks: if `main` fails, try `backup`;
- a cache: an identical request gets the stored reply, free;
- callbacks: send each call's log and cost to, say, Langfuse.

An admin creates virtual keys: made-up keys per team, with `max_budget` in dollars and `rpm_limit` (requests per minute). The real provider keys never leave the gateway.

Spend is checked before each call, so the call that crosses the budget still runs.

## Worked example
Key `sk-team-a` has `max_budget` $0.01. `main`'s provider is down, so each call falls back to `backup`: 1,000 input tokens at $3 and 100 output at $15 per million = $0.0045.
Call 1: spend 0 < 0.01, runs → $0.0045. Call 2: 0.0045 < 0.01, runs → $0.009.
Call 3: 0.009 < 0.01, runs → $0.0135, now past the budget.
Call 4: 0.0135 ≥ 0.01 → refused with an error; no model is called.
Asking call 1's question again before then: answered from the cache, $0.

```python check
import app_basics as ab
providers = {p: ab.fake_provider(p, down=(p == "openai")) for p in ("openai", "anthropic", "ollama")}
gw = ab.Gateway({"main": "openai/example-model", "backup": "anthropic/example-model"},
                {"sk-team-a": {"max_budget": 0.01}}, fallbacks={"main": ["backup"]}, providers=providers)
assert round(1000 * 3 / 1e6 + 100 * 15 / 1e6, 4) == 0.0045
statuses = [gw.chat("sk-team-a", "main", ab.ask(n))[0] for n in range(1, 5)]
assert statuses == [200, 200, 200, 400] and [e[2] for e in gw.log] == ["backup", "backup", "backup", None]
assert [round(sum(e[4] for e in gw.log[:i]), 4) for i in (1, 2, 3, 4)] == [0.0045, 0.009, 0.0135, 0.0135]
gw2 = ab.Gateway({"main": "openai/example-model"}, {"sk-team-a": {"max_budget": 0.01}}, providers=ab.default_providers())
gw2.chat("sk-team-a", "main", ab.ask(1)); gw2.chat("sk-team-a", "main", ab.ask(1))
assert gw2.log[1][2:] == ("cache", 200, 0.0)
```

## The name
- **gateway / proxy**: a server that stands between your apps and the providers, passing calls on.
- **virtual key**: a key the gateway invents and checks; providers never see it.

## Real code
LiteLLM Proxy's documented config and admin call (September 2026). Virtual keys also need a Postgres `DATABASE_URL`; the cache uses Redis. Not run here.

```yaml
model_list:
  - model_name: main
    litellm_params:
      model: openai/gpt-5.6-terra
  - model_name: backup
    litellm_params:
      model: anthropic/claude-sonnet-5
router_settings:
  fallbacks: [{"main": ["backup"]}]
litellm_settings:
  cache: True
  success_callback: ["langfuse"]
general_settings:
  master_key: os.environ/LITELLM_MASTER_KEY
```
```bash
litellm --config config.yaml          # the gateway, on port 4000
curl 'http://0.0.0.0:4000/key/generate' \
  --header "Authorization: Bearer $LITELLM_MASTER_KEY" \
  --header 'Content-Type: application/json' \
  --data '{"models": ["main"], "max_budget": 10, "rpm_limit": 4}'
```

## Try it
```python
import app_basics as ab                    # a toy gateway over fake providers
providers = {p: ab.fake_provider(p, down=(p == "openai")) for p in ("openai", "anthropic", "ollama")}
gw = ab.Gateway({"main": "openai/example-model", "backup": "anthropic/example-model"},
                {"sk-team-a": {"max_budget": 0.01}}, fallbacks={"main": ["backup"]}, providers=providers)
for n in [1, 2, 1, 3, 4]:                  # question 1 twice: the second is cached
    status, reply = gw.chat("sk-team-a", "main", ab.ask(n))
    print(n, status, gw.log[-1][2], "spend", round(gw.keys["sk-team-a"]["spend"], 4))
# Change: fallbacks={}. Predict every status.
```

## Break it
- Turn the cache off (`cache=False`) and repeat question 1 five times: predict when the key is refused, and what the cache was saving.
