+++
slug = "flash-attention"
tier = "core"
review = "checked"
code = ["flash-attention"]

why = "Exact attention, several times faster, because the T × T table of scores never goes to slow memory."
key_points = ["Moving data between memories, not arithmetic, is attention's bottleneck", "Go through keys in tiles, keeping a running max and running sum", "The answer is exact; the T × T scores are never stored"]

[pretest]
question = "Softmax divides by a sum over all the scores. Can you start adding up weighted values before you've seen every score?"
answer = "Yes: keep a running max and sum, and rescale when the max grows."

[mistake]
wrong = "FlashAttention is faster because it approximates attention."
right = "It is exact: same arithmetic, same outputs. It only reorders the work so the score table never goes to slow memory."

[paper]
title = "FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness"
authors = ["Tri Dao", "Daniel Y. Fu", "Stefano Ermon", "Atri Rudra", "Christopher Ré"]
venue = "NeurIPS 2022"
year = 2022
arxiv = "2205.14135"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [1024, 8192]
[[viz.params.series]]
label = "ordinary attention: all T × T scores, in slow memory (millions)"
x = [1024, 2048, 4096, 8192]
y = [1.05, 4.19, 16.78, 67.11]
[[viz.params.series]]
label = "FlashAttention: one 128 × 128 tile at a time, in fast memory (millions)"
x = [1024, 2048, 4096, 8192]
y = [0.016, 0.016, 0.016, 0.016]

[[cards]]
id = "why-flashattention-same-arithmetic-ordinary"
type = "why"
front = "FlashAttention does the same arithmetic as ordinary attention. Why is it faster?"
back = "It moves far less data between the GPU's slow and fast memory."

[[cards]]
id = "predict-new-tile-holds-bigger"
type = "predict"
front = "A new tile holds a bigger score than any before. What happens to the running sum?"
back = "It is multiplied by e^(old max − new max), then the tile is added."

[[cards]]
id = "code-write-merge-m-total"
type = "code"
front = "Write `merge(m, total, tile)`: fold one tile of scores into a running max `m` and running sum `total`."
exercise = "online-softmax"
back = "`new_m = max(m, tile.max())`; `total * exp(m - new_m) + exp(tile - new_m).sum()`; return both."

[[explainers]]
title = "From Online Softmax to FlashAttention"
by = "Zihao Ye (UW CSE 599M notes)"
url = "https://courses.cs.washington.edu/courses/cse599m/23sp/notes/flashattn.pdf"
kind = "article"
note = "Four short pages deriving safe softmax, then online softmax, then tiled attention."

[[explainers]]
title = "Flash Attention"
by = "Hugging Face (TGI docs)"
url = "https://huggingface.co/docs/text-generation-inference/conceptual/flash_attention"
kind = "docs"
note = "One-page summary with a diagram of slow HBM versus fast on-chip SRAM."

[[explainers]]
title = "Flash Attention derived and coded from first principles with Triton (Python)"
by = "Umar Jamil"
url = "https://www.youtube.com/watch?v=zy8ChVd_oTM"
kind = "video"
note = "Long whiteboard derivation of online softmax and tiling, then working Triton code."
+++

## In one sentence
FlashAttention computes exact attention one block (tile) of keys at a time in a GPU's small fast memory, never storing the score table.

## Picture it
Totalling receipts a handful at a time at your desk, not copying them onto a giant basement sheet. Breaks down where: a bigger score means rescaling earlier subtotals.

## How it works
A GPU (graphics processing unit) has big, slow HBM (high-bandwidth memory) and small SRAM (static random-access memory), roughly ten times faster. Ordinary attention sends all T × T scores to HBM and back: moving data takes the time.

FlashAttention loads a tile of keys and values into SRAM. Per query it keeps a running max score, softmax sum and weighted sum of values. When a tile raises the max, old totals are multiplied by e^(old max − new max). Finally, divide by the sum.

In training, backpropagation recomputes each tile's scores from queries and keys rather than storing the score table: a little more arithmetic, far less memory.

## Worked example
Scores after "the cat sat on the": moon 0.1 and rug 1 in tile 1; mat 2 in tile 2.
Tile 1: max 1; e^(0.1 − 1) ≈ 0.41, e^(1 − 1) = 1; running sum 1.41.
Tile 2: new max 2, so shrink the old sum by e^(1 − 2) ≈ 0.37: 1.41 × 0.37 ≈ 0.52.
Add mat's e^(2 − 2) = 1: sum 1.52.
Weights (tile 1's numbers shrink by 0.37 too): mat 1 ÷ 1.52 ≈ 0.66, rug 1 × 0.37 ÷ 1.52 ≈ 0.24, moon 0.41 × 0.37 ÷ 1.52 ≈ 0.10: softmax's numbers.

```python check
import math
import frontier as fr
assert round(math.exp(0.1 - 1), 2) == 0.41 and round(math.exp(0.1 - 1) + 1, 2) == 1.41
assert round(math.exp(1 - 2), 2) == 0.37 and round(1.41 * 0.37, 2) == 0.52 and round(0.52 + 1, 2) == 1.52
assert [round(v, 2) for v in (1 / 1.52, 0.37 / 1.52, 0.41 * 0.37 / 1.52)] == [0.66, 0.24, 0.1]
q, k, v = fr.running_example_scores()                    # values pick out each weight
assert [round(w, 2) for w in fr.flash_attention(q, k, v, tile=2)[0].tolist()] == [0.1, 0.24, 0.66]
assert torch.allclose(fr.flash_attention(q, k, v, tile=2), fr.attention(q, k, v), atol=1e-6)
```

## The name
- **IO-aware**: planned around input/output (IO), the traffic between memories.
- **online softmax**: softmax computed as the scores stream in.
- **Flash**: fast, not flash memory.

## Try it
```python
import frontier as fr
q, k, v = fr.running_example_scores()        # moon 0.1, rug 1, mat 2; values pick out each weight
print("weights (moon, rug, mat):", fr.flash_attention(q, k, v, tile=2))
torch.manual_seed(0)
q, k, v = torch.randn(8, 4), torch.randn(8, 4), torch.randn(8, 4)
for tile in [1, 2, 3, 8]:
    same = torch.allclose(fr.flash_attention(q, k, v, tile), fr.attention(q, k, v), atol=1e-5)
    print(f"tile {tile}: same as ordinary attention? {same}")
print("scores held, 4,096 tokens:", fr.scores_stored(4096, 128, "standard"), "vs", fr.scores_stored(4096, 128, "flash"))
# Change: multiply q by 100. Predict: does the running max keep exp() from overflowing?
```

## Break it
- Put mat's key first: `k = torch.tensor([[2.0], [1.0], [0.1]])`. Predict: does the running max ever change, and do the weights?

## Exercises
### online-softmax
Write `merge(m, total, tile)`: given a running max `m` (a number), a running sum `total` of e^(score − m), and a new tile of scores, return the new max and the new sum.

```python
def merge(m, total, tile):
    ...
```
```python solution
import math

def merge(m, total, tile):
    new_m = max(m, tile.max().item())
    total = total * math.exp(m - new_m) + torch.exp(tile - new_m).sum().item()
    return new_m, total
```
```python test
import math
m, total = -math.inf, 0.0
for tile in [torch.tensor([0.1, 1.0]), torch.tensor([2.0])]:        # moon, rug | mat
    result = merge(m, total, tile)
    assert result is not None, "return (new max, new sum)"
    m, total = result
assert m == 2.0, "the running max is the biggest score so far"
assert abs(total - (math.exp(-1.9) + math.exp(-1) + 1)) < 1e-5, "shrink the old sum by e^(old max - new max)"
w = torch.exp(torch.tensor([0.1, 1.0, 2.0]) - m) / total
assert torch.allclose(w, torch.softmax(torch.tensor([0.1, 1.0, 2.0]), dim=-1), atol=1e-5)

# Huge scores: e^1000 overflows, so every exponent must first subtract the max.
m, total = merge(-math.inf, 0.0, torch.tensor([1000.0, 999.0]))
m, total = merge(m, total, torch.tensor([1001.0]))
assert m == 1001.0 and abs(total - (math.exp(-1) + math.exp(-2) + 1)) < 1e-5
```
