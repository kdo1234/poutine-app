+++
slug = "muon"
tier = "term"
review = "checked"
code = ["muon"]

# Scaling: Liu, Su, Yao, et al. (Moonshot AI), "Muon is Scalable for LLM Training", arXiv 2502.16982 (Feb 2025):
# adds weight decay and per-parameter update-scale matching.
# MuonClip / QK-clip: Kimi Team, "Kimi K2: Open Agentic Intelligence", arXiv 2507.20534 (Jul 2025).
why = "Training huge models is fragile; Muon updates weight matrices so every direction learns, not just the loudest."
key_points = ["It treats each weight matrix's update as a whole", "It sets every direction's strength to about 1, keeping directions", "QK-clip shrinks query and key weights when scores grow too large"]

[pretest]
question = "An update pushes one direction with strength 3 and another with 0.1. After Muon, roughly what?"
answer = "About 1 and 1: every direction gets an equal push."

[mistake]
wrong = "Muon picks its own step size for each weight, like a smarter Adam."
right = "Muon works on a whole weight matrix: it evens out the strengths of the update's directions, so weak directions learn as fast as the strongest."

[paper]
title = "Muon: An optimizer for hidden layers in neural networks"
authors = ["Keller Jordan", "Yuchen Jin", "Vlado Boza", "Jiacheng You", "Franz Cesista", "Laker Newhouse", "Jeremy Bernstein"]
venue = "Blog post, 2024"
year = 2024
arxiv = ""
doi = ""
url = "https://kellerjordan.github.io/posts/muon/"

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "momentum: strength per direction", x = [1, 2, 3, 4], y = [3.0, 1.0, 0.3, 0.1] },
  { label = "Muon's update: strength per direction", x = [1, 2, 3, 4], y = [1.0, 1.0, 1.0, 1.0] },
]

[[cards]]
id = "predict-update-pushes-direction-strength"
type = "predict"
front = "An update pushes one direction with strength 3 and another with 0.1. Roughly what strengths after Muon?"
back = "About 1 and 1: both directions get an equal push."

[[cards]]
id = "predict-kimi-k2-s-qk"
type = "predict"
front = "Kimi K2's QK-clip sees a head's largest attention score pass the threshold. What does it change?"
back = "It shrinks that head's query and key weights, pulling the score back down."

[[cards]]
id = "why-orthogonalise-momentum-instead-stepping"
type = "why"
front = "Why orthogonalise the momentum instead of stepping along it directly?"
back = "So weak directions learn as fast as the one or two dominant ones."

[[explainers]]
title = "Muon: An optimizer for hidden layers in neural networks"
by = "Keller Jordan"
url = "https://kellerjordan.github.io/posts/muon/"
kind = "article"
note = "The inventor's post: Newton–Schulz iteration, tuned coefficients, and the 'rare directions' intuition."

[[explainers]]
title = "Deriving Muon"
by = "Jeremy Bernstein"
url = "https://jeremybernste.in/writing/deriving-muon"
kind = "article"
note = "Derives Muon from first principles as steepest descent under a matrix norm."
+++

## In one sentence
Muon is an optimizer for weight matrices: it evens out each update so the matrix moves equally in every direction.

## Picture it
A music equalizer where the bass drowns everything: Muon sets every band to the same volume. Breaks down where: the "bands" are the update's own directions, found afresh at every step.

## How it works
Adam gives each number its own step size. Muon treats a weight matrix as a whole. Its momentum (the running average of recent gradients, as in Adam) pushes along a few directions at very different strengths. The update `[[3, 0], [0, 0.1]]` pushes direction A by 3 and B by 0.1. Muon keeps the directions but sets every strength to about 1. Five Newton–Schulz rounds (only matrix multiplications) do this. Weak directions now learn as fast as strong ones. Embeddings and the output layer still use AdamW.

The Kimi K2 model adds QK-clip: when a head's largest attention score passes a limit, that head's query and key weights shrink.

## Worked example
Momentum pushes direction A with strength 3 and B with 0.1: A gets 30 times B's push.
First divide by the overall size (about 3): A becomes 1, B about 0.03.
The classic Newton–Schulz round turns each strength s into 1.5 × s − 0.5 × s × s × s.
A: 1.5 × 1 − 0.5 × 1 = 1, so it stays. B: 1.5 × 0.03 − (tiny) ≈ 0.05, so it grows.
Muon's round uses tuned numbers that grow faster: B goes 0.03 → 0.11 → 0.39 → 1.07.
After 5 rounds both sit between 0.7 and 1.2: A and B get about the same push.

```python check
a, b, c = 3.4445, -4.7750, 2.0315                 # Muon's tuned round: a*s + b*s^3 + c*s^5
A, B = 3.0 / (3.0 ** 2 + 0.1 ** 2) ** 0.5, 0.1 / (3.0 ** 2 + 0.1 ** 2) ** 0.5
assert round(A, 2) == 1.0 and round(B, 2) == 0.03
assert 1.5 * 1 - 0.5 * 1 ** 3 == 1 and round(1.5 * B - 0.5 * B ** 3, 2) == 0.05
seq = [B]
for _ in range(5):
    A, B = (a * s + b * s ** 3 + c * s ** 5 for s in (A, B))
    seq.append(B)
assert [round(x, 2) for x in seq[1:4]] == [0.11, 0.39, 1.07]
assert 0.69 < A < 1.1 and 0.69 < B < 1.15
```

## The name
- **Muon**: MomentUm Orthogonalized by Newton–Schulz; nothing to do with the particle.
- **orthogonalise**: here, set every direction's strength to 1 while keeping the directions.

## Try it
```python
import modern_llms as ml
G = torch.tensor([[3.0, 0.0], [0.0, 0.1]])    # direction A dominates
for steps in [0, 1, 3, 5]:
    X = ml.newton_schulz(G, steps=steps)
    print(steps, "rounds:", [[round(v, 2) for v in row] for row in X.tolist()])
W, x = torch.tensor([[20.0, 0.0], [0.0, 20.0]]), torch.tensor([[1.0, 1.0]])
Wq, Wk, before = ml.qk_clip(W, W, x, tau=100.0)
print(f"QK-clip: max score {before:.0f} -> {ml.qk_clip(Wq, Wk, x, tau=100.0)[2]:.0f}")
# Change: G = [[1, 0], [0, 1]]. Predict what 5 rounds do to it.
```

## Break it
- In `newton_schulz`, delete the first scaling line (dividing G by its size). Predict what the rounds do to a strength of 3.
