+++
slug = "speculative-decoding"
tier = "term"
review = "checked"
code = ["speculative-decoding"]

# Found independently by Chen, Borgeaud, Irving, Lespiau, Sifre, Jumper, "Accelerating Large Language Model
# Decoding with Speculative Sampling", arXiv 2302.01318 (Feb 2023).
# VERIFY: `year` is the arXiv year (Nov 2022); the ICML proceedings are 2023.
why = "A small model drafts, the big one checks several words at once: same text, several times faster."
key_points = ["A cheap drafter guesses several tokens ahead", "The big model scores all of them in one pass", "An accept-or-resample rule keeps the big model's distribution exactly"]

[pretest]
question = "Swap in a much worse drafting model. Does the output get worse, or only slower?"
answer = "Only slower: the checking rule keeps the big model's output."

[mistake]
wrong = "When the drafter guesses right, the big model skips those tokens and saves its work."
right = "The big model still scores every drafted token; the saving is that it scores several in one pass instead of one pass each."

[paper]
title = "Fast Inference from Transformers via Speculative Decoding"
authors = ["Yaniv Leviathan", "Matan Kalman", "Yossi Matias"]
venue = "ICML 2023"
year = 2022
arxiv = "2211.17192"
doi = ""
url = ""

[viz]
bespoke = "speculative-draft"
[viz.params]
k = 4
acceptanceRate = 0.8

[[cards]]
id = "predict-drafter-happens-exactly-good"
type = "predict"
front = "The drafter happens to be exactly as good as the big model (q = p). What fraction of drafted tokens is accepted?"
back = "All of them: min(1, p / q) is 1 for every token."

[[cards]]
id = "predict-swap-much-worse-drafter"
type = "predict"
front = "Swap in a much worse drafter. Does the generated text get worse, or only slower?"
back = "Only slower: the accept-or-resample rule keeps the big model's distribution exactly."

[[cards]]
id = "order-order-round-speculative-decoding"
type = "order"
front = "In what order does one round of speculative decoding happen?"
items = ["the drafter guesses k tokens", "the big model scores all k in one pass", "accept guesses left to right", "at the first rejection, resample that token and stop"]
back = "Draft, verify in one pass, accept left to right, resample at the first rejection."

[[explainers]]
title = "Looking back at speculative decoding"
by = "Google Research (Leviathan, Kalman, Matias)"
url = "https://research.google/blog/looking-back-at-speculative-decoding/"
kind = "article"
note = "By the inventors: animation of accepted (green) and rejected (red) drafts; why memory, not math, limits speed."

[[explainers]]
title = "Speculative Sampling"
by = "Jay Mody"
url = "https://jaykmody.com/blog/speculative-sampling/"
kind = "code"
note = "Short NumPy implementation and a readable proof that outputs match the big model."

[[explainers]]
title = "Assisted Generation: a new direction toward low-latency text generation"
by = "Hugging Face (Joao Gante)"
url = "https://huggingface.co/blog/assisted-generation"
kind = "article"
note = "Clear animations and real latency measurements of drafting-then-verifying in transformers."
+++

## In one sentence
Speculative decoding: a small model drafts several tokens, the big model checks them in one pass; faster, with the same output distribution.

## Picture it
A junior drafts a few words; the editor reads them at once, keeps them up to the first she rejects, and rewrites that one. Breaks down where: she compares probabilities, not taste.

## How it works
Each token normally costs one big-model pass. But a pass over 5 positions costs about the same as over 1: the time goes into reading the weights from memory; one read serves all 5. So a drafter guesses k tokens; the big model scores all k at once.

Left to right, each guess is kept with probability `min(1, p / q)`, the smaller of 1 and p ÷ q: p is the big model's probability for it, q the drafter's. At the first rejection, that token is redrawn from the leftover p − q (where positive); the rest are dropped. The output follows the big model's distribution exactly.

## Worked example
Big model p = [0.5, 0.3, 0.1, 0.1]; drafter q = [0.25, 0.25, 0.25, 0.25] over 4 tokens.
Chance each is drafted and kept: q × min(1, p / q) = the smaller of p and q = [0.25, 0.25, 0.1, 0.1], total 0.7.
Rejected the other 0.3 of the time; then draw from p − q where positive: [0.25, 0.05, 0, 0], which sums to 0.3.
Rescaled to sum to 1 (÷ 0.3), times the 0.3 chance, that adds [0.25, 0.05, 0, 0].
Total: [0.25 + 0.25, 0.25 + 0.05, 0.1, 0.1] = [0.5, 0.3, 0.1, 0.1] = p exactly.

```python check
p = torch.tensor([0.5, 0.3, 0.1, 0.1])
q = torch.tensor([0.25, 0.25, 0.25, 0.25])
kept = torch.minimum(p, q)
assert [round(x, 4) for x in kept.tolist()] == [0.25, 0.25, 0.1, 0.1] and abs(kept.sum().item() - 0.7) < 1e-6
residual = (p - q).clamp(min=0.0)
assert [round(x, 4) for x in residual.tolist()] == [0.25, 0.05, 0.0, 0.0]
total = kept + (1 - kept.sum()) * residual / residual.sum()
assert torch.allclose(total, p, atol=1e-6)
```

## The name
- **speculative**: done on a guess, thrown away if wrong.
- **draft model**: any cheap guesser, even MTP heads; it changes speed, never output.

## Try it
```python
import modern_llms as ml
p = torch.tensor([0.5, 0.3, 0.1, 0.1])       # big model
q = torch.tensor([0.25, 0.25, 0.25, 0.25])   # drafter
print("first token:", [round(x, 3) for x in ml.first_token_distribution(p, q).tolist()], "target:", p.tolist())
for alpha in [0.5, 0.8, 0.95]:
    tokens = ml.expected_tokens_per_round(alpha, k=4)
    print(f"each guess accepted {alpha:.0%} of the time: {tokens:.2f} tokens per big pass")
# Change: q = [0.1, 0.1, 0.4, 0.4], a drafter that likes the wrong tokens. Predict the first line.
```

## Break it
- In `speculative_step`, accept every drafted token without the `min(1, p / q)` test. Whose distribution does the output follow now?
