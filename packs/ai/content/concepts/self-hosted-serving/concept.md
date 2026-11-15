+++
slug = "self-hosted-serving"
tier = "core"
review = "checked"
code = ["self-hosted-serving"]

# Checked on 2026-09-26: vLLM docs (quickstart: `vllm serve Qwen/Qwen2.5-1.5B-Instruct`, an OpenAI-compatible
# server on http://localhost:8000, the OpenAI client with base_url ".../v1" and api_key "EMPTY"; the front page
# lists PagedAttention, continuous batching and prefix caching); SGLang docs (docs.sglang.io: RadixAttention,
# prefix caching, OpenAI-compatible; `python3 -m sglang.launch_server --model-path ...`); Ollama docs
# (`ollama run gemma4:e2b`, an OpenAI-compatible API at http://localhost:11434/v1). GPU price and throughput
# in the example are made-up round numbers, not quotes.
why = "The bot could run on your own model: worth it when the GPU stays busy or data must stay private."
key_points = ["vLLM and SGLang serve open-weight models behind an OpenAI-style API", "Continuous batching and paged KV caches keep the GPU busy", "A GPU bills per hour, so idle time raises cost per token"]

[pretest]
question = "A rented GPU serves tokens at $0.56 per million when always busy. What if it's busy a quarter of the time?"
answer = "$2.22 per million, four times as much: idle hours still cost."

[mistake]
wrong = "Running the model yourself is always cheaper than paying an API per token."
right = "A GPU bills per hour, busy or idle: 25% busy, the example costs $2.22 per million tokens, more than a $1 API."

[paper]
title = "Efficient Memory Management for Large Language Model Serving with PagedAttention"
authors = ["Woosuk Kwon", "Zhuohan Li", "Siyuan Zhuang", "Ying Sheng", "Lianmin Zheng", "Cody Hao Yu", "Joseph E. Gonzalez", "Hao Zhang", "Ion Stoica"]
venue = "SOSP 2023 (29th ACM Symposium on Operating Systems Principles)"
year = 2023
arxiv = "2309.06180"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [20, 100]
axes = { x = "GPU busy (% of the hour)", y = "$ per million tokens" }
[[viz.params.series]]
label = "self-hosted: $4/hour GPU, 2,000 tokens/s at full load"
x = [20, 25, 40, 56, 75, 100]
y = [2.78, 2.22, 1.39, 0.99, 0.74, 0.56]
[[viz.params.series]]
label = "API at $1 per million tokens"
x = [20, 100]
y = [1.0, 1.0]
[[viz.params.points]]
x = 56
y = 1.0
label = "break-even: 56% busy"

[[cards]]
id = "predict-self-hosted-gpu-busy"
type = "predict"
front = "A self-hosted GPU is busy half as often as before. What happens to its cost per token?"
back = "It doubles: the hourly bill is the same, the tokens halve."

[[cards]]
id = "why-can-support-bot-s"
type = "why"
front = "Why can the support bot's code stay the same when you move it onto vLLM?"
back = "vLLM speaks an OpenAI-style API; only the base URL and model name change."

[[cards]]
id = "fact-sglang-s-radixattention-reuse"
type = "fact"
front = "What does SGLang's RadixAttention reuse between requests?"
back = "The stored keys and values of shared prompt starts, like one system prompt."

[[explainers]]
title = "vLLM: Easy, Fast, and Cheap LLM Serving with PagedAttention"
by = "vLLM team (Woosuk Kwon, Zhuohan Li and others)"
url = "https://blog.vllm.ai/2023/06/20/vllm.html"
kind = "article"
note = "The launch post: animated pages of KV cache, memory sharing, and throughput against Hugging Face."

[[explainers]]
title = "Fast and Expressive LLM Inference with RadixAttention and SGLang"
by = "LMSYS Org"
url = "https://lmsys.org/blog/2024-01-17-sglang/"
kind = "article"
note = "Shows the radix tree of cached prompt prefixes growing and being evicted, request by request."

[[explainers]]
title = "Quickstart"
by = "Ollama"
url = "https://docs.ollama.com/quickstart"
kind = "docs"
note = "Run an open model on your own computer with one command, then call it from code."
+++

## In one sentence
To host an open-weight model yourself, run vLLM or SGLang on your GPUs, or Ollama on a laptop; each serves an OpenAI-style API.

## Picture it
Owning a delivery van instead of paying per parcel: cheap per parcel while it drives full, costly while it sits idle. Breaks down where: upkeep is yours too: upgrades, breakdowns, more vans.

## How it works
Open-weight models publish their trained numbers. `vllm serve <model>` downloads one and starts an OpenAI-style server; the app changes only its base URL (the server's web address).

vLLM is fast thanks to two Models course pages: continuous batching (requests join and leave every step) and PagedAttention (the KV cache in small pages, little memory wasted). SGLang's RadixAttention also keeps shared prompt starts' keys and values in a tree for reuse. Ollama runs smaller models on a laptop.

An API bills per token; a GPU bills per hour, busy or idle. Self-hosting pays when the GPU stays busy, or data must stay in-house.

## Worked example
A GPU rented at $4 an hour; vLLM outputs 2,000 tokens a second in total at full load (made-up round numbers).
Full hour: 2,000 × 3,600 = 7,200,000 tokens, so $4 ÷ 7.2 million × 1,000,000 ≈ $0.56 per million tokens.
Busy 25% of the hour: 1,800,000 tokens, so $4 ÷ 1.8 million × 1,000,000 ≈ $2.22 per million.
Against an API at $1 per million, self-hosting wins only above 0.56 ÷ 1 = 56% busy.

```python check
import app_basics as ab
assert 2000 * 3600 == 7_200_000 and 2000 * 3600 * 0.25 == 1_800_000
assert round(4 / 7.2, 2) == 0.56 and round(ab.self_host_price(4.0, 2000), 2) == 0.56
assert round(4 / 1.8, 2) == 2.22 and round(ab.self_host_price(4.0, 2000, busy=0.25), 2) == 2.22
assert round(ab.break_even_busy(4.0, 2000, 1.0), 2) == 0.56
assert [round(ab.self_host_price(4.0, 2000, b / 100), 2) for b in (20, 25, 40, 56, 75, 100)] == [2.78, 2.22, 1.39, 0.99, 0.74, 0.56]
```

## The name
- **open-weight**: the trained numbers are published; the training data and code often aren't.
- **serve**: keep a model loaded and answer many users' requests over the network.

## Real code
Starting each server, then calling vLLM with the OpenAI client, as their docs show (September 2026). Not run here: these need a GPU or a local install.

```bash
vllm serve Qwen/Qwen2.5-1.5B-Instruct            # OpenAI-style API on http://localhost:8000
python3 -m sglang.launch_server --model-path qwen/qwen2.5-0.5b-instruct --host 0.0.0.0
ollama run gemma4:e2b                            # a chat on your laptop; API on port 11434
```
```python
from openai import OpenAI

client = OpenAI(api_key="EMPTY", base_url="http://localhost:8000/v1")
chat_response = client.chat.completions.create(
    model="Qwen/Qwen2.5-1.5B-Instruct",
    messages=[{"role": "user", "content": "What's the refund policy?"}],
)
print(chat_response.choices[0].message.content)
```

## Try it
```python
import app_basics as ab                        # arithmetic and a toy prefix cache, no GPU
for busy in [1.0, 0.5, 0.25]:
    print(f"busy {busy:.0%}: ${ab.self_host_price(4.0, 2000, busy):.2f} per million tokens")
print("break-even vs a $1 API:", round(ab.break_even_busy(4.0, 2000, 1.0), 2))
system = "You are the support bot . Answer only from the company docs ."
prompts = [system + " refund policy ?", system + " shipping time ?", system + " warranty ?"]
print("prompt tokens:", ab.prefill_tokens(prompts, prefix_cache=False), "->", ab.prefill_tokens(prompts))
# Change: 500 tokens a second (a bigger model). Predict: can self-hosting ever beat the $1 API?
```

## Break it
- Give each prompt a different first word, like a timestamp: predict how many prompt tokens the prefix cache still saves.
