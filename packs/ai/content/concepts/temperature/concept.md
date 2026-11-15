+++
slug = "temperature"
tier = "term"
review = "checked"
code = ["temperature", "top-k", "top-p"]

why = "The same model can be careful or creative; temperature and top-k/top-p are the knobs that decide."
key_points = ["Temperature divides logits: below 1 sharpens, above 1 flattens", "Top-k keeps only the k highest-scoring tokens", "Top-p keeps the smallest set covering probability p"]

[pretest]
question = "Dividing the scores by a small temperature, like 0.5, makes the top word more likely or less?"
answer = "More likely: gaps between scores grow."

[mistake]
wrong = "Setting temperature to 0 makes the model more accurate."
right = "It only makes the pick repeatable: always the top-scoring token. If a wrong word scores highest, it picks that wrong word every time."

[paper]
title = "A Learning Algorithm for Boltzmann Machines"
authors = ["David H. Ackley", "Geoffrey E. Hinton", "Terrence J. Sejnowski"]
venue = "Cognitive Science, vol. 9, no. 1"
year = 1985
arxiv = ""
doi = "10.1207/s15516709cog0901_7"
url = ""

[viz]
primitive = "distribution"
[viz.params]
source = "snapshot:next-token:0"
controls = ["temperature", "topk", "topp"]

[[cards]]
id = "why-dividing-logits-small-sharpen"
type = "why"
front = "Why does dividing logits by a small τ sharpen the distribution instead of flattening it?"
back = "Dividing by τ<1 widens the gaps between logits, so the top one grows its share."

[[cards]]
id = "name-top-p-called-nucleus"
type = "name"
front = "Why is top-p called \"nucleus\" sampling?"
back = "It keeps only the small core of likely tokens that together hold share p."

[[cards]]
id = "picture-distribution-above-if-were"
type = "picture"
front = "On the distribution above, if τ were pushed toward 0, which token would sampling always pick?"
back = "The single top-scoring token — sampling collapses to greedy."
[cards.viz]
primitive = "distribution"
[cards.viz.params]
source = "snapshot:next-token:0"
controls = ["temperature"]

[[explainers]]
title = "Transformer Explainer: LLM Transformer Model Visually Explained"
by = "Polo Club of Data Science, Georgia Tech"
url = "https://poloclub.github.io/transformer-explainer/"
kind = "interactive"
note = "Live GPT-2 in the browser: drag temperature, top-k, top-p and watch real next-token probabilities change."

[[explainers]]
title = "Generation configurations: temperature, top-k, top-p, and test time compute"
by = "Chip Huyen"
url = "https://huyenchip.com/2024/01/16/sampling.html#temperature"
kind = "article"
note = "Explains dividing logits by temperature, then top-k and top-p, with practical advice."
+++

## In one sentence
Three knobs reshape the logits before sampling: temperature scales sharpness, top-k keeps the best k, top-p keeps just enough to cover probability p.

## Picture it
A thermostat for the distribution: turn it down and choices "freeze" toward one pick (greedy); turn it up and they "melt" toward picking anything at random. Breaks down where: no heat is involved, just a number you divide by.

## How it works
Temperature, written τ (tau), divides every logit before softmax runs. τ below 1 sharpens toward the top pick (near 0 it becomes greedy); τ above 1 flattens toward every token equally likely. Top-k then keeps only the k highest logits and drops the rest. Top-p instead keeps the fewest top tokens whose probabilities add up to at least p: a confident model keeps few, an unsure one keeps many. Softmax then shares 1 among the tokens left, and sampling draws from them.

## Worked example
Logits mat 2, rug 1, moon 0.1 give 0.66, 0.24, 0.10 at τ = 1.
τ = 0.5: [4, 2, 0.2], gaps doubled → 0.86, 0.12, 0.02.
τ = 2: [1, 0.5, 0.05], gaps halved → 0.50, 0.30, 0.19.
Top-k, k = 2: drop moon; softmax of mat 2, rug 1 → 0.73, 0.27.
Top-p, p = 0.8: mat alone is 0.66, short of 0.8; mat + rug is 0.90, so keep those two.
```python check
import math
def sm(z):
    e = [math.exp(v) for v in z]
    return [round(v / sum(e), 2) for v in e]
z = [2.0, 1.0, 0.1]
assert sm([v / 0.5 for v in z]) == [0.86, 0.12, 0.02]
assert sm([v / 2.0 for v in z]) == [0.5, 0.3, 0.19]
assert sm(z[:2]) == [0.73, 0.27]
p1 = sm(z)
assert p1[0] < 0.8 <= p1[0] + p1[1] and round(p1[0] + p1[1], 2) == 0.90
```

## The name
- **temperature**: from physics, where hotter means more random motion; a randomness knob, not a quality dial.
- **nucleus sampling**: another name for top-p; p is the running total of the top probabilities, not one token's odds.

## Try it
```python
import lab, torch, gpt2_reference as ref
prompt = lab.snapshot("next-token")["prompts"][0]
logits = torch.tensor([[t["logit"] for t in prompt["top"][:6]]])
tau = 1.0  # @slider 0.1..3.0 step 0.1
probs = torch.softmax(ref.apply_temperature(logits, tau), dim=-1)
print(f"tau={tau}: probabilities", [round(p, 2) for p in probs.tolist()[0]])
print("top-k=3:", ref.apply_top_k(logits, 3).tolist()[0])
# The same three knobs on a real GPT-2: the Transformer Explainer, under "Learn more elsewhere".
```

## Break it
- Drag τ down to 0.1 — predict first: which token takes almost all the probability, and why?
- Set top-p to 1.0 — how many tokens are left in the pool?
