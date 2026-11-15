+++
slug = "loss-spikes"
tier = "core"
review = "draft"
code = ["loss-spikes"]

why = "A spike can waste weeks of a big run; knowing the causes tells you which safeguards to set."
key_points = ["Causes: high learning rate, growing attention logits, Adam's lagging size average", "Prevent: warmup, clipping, lower learning rate or b2, query-key LayerNorm, z-loss", "Recover: restart before the spike and skip the batches around it"]

[pretest]
question = "After a calm of tiny gradients, they suddenly get 1000 times bigger. Does Adam's step grow 1000 times, a few times, or not at all?"
answer = "A few times: about 3 at first, then up to about 6.6."

[mistake]
wrong = "A loss spike means that batch held bad data."
right = "PaLM replayed spike batches from an earlier checkpoint with no spike: it takes those batches and that model state together."

[paper]
title = "PaLM: Scaling Language Modeling with Pathways"
authors = ["Aakanksha Chowdhery", "Sharan Narang", "Jacob Devlin", "Maarten Bosma", "Gaurav Mishra", "et al."]
venue = "arXiv"
year = 2022
arxiv = "2204.02311"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "steps since gradients jumped from 0.001 to 1", y = "Adam's step, in learning rates" }
series = [
  { label = "b2 = 0.999: the size average lags, steps grow to 6.6", x = [0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30], y = [1.0, 3.19, 4.27, 5.45, 6.06, 6.38, 6.53, 6.57, 6.54, 6.47, 6.36, 6.24, 6.11, 5.97, 5.84, 5.7, 5.57] },
  { label = "b2 = 0.95: it catches up, steps stay near 1", x = [0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30], y = [1.0, 0.45, 0.61, 0.8, 0.91, 0.98, 1.03, 1.06, 1.08, 1.09, 1.09, 1.1, 1.1, 1.09, 1.09, 1.09, 1.08] },
]
yFromZero = true

[[cards]]
id = "predict-adam-s-b2-drops"
type = "predict"
front = "Adam's `b2` drops from 0.999 to 0.95. After a sudden burst of big gradients, do its steps grow more or less?"
back = "Less: its size average catches up in about 20 steps, not 1000."

[[cards]]
id = "why-restart-before-spike-skip"
type = "why"
front = "Why restart from before a spike and skip those batches, rather than train on?"
back = "The weights may already be damaged; skipping avoids that batch-and-state combination."

[[cards]]
id = "code-write-find-spikes-losses"
type = "code"
front = "Write `find_spikes(losses, window, factor)`: the steps whose loss jumps above the recent average."
exercise = "find-spikes"
back = "Flag step i when losses[i] > factor × mean of the previous `window` losses."

[[explainers]]
title = "Avoiding, Recovering From and Understanding Instabilities"
by = "Stas Bekman, Machine Learning Engineering Open Book"
url = "https://github.com/stas00/ml-engineering/blob/master/training/instabilities/README.md"
kind = "article"
note = "Collects what big-run teams actually did about spikes, including PaLM's restart-and-skip."
+++

## In one sentence
A loss spike is a sudden jump in the loss mid-training; on big runs it can wreck the model, so labs guard against it.

## Picture it
A car on ice: fine for miles, then one patch at too much speed and it spins. Breaks down where: a restart can back up to before the patch.

## How it works
Causes seen at scale: too high a learning rate; attention logits growing until softmax puts all weight on one token; and Adam's size average (`b2` = 0.999 remembers about 1000 steps) lagging after a calm stretch, so a burst of big gradients gets oversized steps (Wortsman, Dettmers et al., 2023).

Fixes: warmup, gradient clipping, a lower learning rate or `b2`, LayerNorm on queries and keys, and z-loss, a tiny penalty that keeps output logits from drifting (Wortsman et al., 2023). PaLM (Pathways Language Model) still spiked about 20 times despite clipping; its team restarted about 100 steps before each spike, skipping about 200–500 batches.

## Worked example
After a long calm with gradient 0.001, Adam's averages are 0.001 and 0.001² = 0.000001: step 0.001 ÷ √0.000001 = 1 learning rate.
Gradient jumps to 1. First average: 0.9 × 0.001 + 0.1 × 1 = 0.1009. Size average: 0.999 × 0.000001 + 0.001 × 1 = 0.001001, root 0.0316.
Step: 0.1009 ÷ 0.0316 ≈ 3.2 learning rates, peaking near 6.6 twelve steps in.
With `b2` = 0.95 the size average jumps to 0.05, root 0.224: step 0.45, never above 1.1.
```python check
import training_stability as st
step, m, v = st.adam_update(1.0, 0.001, 0.000001)
assert abs(m - 0.1009) < 1e-12 and abs(v - 0.001000999) < 1e-12 and round(v ** 0.5, 4) == 0.0316
assert round(step, 1) == 3.2 and round(0.1009 / 0.0316, 1) == 3.2
s = st.calm_then_burst(0.001, 1.0, 30, 0.999)
assert round(s[0], 4) == 1.0 and round(max(s), 1) == 6.6 and s.index(max(s)) == 12
f = st.calm_then_burst(0.001, 1.0, 30, 0.95)
assert round(st.adam_update(1.0, 0.001, 0.000001, b2=0.95)[2], 2) == 0.05 and round(0.05 ** 0.5, 3) == 0.224
assert round(f[1], 2) == 0.45 and max(f[1:]) < 1.1 and round(max(f[1:]), 1) == 1.1
assert st.restart_plan(5000) == (4900, 4900, 5200)
```

## The name
- **spike**: a sharp jump, often falling back; divergence is when it never comes back.
- **z-loss**: after Z, the usual letter for the total softmax divides by.

## Try it
```python
import training_stability as st
for b2 in [0.999, 0.95]:
    s = st.calm_then_burst(calm=0.001, burst=1.0, b2=b2)
    print(f"Adam, b2 {b2}: calm step {s[0]:.2f}; burst steps", [round(x, 1) for x in s[1:14:2]])
print("plain gradient descent: the step grows", round(1.0 / 0.001), "times")
start, first_skipped, resume = st.restart_plan(spike_step=5000)
print(f"PaLM-style fix: reload step {start}, skip batches {first_skipped}-{resume - 1}")
# Change: burst=0.01 (only 10 times bigger). Predict Adam's largest step with b2 = 0.999.
```

## Break it
- Set `b2=0.0` so the size average is only the latest gradient: predict every burst step's size.

## Exercises
### find-spikes
Write `find_spikes(losses, window=3, factor=1.5)`: return the steps `i` (from `window` on) whose loss is more than `factor` times the average of the `window` losses just before it.

```python
def find_spikes(losses, window=3, factor=1.5):
    ...
```
```python solution
def find_spikes(losses, window=3, factor=1.5):
    spikes = []
    for i in range(window, len(losses)):
        recent = sum(losses[i - window:i]) / window
        if losses[i] > factor * recent:
            spikes.append(i)
    return spikes
```
```python test
assert find_spikes([3.0, 2.9, 2.8, 2.7, 6.0, 2.7, 2.6]) == [4]
assert find_spikes([2.0, 2.1, 2.2, 2.3, 2.4, 2.5]) == []            # a slow rise is not a spike
assert find_spikes([3.0, 3.0, 3.0, 4.0], factor=1.2) == [3]
assert find_spikes([1.0, 9.0]) == []                                # edge case: shorter than the window
assert find_spikes([1.0, 1.0, 1.0, 1.5]) == []                      # exactly 1.5 times is not more
```
