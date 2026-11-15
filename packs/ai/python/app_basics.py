"""
app_basics.py -- Software course, phase 21, steps 200-202 and 210 (PLAN.md §21): the plumbing of
an AI app, built around one running example: a support bot that answers "What's the refund
policy?" from the company's docs as a typed Answer(text, sources).

NOTHING HERE CALLS THE NETWORK, and no library beyond the standard one is needed. Each part is a
small, honest stand-in for a real tool, so the idea can be run and changed in the app:

  Part 0  The running example  the company docs, a keyword retriever, a fake model that answers
                               from the docs, and the whole bot as one traced pipeline
  Part 1  Pydantic             a tiny validator for field types: str, int, list[...] and
                               min_length, with Pydantic v2's lax conversions ("3" -> 3), its
                               error types and messages, and model_json_schema()'s output shape
  Part 2  Structured output    give the model the JSON schema, parse and validate its reply,
                               and on a ValidationError send the error back and retry (what the
                               Instructor library does), against a scripted fake model
  Part 3  LiteLLM              one OpenAI-style call, "provider/model", turned into each
                               provider's request (apis.build_request, from the chat-apis page)
                               and each provider's reply turned back into the OpenAI shape
  Part 4  An LLM gateway       virtual keys with budgets, fallbacks when a provider fails, a
                               response cache and a spend log (what the LiteLLM Proxy adds)
  Part 5  Self-hosting         cost per million tokens on a rented GPU against an API price,
                               and how many prompt tokens a shared-prefix cache saves

The validator follows Pydantic 2.13's behaviour for the cases it covers (checked with the real
library on 2026-09-26); the real one covers far more types and rules. Provider reply shapes follow
the API references read on 2026-09-26. Prices and throughputs are made-up round numbers.
Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

    python packs/ai/python/app_basics.py               # real torch (only apis.py imports it)
    python packs/ai/python/app_basics.py --minitorch   # the numpy torch used in the app
"""

import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import apis  # noqa: E402  (the chat-apis page's request builder: one request, three shapes)


# =====================================================================================
# Part 0 -- The running example: docs, retrieval, a fake model, a traced pipeline
# =====================================================================================

DOCS = {
    "refunds.md": "Refunds are accepted within 30 days of purchase with a receipt.",
    "shipping.md": "Orders ship within 2 business days; tracking arrives by email.",
    "warranty.md": "Hardware has a 1 year warranty against defects.",
}

QUESTION = "What's the refund policy?"


def words(text):
    """Lower-case words, with a plural "s" dropped so "refund" matches "Refunds"."""
    return {w[:-1] if w.endswith("s") and len(w) > 3 else w for w in re.findall(r"[a-z0-9]+", text.lower())}


def retrieve(question, docs=DOCS, k=1):
    """The k doc names sharing the most words with the question (the RAG pages do this properly)."""
    ranked = sorted(docs, key=lambda name: -len(words(question) & words(docs[name])))
    return [name for name in ranked[:k] if words(question) & words(docs[name])]


def docs_model(messages):
    """A fake model that 'answers' by quoting the first source pasted into the last user message.
    It replies with JSON text, as a model asked for JSON would."""
    found = re.findall(r"\[(\S+?)\] (.+)", messages[-1]["content"])
    if not found:
        return json.dumps({"text": "I don't know.", "sources": []})
    name, text = found[0]
    return json.dumps({"text": text, "sources": [name]})


def support_bot(question, model=docs_model, docs=DOCS):
    """The whole app, small: typed question in, typed Answer out, every step recorded in a trace.
    Returns (answer dict, trace), where the trace is a list of (step, what happened)."""
    # <concept:ai-app-overview>
    q = validate({"text": question}, {"text": (str, {"min_length": 1})}, "Question")   # typed input
    sources = retrieve(q["text"], docs)                                                  # retrieval
    prompt = q["text"] + "\nSources:\n" + "\n".join(f"[{n}] {docs[n]}" for n in sources)
    answer, tries = ask_typed(model, prompt, ANSWER, "Answer")                          # typed output
    trace = [("validate input", q["text"]), ("retrieve", sources), ("model call + validate output", f"{tries} attempt(s)")]
    # </concept:ai-app-overview>
    return answer, trace


# =====================================================================================
# Part 1 -- Pydantic: types in, checked and converted data out
# =====================================================================================

# A spec maps each field to a type: str, int, [T] for list[T], or (type, {"min_length": n}).
ANSWER = {"text": str, "sources": [str]}        # class Answer(BaseModel): text: str; sources: list[str]
STRICT_ANSWER = {"text": (str, {"min_length": 1}), "sources": ([str], {"min_length": 1})}


class ValidationError(ValueError):
    """Raised once with every error found, like pydantic.ValidationError. Each error is a dict with
    `loc` (where: a tuple of field names and list indexes), `type` and `msg`, as in `.errors()`."""

    def __init__(self, title, errors):
        self.title, self._errors = title, errors
        n = len(errors)
        lines = [f"{n} validation error{'s' if n != 1 else ''} for {title}"]
        for e in errors:
            lines += [".".join(str(p) for p in e["loc"]), f"  {e['msg']} [type={e['type']}]"]
        super().__init__("\n".join(lines))

    def errors(self):
        return list(self._errors)


def _err(loc, kind, msg):
    return [{"loc": loc, "type": kind, "msg": msg}]


def check_value(value, kind, loc):
    """(converted value, errors) for one value against one type, in Pydantic's lax mode:
    "30", "30.0" and 30.0 become the int 30; 30.5 and "thirty" do not; an int is NOT turned into
    a str; a list's items are checked one by one, and each error names its index."""
    rules = {}
    if isinstance(kind, tuple):
        kind, rules = kind
    if isinstance(kind, list):
        if not isinstance(value, (list, tuple)):
            return None, _err(loc, "list_type", "Input should be a valid list")
        out, errs = [], []
        for i, item in enumerate(value):
            v, e = check_value(item, kind[0], loc + (i,))
            out.append(v)
            errs += e
        if not errs and len(out) < rules.get("min_length", 0):
            n = rules["min_length"]
            return None, _err(loc, "too_short", f"List should have at least {n} item{'s' if n != 1 else ''} after validation, not {len(out)}")
        return out, errs
    if kind is str:
        if not isinstance(value, str):
            return None, _err(loc, "string_type", "Input should be a valid string")
        if len(value) < rules.get("min_length", 0):
            n = rules["min_length"]
            return None, _err(loc, "string_too_short", f"String should have at least {n} character{'s' if n != 1 else ''}")
        return value, []
    if kind is int:
        if isinstance(value, bool) or isinstance(value, int):
            return int(value), []
        if isinstance(value, float):
            if value.is_integer():
                return int(value), []
            return None, _err(loc, "int_from_float", "Input should be a valid integer, got a number with a fractional part")
        if isinstance(value, str):
            try:
                return int(value.strip()), []
            except ValueError:
                try:
                    f = float(value.strip())
                except ValueError:
                    f = None
                if f is not None and f.is_integer():
                    return int(f), []
                return None, _err(loc, "int_parsing", "Input should be a valid integer, unable to parse string as an integer")
        return None, _err(loc, "int_type", "Input should be a valid integer")
    raise TypeError(f"unsupported type {kind!r}")


def validate(data, spec, title="Model"):
    """Like Model.model_validate(data): a checked, converted dict, or ONE ValidationError listing
    every problem (missing fields, wrong types, too short)."""
    if not isinstance(data, dict):
        raise ValidationError(title, _err((), "model_type", f"Input should be a valid dictionary or instance of {title}"))
    errors, out = [], {}
    # <concept:pydantic>
    for field, kind in spec.items():
        if field not in data:
            errors += _err((field,), "missing", "Field required")
        else:                                          # check the type, converting if safe
            out[field], errs = check_value(data[field], kind, (field,))
            errors += errs
    # </concept:pydantic>
    if errors:
        raise ValidationError(title, errors)           # one error listing every problem
    return out


def validate_json(text, spec, title="Model"):
    """Like Model.model_validate_json(text): parse the JSON text, then validate it."""
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise ValidationError(title, _err((), "json_invalid", f"Invalid JSON: {e.msg}")) from None
    return validate(data, spec, title)


def dump_json(obj):
    """Like model_dump_json(): compact JSON text, fields in declaration order."""
    return json.dumps(obj, separators=(",", ":"))


def _schema_of(kind):
    rules = {}
    if isinstance(kind, tuple):
        kind, rules = kind
    if isinstance(kind, list):
        s = {"items": _schema_of(kind[0]), "type": "array"}
        if "min_length" in rules:
            s["minItems"] = rules["min_length"]
    elif kind is str:
        s = {"type": "string"}
        if "min_length" in rules:
            s["minLength"] = rules["min_length"]
    elif kind is int:
        s = {"type": "integer"}
    else:
        raise TypeError(f"unsupported type {kind!r}")
    return s


def json_schema(spec, title="Model"):
    """Like Model.model_json_schema(): the JSON Schema you can hand to a model. The same dict,
    key order included, as Pydantic 2.13 gives for these types."""
    props = {}
    for field, kind in spec.items():
        s = {**_schema_of(kind), "title": field.replace("_", " ").title()}
        props[field] = dict(sorted(s.items()))
    return {"properties": props, "required": list(spec), "title": title, "type": "object"}


# =====================================================================================
# Part 2 -- Structured output: schema in the prompt, validate, send errors back, retry
# =====================================================================================

def scripted_model(replies):
    """A fake model that returns `replies` in order and keeps a copy of every message list it was
    sent in `.calls`, so you can see what the retry sent back. Stands in for a real model call."""
    queue = list(replies)

    def model(messages):
        model.calls.append([dict(m) for m in messages])
        return queue.pop(0)
    model.calls = []
    return model


def ask_typed(model, question, spec, title="Answer", max_retries=2):
    """Ask for JSON matching `spec`; validate the reply; on failure, show the model its errors and
    ask again, at most `max_retries` more times. Returns (validated dict, attempts used)."""
    schema = json.dumps(json_schema(spec, title))
    messages = [{"role": "system", "content": "Reply only with JSON matching this JSON Schema: " + schema},
                {"role": "user", "content": question}]
    for attempt in range(1, max_retries + 1):
        # <concept:structured-output-validation>
        reply = model(messages)
        try:
            return validate_json(reply, spec, title), attempt
        except ValidationError as e:                  # send the errors back, ask again
            messages = messages + [{"role": "assistant", "content": reply},
                                   {"role": "user", "content": f"Your reply failed validation:\n{e}\nFix it."}]
        # </concept:structured-output-validation>
    return validate_json(model(messages), spec, title), max_retries + 1   # last try: its error is raised


# =====================================================================================
# Part 3 -- LiteLLM: one OpenAI-style call for every provider
# =====================================================================================

REFUND_TEXT = "Refunds are accepted within 30 days of purchase with a receipt."
USAGE = (1000, 100)       # a canned call: 1,000 input tokens (question + pasted docs), 100 output


def fake_provider(provider, text=REFUND_TEXT, usage=USAGE, down=False):
    """A stand-in for one provider's server: takes the request body, returns a reply in THAT
    provider's own non-streamed shape (or raises ProviderError when `down`). It records bodies."""
    inp, out = usage

    def serve(body):
        serve.bodies.append(body)
        if down:
            raise ProviderError(f"{provider} is unavailable (503)")
        if provider == "openai":
            return {"object": "chat.completion", "model": body["model"],
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": inp, "completion_tokens": out, "total_tokens": inp + out}}
        if provider == "anthropic":
            return {"type": "message", "role": "assistant", "model": body["model"],
                    "content": [{"type": "text", "text": text}], "stop_reason": "end_turn",
                    "usage": {"input_tokens": inp, "output_tokens": out}}
        if provider == "ollama":
            return {"model": body["model"], "message": {"role": "assistant", "content": text},
                    "done": True, "done_reason": "stop", "prompt_eval_count": inp, "eval_count": out}
        raise ValueError(f"unknown provider {provider!r}")
    serve.bodies = []
    return serve


class ProviderError(RuntimeError):
    """A provider failed (an outage, a rate limit): what a gateway's fallback catches."""


# Provider stop reasons -> OpenAI's finish_reason names (the same pairs as LiteLLM's map_finish_reason).
FINISH = {"end_turn": "stop", "stop_sequence": "stop", "max_tokens": "length", "tool_use": "tool_calls",
          "stop": "stop", "length": "length"}


def to_openai(provider, raw):
    """Any provider's reply -> the OpenAI Chat Completions shape, which LiteLLM returns for all."""
    if provider == "openai":
        return raw
    if provider == "anthropic":
        text = "".join(b["text"] for b in raw["content"] if b["type"] == "text")
        inp, out, stop = raw["usage"]["input_tokens"], raw["usage"]["output_tokens"], raw["stop_reason"]
    elif provider == "ollama":
        text, inp, out, stop = raw["message"]["content"], raw["prompt_eval_count"], raw["eval_count"], raw["done_reason"]
    else:
        raise ValueError(f"unknown provider {provider!r}")
    return {"object": "chat.completion", "model": raw["model"],
            "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": FINISH[stop]}],
            "usage": {"prompt_tokens": inp, "completion_tokens": out, "total_tokens": inp + out}}


def default_providers():
    return {p: fake_provider(p) for p in apis.PROVIDERS}


def completion(model, messages, max_tokens=100, providers=None):
    """Like litellm.completion(model="provider/model", messages=[...]): split the provider off the
    name, build THAT provider's request, send it (to a fake server), and hand back OpenAI's shape."""
    providers = providers or default_providers()
    # <concept:litellm>
    provider, name = model.split("/", 1)                       # "anthropic/claude-x" -> anthropic
    system = "\n".join(m["content"] for m in messages if m["role"] == "system")
    turns = [(m["role"], m["content"]) for m in messages if m["role"] != "system"]
    body = apis.build_request(provider, name, system, turns, max_tokens)
    raw = providers[provider](body)                            # the provider's own reply shape
    return to_openai(provider, raw)
    # </concept:litellm>


# Made-up prices, dollars per million tokens (input, output), for the toy's cost numbers.
PRICES = {"openai/example-model": (2.0, 10.0), "anthropic/example-model": (3.0, 15.0),
          "ollama/example-model": (0.0, 0.0)}


def completion_cost(response, model, prices=PRICES):
    """Like litellm.completion_cost(completion_response=...): dollars from the usage and a price table."""
    p_in, p_out = prices[model]
    u = response["usage"]
    return apis.cost(u["prompt_tokens"], u["completion_tokens"], p_in, p_out)


# =====================================================================================
# Part 4 -- An LLM gateway: keys, budgets, fallbacks, a cache and a log
# =====================================================================================

class Gateway:
    """A toy LiteLLM Proxy. `model_list` maps the names apps use to "provider/model"; `fallbacks`
    maps a name to the names to try next; `keys` maps a virtual key to {"max_budget": dollars}.
    Every call goes through `chat`, which returns (HTTP status, OpenAI-shaped reply or error)."""

    def __init__(self, model_list, keys, fallbacks=None, providers=None, prices=PRICES, cache=True):
        self.model_list, self.fallbacks = model_list, fallbacks or {}
        self.keys = {k: {"max_budget": v["max_budget"], "spend": 0.0} for k, v in keys.items()}
        self.providers, self.prices = providers or default_providers(), prices
        self.cache = {} if cache else None
        self.log = []                                  # (key, model asked, model used, status, cost)

    def chat(self, key, model, messages):
        k = self.keys.get(key)
        if k is None:
            return self._done(key, model, None, 401, 0.0, {"error": "invalid key"})
        if k["spend"] >= k["max_budget"]:              # checked before the call, as LiteLLM does
            return self._done(key, model, None, 400, 0.0, {"error": "budget exceeded"})
        hit = self.cache is not None and self.cache.get(json.dumps([model, messages]))
        if hit:
            return self._done(key, model, "cache", 200, 0.0, hit)
        # <concept:llm-gateway>
        for name in [model] + self.fallbacks.get(model, []):   # the model asked for, then its fallbacks
            target = self.model_list[name]                     # e.g. "anthropic/example-model"
            try:
                reply = completion(target, messages, providers=self.providers)
            except ProviderError:
                continue                                       # that provider is down: try the next
            # </concept:llm-gateway>
            dollars = completion_cost(reply, target, self.prices)
            k["spend"] += dollars                              # the key pays; the log records it
            if self.cache is not None:
                self.cache[json.dumps([model, messages])] = reply
            return self._done(key, model, name, 200, dollars, reply)
        return self._done(key, model, None, 503, 0.0, {"error": "every deployment failed"})

    def _done(self, key, asked, used, status, dollars, body):
        self.log.append((key, asked, used, status, round(dollars, 6)))
        return status, body


def ask(n):
    """A short user message; different n, different question, so the cache doesn't answer it."""
    return [{"role": "user", "content": f"Question {n}: what's the refund policy?"}]


# =====================================================================================
# Part 5 -- Serving your own model: GPU-hour arithmetic and a shared-prefix cache
# =====================================================================================

def self_host_price(gpu_dollars_per_hour, tokens_per_second, busy=1.0):
    """Dollars per million generated tokens on a GPU you rent by the hour. `tokens_per_second` is
    the server's total output at full load (all users together, thanks to continuous batching);
    `busy` is the fraction of the hour it actually has work. Idle hours still cost."""
    # <concept:self-hosted-serving>
    tokens_per_hour = tokens_per_second * 3600 * busy
    return gpu_dollars_per_hour / tokens_per_hour * 1_000_000
    # </concept:self-hosted-serving>


def break_even_busy(gpu_dollars_per_hour, tokens_per_second, api_price):
    """How busy the GPU must be for self-hosting to match an API's price per million tokens."""
    return self_host_price(gpu_dollars_per_hour, tokens_per_second) / api_price


def prefill_tokens(prompts, prefix_cache=True):
    """Prompt tokens the server must compute for these requests. With a prefix cache (SGLang's
    RadixAttention keeps one in a radix tree; vLLM has automatic prefix caching), a token whose
    whole prefix was seen before reuses the stored keys and values. A trie of token tuples here."""
    seen, total = set(), 0
    for prompt in prompts:
        toks = tuple(prompt.split())                   # words stand in for tokens
        for i in range(1, len(toks) + 1):
            if not prefix_cache or toks[:i] not in seen:
                total += 1
                seen.add(toks[:i])
    return total


if __name__ == "__main__":
    answer, trace = support_bot(QUESTION)
    print(answer)
    for step in trace:
        print("  ", step)
    print(json.dumps(json_schema(ANSWER, "Answer")))
    model = scripted_model(['{"text": "Refunds within 30 days."}',
                            '{"text": "Refunds within 30 days.", "sources": ["refunds.md"]}'])
    print(ask_typed(model, QUESTION, ANSWER))
    for m in ["openai/example-model", "anthropic/example-model", "ollama/example-model"]:
        r = completion(m, [{"role": "user", "content": QUESTION}])
        print(m, r["choices"][0]["message"]["content"], completion_cost(r, m))
    print(round(self_host_price(4.0, 2000), 2), round(self_host_price(4.0, 2000, 0.25), 2))
