+++
slug = "mixture-of-experts"
tier = "term"
review = "checked"
code = ["mixture-of-experts"]

why = "It lets a model know far more while each word still costs about the same to process."
key_points = ["A router scores experts; each token uses only its top few", "The chosen experts' outputs are summed, weighted by the router", "Parameters grow with expert count; compute per token does not"]

[pretest]
question = "A layer has 64 experts and each token uses 2. How many experts' work does a token cost?"
answer = "Two (plus any shared experts); the other 62 stay idle."

[mistake]
wrong = "A mixture of experts is several whole models, and one is picked for each question."
right = "Experts are small MLPs inside each layer, picked fresh for every token: \"cat\" and \"mat\" in one sentence can use different experts."

[paper]
title = "Outrageously Large Neural Networks: The Sparsely-Gated Mixture-of-Experts Layer"
authors = ["Noam Shazeer", "Azalia Mirhoseini", "Krzysztof Maziarz", "Andy Davis", "Quoc Le", "Geoffrey Hinton", "Jeff Dean"]
venue = "ICLR 2017"
year = 2017
arxiv = "1701.06538"
doi = ""
url = ""

[viz]
bespoke = "moe-router"
[viz.params]
topK = 2
nTokens = 6
nExperts = 8

[[cards]]
id = "predict-moe-layer-has-64"
type = "predict"
front = "An MoE layer has 64 experts and sends each token to its top 2. How many experts' compute does one token cost?"
back = "Two (plus any shared experts); the other 62 sit idle for that token."

[[cards]]
id = "why-deepseek-v3-balance-experts"
type = "why"
front = "Why does DeepSeek-V3 balance experts by nudging a per-expert bias rather than adding a balancing loss?"
back = "The bias spreads load with almost no extra loss pulling against learning the text."

[[cards]]
id = "shape-router-scores-n-tokens"
type = "shape"
front = "The router scores N tokens against E experts and keeps the top k. What shape are the chosen expert ids `idx`?"
back = "(N, k)"

[[explainers]]
title = "A Visual Guide to Mixture of Experts (MoE)"
by = "Maarten Grootendorst"
url = "https://newsletter.maartengrootendorst.com/p/a-visual-guide-to-mixture-of-experts"
kind = "article"
note = "50+ drawings: router, top-k, load balancing, capacity, and sparse vs active parameters."

[[explainers]]
title = "Mixture of Experts Explained"
by = "Hugging Face (Sanseviero, Tunstall, Schmid, Mangrulkar, Belkada, Cuenca)"
url = "https://huggingface.co/blog/moe"
kind = "article"
note = "History, routing, load-balancing losses and practical training/serving trade-offs in one place."
+++

## In one sentence
A mixture of experts (MoE) replaces the MLP with many small MLPs and runs each token through a few: more knowledge, same compute per token.

## Picture it
A triage desk sends each patient to two of fifty specialists: the hospital knows more than any doctor, but each visit costs two doctors' time. Breaks down where: the desk is learned, and left alone it overloads a few favourites.

## How it works
A small linear layer, the router, scores the experts; softmax turns scores into weights. The token runs through its top k experts only, and their outputs are summed, weighted by those scores. Parameters grow with the number of experts; compute per token only with k.

DeepSeekMoE uses many small experts, plus shared experts every token uses. To spread tokens evenly without an extra loss term, DeepSeek-V3 adds a bias to each expert's score, used only for choosing. After each batch, an overloaded expert's bias drops; an underused one's rises.

## Worked example
Router weights for experts 0–3: [0.1, 0.4, 0.2, 0.3]. Keep the top 2: expert 1 (0.4) and expert 3 (0.3).
Rescale them to sum to 1: 0.4 / 0.7 = 4/7 and 0.3 / 0.7 = 3/7.
Say expert 1 outputs 10 and expert 3 outputs 3 (one number each, to keep it small).
Output = 4/7 × 10 + 3/7 × 3 = 40/7 + 9/7 = 49/7 = 7. Experts 0 and 2 never run.

```python check
probs = torch.tensor([0.1, 0.4, 0.2, 0.3])
top, idx = torch.topk(probs, 2)
assert idx.tolist() == [1, 3]
gates = top / top.sum()
assert abs(gates[0].item() - 4 / 7) < 1e-6 and abs(gates[1].item() - 3 / 7) < 1e-6
out = gates[0].item() * 10 + gates[1].item() * 3
assert abs(out - 7.0) < 1e-5
```

## The name
- **expert**: just an MLP; its specialty is learned, rarely a human topic.
- **active parameters**: those a token uses: DeepSeek-V3 uses 37 billion of its 671 billion.

## Try it
```python
import modern_llms as ml
torch.manual_seed(0)
moe = ml.MoE(n_embd=4, n_experts=8, top_k=2, n_shared=1)
idx, gates, probs = moe.route(torch.randn(6, 4))
print("experts per token:", idx.tolist())
print("load per expert:", [round(v, 2) for v in ml.expert_load(idx, 8).tolist()])
print("params total, used per token:", ml.moe_param_counts(moe))
# Change: top_k=1, then top_k=4. Predict which of the two parameter counts stays fixed.
```

## Break it
- Set `top_k=8`, so every token uses every expert. What happens to the compute per token, and what is left of the "mixture"?
- Set `moe.balance_bias = torch.tensor([10.0, 0, 0, 0, 0, 0, 0, 0])` before routing. Predict the load per expert.
