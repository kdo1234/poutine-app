+++
slug = "rejection-sampling"
tier = "core"
review = "checked"
code = ["rejection-sampling"]

why = "A simple way to improve a chat model: write several replies, keep the best one, train on it."
key_points = ["Sample several replies per prompt; the reward model scores each", "Keep only the best reply and fine-tune on it", "More samples find a good reply more often, with diminishing returns"]

[pretest]
question = "If 3 replies in 10 are good, how likely is at least one good reply among 4 samples?"
answer = "About 0.76: all four are bad only 0.24 of the time."

[mistake]
wrong = "The model also learns from the bad replies, as warnings of what not to write."
right = "Rejected replies are thrown away. Only each prompt's best reply is kept, as ordinary SFT data that the model copies."

[paper]
title = "Llama 2: Open Foundation and Fine-Tuned Chat Models"
authors = ["Hugo Touvron", "Louis Martin", "Kevin Stone", "Peter Albert", "Amjad Almahairi", "Yasmine Babaei", "et al."]
venue = "arXiv preprint"
year = 2023
arxiv = "2307.09288"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "each reply good with chance 0.3", x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], y = [0.3, 0.51, 0.657, 0.76, 0.832, 0.882, 0.918, 0.942, 0.96, 0.972, 0.98, 0.986, 0.99, 0.993, 0.995, 0.997] },
  { label = "a hard prompt: chance 0.05", x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], y = [0.05, 0.098, 0.143, 0.185, 0.226, 0.265, 0.302, 0.337, 0.37, 0.401, 0.431, 0.46, 0.487, 0.512, 0.537, 0.56] },
]
points = [
  { x = 4, y = 0.76, label = "best of 4: 0.76" },
]
axes = { x = "replies sampled per prompt", y = "chance at least one is good" }

[[cards]]
id = "predict-each-sampled-reply-good"
type = "predict"
front = "Each sampled reply is good with chance 0.3. What is the chance at least one of 4 is good?"
back = "0.76: all four are bad with chance 0.7⁴ ≈ 0.24."

[[cards]]
id = "name-called-rejection-sampling"
type = "name"
front = "Why is it called *rejection* sampling?"
back = "Every sampled reply except the best is rejected: thrown away, never trained on."

[[cards]]
id = "code-implement-keep-best-prompt"
type = "code"
front = "Implement `keep_best`: one (prompt, best reply) pair per prompt, dropping prompts whose best score is below `min_score`."
exercise = "keep-best"
back = "`top = scores.max(dim=-1)`; keep `(p, r[b])` where the top score reaches `min_score`."

[[explainers]]
title = "Rejection Sampling"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/09-rejection-sampling"
kind = "article"
note = "The whole loop step by step: generate, score, pick the best per prompt, fine-tune; then best-of-N."

[[explainers]]
title = "Best of N sampling: Alternative ways to get better model output without RL based fine-tuning"
by = "Hugging Face TRL docs"
url = "https://huggingface.co/docs/trl/main/en/best_of_n"
kind = "docs"
note = "The answer-time version in library code: sample N replies, keep the reward model's favourite."
+++

## In one sentence
Rejection sampling writes several replies to each prompt, keeps the one the reward model scores best, and fine-tunes the model on those keepers.

## Picture it
A photographer shoots ten frames of each scene, keeps the best, and studies the keepers to shoot better next time. Breaks down where: "best" is picked by a reward model, which can be fooled, not by a trained eye.

## How it works
For each prompt, sample n replies from the current model (say 4, at a temperature that keeps them varied). The reward model scores each one; keep the best and reject the rest:
```python
scores = reward_model(replies)   # (P, n): n replies to each of P prompts
best = scores.argmax(dim=-1)     # (P,): which reply to keep for each prompt
```
The (prompt, best reply) pairs are ordinary SFT (supervised fine-tuning) data: fine-tune on them, then repeat with the improved model. Meta's Llama 2 ran several rounds of this before adding reinforcement learning. Without the fine-tuning, the same pick at answer time is **best-of-n**: n replies' worth of compute for every question.

## Worked example
Four sampled endings for "the cat sat on the", scored by the reward model: moon 0.2, mat 0.9, rug 0.5, sofa 0.4.
Keep "mat" (0.9) and reject the other three. The pair (prompt, "mat") joins the SFT data.
Say 3 replies in 10 are good. One sample is bad with chance 0.7; four are all bad with 0.7 × 0.7 × 0.7 × 0.7 ≈ 0.24.
So at least one of four is good: 1 − 0.24 = 0.76. Sixteen samples: 1 − 0.7¹⁶ ≈ 0.997; each extra sample helps less.
```python check
import data_align as da
best, top = da.best_of_n(torch.tensor([[0.2, 0.9, 0.5, 0.4]]))
assert best.tolist() == [1] and abs(top.item() - 0.9) < 1e-6
assert ["moon", "mat", "rug", "sofa"][best.item()] == "mat"
assert round(0.7 ** 4, 2) == 0.24 and round(1 - 0.24, 2) == 0.76
assert round(da.chance_of_a_good_reply(0.3, 4), 2) == 0.76 and round(da.chance_of_a_good_reply(0.3, 16), 3) == 0.997
```

## The name
- **rejection sampling**: sample, then throw away (reject) all but the best. Statistics uses the name for any sample-then-discard method.
- **best-of-n**: the same pick at answer time, with no training.

## Try it
```python
import data_align as da
prompts, replies, scores = da.toy_rollouts()     # 2 prompts x 4 replies, reward-model scores
print(scores)
print("keep reply number:", da.best_of_n(scores)[0].tolist())
for pair in da.keep_best(prompts, replies, scores):
    print(pair)                                   # the new SFT data
for n in [1, 4, 16]:
    print(n, "samples: chance of a good one", round(da.chance_of_a_good_reply(0.3, n), 3))
# Change: keep_best(prompts, replies, scores, min_score=0.8). Predict which prompt is dropped.
```

## Break it
- Sample all four replies at temperature 0, always the likeliest token. Predict what picking the best of them gains.
- Let the reward model overrate long replies. Predict what the kept SFT data, and then the model, drift toward.

## Exercises

### keep-best
Implement `keep_best(prompts, replies, scores, min_score=None)`. `scores` is `(P, n)`; `replies[i]` holds prompt i's n replies. Return one `(prompt, best reply)` pair per prompt, skipping prompts whose best score is below `min_score` (when given).

```python
def keep_best(prompts, replies, scores, min_score=None):
    ...  # your code
```
```python solution
def keep_best(prompts, replies, scores, min_score=None):
    top = scores.max(dim=-1)                       # best score and its index, per prompt
    keep = []
    for p, r, b, s in zip(prompts, replies, top.indices.tolist(), top.values.tolist()):
        if min_score is None or s >= min_score:
            keep.append((p, r[b]))
    return keep
```
```python test
prompts = ["a ?", "b ?"]
replies = [["x", "y", "z"], ["u", "v", "w"]]
scores = torch.tensor([[0.1, 0.8, 0.3], [0.6, 0.2, 0.4]])
assert keep_best(prompts, replies, scores) == [("a ?", "y"), ("b ?", "u")]

# Prompt b's best reply scores 0.6, below 0.7: nothing of it is kept.
assert keep_best(prompts, replies, scores, min_score=0.7) == [("a ?", "y")]

# Edge case: one reply per prompt, so it is kept if it is good enough.
assert keep_best(["c ?"], [["only"]], torch.tensor([[0.5]])) == [("c ?", "only")]
assert keep_best(["c ?"], [["only"]], torch.tensor([[0.5]]), min_score=0.9) == []
```
