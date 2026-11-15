+++
slug = "pruning"
tier = "core"
review = "draft"
code = ["pruning"]

why = "Half of a big model's weights can often go with little loss, but only some patterns of zeros save time."
key_points = ["Wanda scores weight size × input size; magnitude alone misses big inputs", "SparseGPT also adjusts the surviving weights; neither retrains", "Scattered zeros rarely run faster; 2:4 and removed heads do"]

[pretest]
question = "You set half of a model's weights to zero, scattered everywhere. Does it run twice as fast?"
answer = "Usually not: hardware still multiplies the zeros unless they follow a pattern it skips."

[mistake]
wrong = "The smallest weights always matter least, so prune by size alone."
right = "A small weight on a huge input can matter more: Wanda keeps −0.1 over 0.4 when its input is 8 times larger."

[paper]
title = "A Simple and Effective Pruning Approach for Large Language Models"
authors = ["Mingjie Sun", "Zhuang Liu", "Anna Bair", "J. Zico Kolter"]
venue = "ICLR 2024"
year = 2023
arxiv = "2306.11695"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
showValues = true
data = [[0.5, -0.1, 0.4, 0.3], [2, 16, 2, 2], [1.0, 1.6, 0.8, 0.6], [1, 0, 1, 0], [1, 1, 0, 0]]
rowLabels = ["weights (one output row)", "input size over the batch", "Wanda score: |weight| × size", "magnitude keeps (error 2.92)", "Wanda keeps (error 1.0)"]
colLabels = ["w1", "w2", "w3", "w4"]
caption = "Keep 2 of 4. Magnitude drops −0.1, which sits on the 16-sized input; Wanda keeps it and drops 0.4 instead, cutting the output error to about a third."

[[cards]]
id = "predict-weight-0-1-sees"
type = "predict"
front = "Weight 0.1 sees inputs of size 16; weight 0.5 sees inputs of size 2. Which does Wanda keep?"
back = "The 0.1: its score 0.1 × 16 = 1.6 beats 0.5 × 2 = 1.0."

[[cards]]
id = "why-matrix-50-scattered-zeros"
type = "why"
front = "Why does a matrix with 50% scattered zeros rarely run faster?"
back = "GPUs still multiply dense blocks; the zeros cost the same unless hardware skips them."

[[cards]]
id = "code-write-wanda-mask-row"
type = "code"
front = "Write `wanda_mask(row, sizes, keep)`: keep the `keep` weights with the largest |weight| × input size."
exercise = "wanda-mask"
back = "Score each weight abs(w) × size, sort indices by score, mark the top `keep` with 1."

[[explainers]]
title = "Accelerating Inference with Sparsity Using the NVIDIA Ampere Architecture and NVIDIA TensorRT"
by = "NVIDIA Technical Blog"
url = "https://developer.nvidia.com/blog/accelerating-inference-with-sparsity-using-ampere-and-tensorrt/"
kind = "article"
note = "How the 2:4 pattern is stored and run by sparse tensor cores, with a prune-then-fine-tune recipe."

[[explainers]]
title = "wanda: A simple and effective LLM pruning approach"
by = "Sun, Liu, Bair & Kolter (locuslab)"
url = "https://github.com/locuslab/wanda"
kind = "code"
note = "The paper's code: the score, per-output comparison, and 2:4 and 4:8 options on LLaMA models."
+++

## In one sentence
Pruning zeroes most of a trained network's weights, picking the ones whose loss hurts least; large language models can lose half with little damage.

## Picture it
Cutting an essay in half by deleting the words that matter least. Breaks down where: a shorter essay reads faster, but a half-zero matrix only multiplies faster if hardware skips zeros.

## How it works
Magnitude pruning drops the smallest weights. But a small weight on a huge input matters: **Wanda** (Sun et al. 2023) scores |weight| × that input's size over a small batch, compares within each output row, and needs no retraining. SparseGPT (Frantar and Alistarh 2023) also adjusts the survivors: a 175-billion-weight model at 60% zeros in under 4.5 hours, barely hurt.

Scattered (**unstructured**) zeros rarely save time: GPUs multiply dense blocks. **Structured** pruning removes whole heads, neurons or layers: real speed. In between, **2:4** sparsity keeps 2 of every 4 weights; NVIDIA GPUs since the A100 run it at up to twice the math speed.

## Worked example
One output row w = [0.5, −0.1, 0.4, 0.3]. A batch of 4 inputs: input 2 is ±8, the others ±1, so the input sizes (root of the sum of squares) are [2, 16, 2, 2].
Keep 2 of 4. Magnitude keeps 0.5 and 0.4. Wanda's scores |w| × size = [1.0, 1.6, 0.8, 0.6] keep 0.5 and −0.1.
The inputs are uncorrelated, so each dropped weight adds (w × size)² to the output's squared error over the batch.
Magnitude drops −0.1 and 0.3: 1.6² + 0.6² = 2.56 + 0.36 = 2.92. Wanda drops 0.4 and 0.3: 0.8² + 0.6² = 0.64 + 0.36 = 1.0, about a third.
Both keep 2 of every 4: the 2:4 pattern.
```python check
import training_theory as tt
assert [round(x, 4) for x in tt.input_sizes(tt.BATCH).tolist()] == [2.0, 16.0, 2.0, 2.0]
assert [round(x, 4) for x in tt.wanda_scores(tt.ROW, tt.BATCH)] == [1.0, 1.6, 0.8, 0.6]
mag, wanda = tt.magnitude_mask(tt.ROW, 2), tt.wanda_mask(tt.ROW, tt.BATCH, 2)
assert mag.tolist() == [1.0, 0.0, 1.0, 0.0] and wanda.tolist() == [1.0, 1.0, 0.0, 0.0]
assert round(tt.output_error(tt.ROW, mag, tt.BATCH), 4) == 2.92 == round(1.6 ** 2 + 0.6 ** 2, 4)
assert round(tt.output_error(tt.ROW, wanda, tt.BATCH), 4) == 1.0 == round(0.8 ** 2 + 0.6 ** 2, 4)
assert tt.is_2_4(mag) and tt.is_2_4(wanda) and not tt.is_2_4(torch.tensor([1.0, 1.0, 1.0, 0.0]))
```

## The name
- **Wanda**: pruning by **W**eights **and a**ctivations.
- **2:4**: at most 2 nonzero weights in every group of 4.

## Try it
```python
import training_theory as tt
print("input sizes over the batch:", tt.input_sizes(tt.BATCH).tolist())
for keep in [3, 2, 1]:
    mag, wanda = tt.magnitude_mask(tt.ROW, keep), tt.wanda_mask(tt.ROW, tt.BATCH, keep)
    print(f"keep {keep}: magnitude {mag.tolist()} error {tt.output_error(tt.ROW, mag, tt.BATCH):.2f}"
          f" | Wanda {wanda.tolist()} error {tt.output_error(tt.ROW, wanda, tt.BATCH):.2f}")
# Change: tt.BATCH = [[x / 8 if j == 1 else x for j, x in enumerate(r)] for r in tt.BATCH].
# Predict: do the two masks now agree?
```

## Break it
- Give Wanda a calibration batch where input 2 is always 0: predict which weight it drops first, and whether that's safe.

## Exercises
### wanda-mask
Write `wanda_mask(row, sizes, keep)`: `row` is a list of weights, `sizes` the matching input sizes. Score each weight `abs(row[i]) * sizes[i]`; return a list with 1 for the `keep` highest scores and 0 for the rest.

```python
def wanda_mask(row, sizes, keep):
    ...
```
```python solution
def wanda_mask(row, sizes, keep):
    score = [abs(w) * s for w, s in zip(row, sizes)]
    top = sorted(range(len(row)), key=lambda i: score[i], reverse=True)[:keep]
    return [1 if i in top else 0 for i in range(len(row))]
```
```python test
row, sizes = [0.5, -0.1, 0.4, 0.3], [2.0, 16.0, 2.0, 2.0]
assert wanda_mask(row, sizes, 2) == [1, 1, 0, 0], "the worked example: -0.1 sits on the big input"
assert wanda_mask(row, [1.0] * 4, 2) == [1, 0, 1, 0], "equal sizes: plain magnitude pruning"
assert wanda_mask(row, sizes, 0) == [0, 0, 0, 0], "keep none"
assert wanda_mask([-2.0, 1.0], [1.0, 1.0], 1) == [1, 0], "size, not sign"
```
