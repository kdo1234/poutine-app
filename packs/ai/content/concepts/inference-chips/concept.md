+++
slug = "inference-chips"
tier = "core"
review = "draft"
code = ["inference-chips"]

why = "Groq and Cerebras serve one user a 70B model many times faster than one GPU can; here's why."
key_points = ["Serving one user reads every weight per token: bandwidth sets latency", "SRAM chips read weights fast but hold little: many chips per model", "Groq: compiler-scheduled and deterministic; Cerebras: one whole wafer"]

[pretest]
question = "A 70B-parameter model in bf16 takes 140 GB. How many chips with 500 MB of SRAM each just to hold it?"
answer = "280: 140 ÷ 0.5."

[mistake]
wrong = "Inference chips are faster at everything, so they will replace GPUs."
right = "They win speed per user; GPUs still train, hold long KV caches, and make cheaper tokens when many users share each weight read."

[paper]
title = "Think Fast: A Tensor Streaming Processor (TSP) for Accelerating Deep Learning Workloads"
authors = ["Dennis Abts", "Jonathan Ross", "Jonathan Sparling", "Mark Wong-VanHaren", "Max Baker", "et al."]
venue = "ISCA 2020 (47th International Symposium on Computer Architecture)"
year = 2020
arxiv = ""
doi = "10.1109/ISCA45697.2020.00023"
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "in", label = "this token's vector" }, { id = "attn", label = "attention: Rubin GPUs, KV cache in HBM" }, { id = "mlp", label = "MLP: LPUs, weights in on-chip SRAM" }, { id = "out", label = "next token" }]
edges = [{ from = "in", to = "attn", op = "layer 1" }, { from = "attn", to = "mlp", op = "hand over" }, { from = "mlp", to = "attn", op = "next layer" }, { from = "mlp", to = "out", op = "after the last layer" }]

[[cards]]
id = "predict-140-gb-model-goes"
type = "predict"
front = "A 140 GB model goes onto Groq 3 LPUs with 500 MB of SRAM each. How many chips at least?"
back = "280: 140 ÷ 0.5."

[[cards]]
id = "why-sram-chips-give-user"
type = "why"
front = "Why do SRAM chips give one user far more tokens per second than an HBM GPU?"
back = "Each token reads every weight, and on-chip SRAM reads them far faster."

[[cards]]
id = "name-wafer-scale-mean-cerebras"
type = "name"
front = "What does \"wafer-scale\" mean in Cerebras's Wafer-Scale Engine?"
back = "A whole silicon wafer is one chip, instead of being cut into many."

[[explainers]]
title = "Inside NVIDIA Groq 3 LPX: The Low-Latency Inference Accelerator for the NVIDIA Vera Rubin Platform"
by = "NVIDIA Technical Blog (Kyle Aubrey, Farshad Ghodsian)"
url = "https://developer.nvidia.com/blog/inside-nvidia-groq-3-lpx-the-low-latency-inference-accelerator-for-the-nvidia-vera-rubin-platform/"
kind = "article"
note = "SRAM-first LPUs, compiler-scheduled data movement, and the split: MLP layers on LPUs, attention on GPUs."

[[explainers]]
title = "Introducing Cerebras Inference: AI at Instant Speed"
by = "Cerebras"
url = "https://www.cerebras.ai/blog/introducing-cerebras-inference-ai-at-instant-speed"
kind = "article"
note = "Works out why decoding is bandwidth-bound, then keeps whole models in on-wafer SRAM."
+++

## In one sentence
Inference chips trade training's flexibility for fast tokens: Groq and Cerebras keep weights in on-chip SRAM, not HBM.

## Picture it
A line of cooks, each with a few ingredients at hand, passing one dish along, versus one cook fetching from a warehouse. Breaks down where: big menus need hundreds of cooks.

## How it works
Training holds far more than weights and needs fast links. Serving one user reads every weight per token, so bandwidth sets latency; GPUs batch many users per weight read: cheap tokens, slower ones.

SRAM is fast but tiny, so a model spans many chips taking turns. Groq's LPU (language processing unit) began as the TSP (Tensor Streaming Processor): the compiler fixes every step's timing. As of October 2026 NVIDIA licenses it: a Groq 3 LPU holds 500 MB at 150 TB/s; racks of 256 run MLP layers while Rubin GPUs keep attention and its KV cache in HBM. Cerebras's WSE-3T (Wafer-Scale Engine) is one wafer: 44 GB at 43.2 PB/s. Inferentia: see Trainium.

## Worked example
A 70B model in bf16: 140 GB, every byte read once per token for one user.
One B300 (288 GB at 8 TB/s): 140 ÷ 8 = 17.5 ms per token, about 57 tokens/s.
Groq 3 LPUs: 280 chips; taking turns, they read it in 140 ÷ 150 ≈ 0.93 ms, about 1,070 tokens/s.
WSE-3T: 140 ÷ 44 → 4 wafers; Cerebras served 70B on 4 systems in 2024, at 450 tokens/s.
That's 2.2 ms per token, far above 140 ÷ 43,200 ≈ 0.0032 ms: hops and math, not memory, set the pace.

```python check
import on_device as od
assert od.ms_per_token(140, "B300") == 17.5 and round(od.tokens_per_s(17.5)) == 57
assert od.chips_for(140, 0.5) == 280 and round(od.ms_per_token(140, "Groq 3 LPU"), 2) == 0.93
assert round(od.tokens_per_s(od.ms_per_token(140, "Groq 3 LPU")), -1) == 1070
assert od.chips_for(140, 44) == 4 and round(1000 / 450, 1) == 2.2
assert round(od.ms_per_token(140, "WSE-3T"), 4) == 0.0032
```

## The name
- **wafer-scale**: the whole silicon disc chips are cut from, as one chip.
- **deterministic**: same timing every run.

## Try it
```python
import on_device as od
for model, gb in [("GPT-2 small, bf16", 0.248), ("8B, bf16", 16), ("70B, bf16", 140)]:
    for chip, spec in od.SERVING.items():
        n = od.chips_for(gb, spec["mem_gb"])
        ms = od.ms_per_token(gb, chip)
        print(f"{model:18} {chip:11} {n:4} chips {ms:9.4f} ms/token {od.tokens_per_s(ms):12,.0f} tokens/s")
hop = 0.001                                     # a made-up hand-over cost: 1 µs per hop
print("70B on LPUs with hops:", round(od.ms_per_token(140, "Groq 3 LPU", hop_ms=hop), 3), "ms")
# Change: hop = 0.01. Predict whether 280 LPUs still beat one B300.
```

## Break it
- Give each LPU a 128,000-token KV cache too: predict what happens to the chip count, and why NVIDIA keeps attention on GPUs.
