+++
slug = "model-merging"
tier = "core"
review = "draft"
code = ["model-merging"]

why = "Combining fine-tunes into one set of weights gives several skills at the cost of running one model."
key_points = ["A model soup averages fine-tunes of one base", "A task vector is fine-tuned minus base weights", "Only fine-tunes of the same base merge well"]

[pretest]
question = "Two fine-tunes of the same base model are averaged weight by weight. Can the result still work?"
answer = "Often yes, and sometimes better than either: that's a model soup."

[mistake]
wrong = "Any two models with the same shape can be averaged into one."
right = "Only fine-tunes of one base. Try it's nets A and B both answer −1; their average answers 2."

[paper]
title = "Model soups: averaging weights of multiple fine-tuned models improves accuracy without increasing inference time"
authors = ["Mitchell Wortsman", "Gabriel Ilharco", "Samir Yitzhak Gadre", "Rebecca Roelofs", "Raphael Gontijo-Lopes", "Ari S. Morcos", "Hongseok Namkoong", "Ali Farhadi", "Yair Carmon", "Simon Kornblith", "Ludwig Schmidt"]
venue = "ICML 2022"
year = 2022
arxiv = "2203.05482"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
showValues = true
data = [[1, 2, 0, -1], [1.5, 2, 1, -1], [1, 1, 0, -0.5]]
rowLabels = ["base", "math fine-tune", "code fine-tune"]
colLabels = ["w1", "w2", "w3", "w4"]
caption = "Four weights of a base model and two fine-tunes of it. Switch views: task vectors are what each fine-tune changed; merges add them back to the base."

[[viz.variants]]
label = "the models"
[viz.variants.params]
data = [[1, 2, 0, -1], [1.5, 2, 1, -1], [1, 1, 0, -0.5]]
rowLabels = ["base", "math fine-tune", "code fine-tune"]

[[viz.variants]]
label = "task vectors"
[viz.variants.params]
data = [[0.5, 0, 1, 0], [0, -1, 0, 0.5]]
rowLabels = ["math: fine-tune − base", "code: fine-tune − base"]

[[viz.variants]]
label = "merges"
[viz.variants.params]
data = [[1.25, 1.5, 0.5, -0.75], [1.5, 1, 1, -0.5], [0.5, 2, -1, -1]]
rowLabels = ["soup (average)", "base + both", "base − math"]

[[cards]]
id = "why-merge-only-models-fine"
type = "why"
front = "Why do you merge only models fine-tuned from the same base?"
back = "Separate starts store features in different places; averaging mixes unrelated weights."

[[cards]]
id = "predict-base-weights-1-2"
type = "predict"
front = "Base weights [1, 2], fine-tuned [3, 2]. What do you get from base minus the task vector?"
back = "[−1, 2]: the task vector is [2, 0], pushed the other way."

[[cards]]
id = "code-write-merge-base-finetuned"
type = "code"
front = "Write `merge(base, finetuned, lam)`: the base plus `lam` times every task vector."
exercise = "merge"
back = "Start from `base`; for each fine-tune `f`, add `lam * (f - base)`."

[[explainers]]
title = "Merge Large Language Models with mergekit"
by = "Maxime Labonne (Hugging Face blog)"
url = "https://huggingface.co/blog/mlabonne/merge-models"
kind = "article"
note = "Hands-on tour of SLERP, TIES, DARE and layer stacking, with real merge configs."

[[explainers]]
title = "Model merging (PEFT guide)"
by = "Hugging Face PEFT docs"
url = "https://huggingface.co/docs/peft/developer_guides/model_merging"
kind = "docs"
note = "Explains TIES and DARE briefly, then merges three LoRA adapters of one base."
+++

## In one sentence
Model merging turns fine-tunes of one base model into one set of weights: average them, or add up what each one changed.

## Picture it
Editors each mark up a copy of one draft; you apply all their edits to a single copy. Breaks down where: two editors may change a word in opposite ways, and weights never flag the clash.

## How it works
A **model soup** (Wortsman et al. 2022) averages fine-tunes of one base: one model, one model's running cost. Their image-model soup set an ImageNet record, 90.94%.

A **task vector** (Ilharco et al. 2022) is fine-tuned minus base weights. Add it to gain the skill, add several for several, or subtract one to remove its skill.

This needs a shared start: separately trained networks store the same features in different places, so averaging mixes unrelated weights. When task vectors clash, TIES (trim, elect sign, merge; Yadav et al. 2023) keeps each one's biggest changes and averages only those agreeing with the winning sign.

## Worked example
Base [1, 2, 0, −1]. Math fine-tune [1.5, 2, 1, −1]; code fine-tune [1, 1, 0, −0.5].
Task vectors: math [0.5, 0, 1, 0], code [0, −1, 0, 0.5].
Soup, the average: [1.25, 1.5, 0.5, −0.75], which is the base plus half of each task vector.
Base + both task vectors: [1.5, 1, 1, −0.5], each skill at full strength.
Base − math's task vector: [0.5, 2, −1, −1], the math change pushed the other way.
```python check
import low_rank as lr
base, m, c = torch.tensor(lr.BASE), torch.tensor(lr.MATH), torch.tensor(lr.CODE)
assert lr.BASE == [1, 2, 0, -1] and lr.MATH == [1.5, 2, 1, -1] and lr.CODE == [1, 1, 0, -0.5]
tm, tc = lr.task_vector(m, base), lr.task_vector(c, base)
assert tm.tolist() == [0.5, 0, 1, 0] and tc.tolist() == [0, -1, 0, 0.5]
assert lr.soup([m, c]).tolist() == [1.25, 1.5, 0.5, -0.75] == lr.merge(base, [tm, tc], 0.5).tolist()
assert lr.merge(base, [tm, tc]).tolist() == [1.5, 1, 1, -0.5]
assert lr.merge(base, [tm], -1.0).tolist() == [0.5, 2, -1, -1]
```

## The name
- **soup**: many fine-tunes stirred into one pot.
- **task vector**: one fine-tune's weight changes, a direction to add or subtract.

## Try it
```python
import low_rank as lr
base, math_, code = (torch.tensor(w) for w in (lr.BASE, lr.MATH, lr.CODE))
t_math, t_code = lr.task_vector(math_, base), lr.task_vector(code, base)
print("soup:", lr.soup([math_, code]).tolist())
for lam in [0.5, 1.0, -1.0]:
    print(f"base + {lam} x both task vectors:", lr.merge(base, [t_math, t_code], lam).tolist())
a, b = lr.SWAP_A, lr.SWAP_B                   # one tiny net, and the same net with hidden units swapped
print("A:", lr.net(a), " B:", lr.net(b), " average of A and B:", lr.net(lr.average_nets(a, b)))
# Change: lam to 3.0. Predict: how far does w3 move from the base, and is that still "math"?
```

## Break it
- Build math's task vector against the code fine-tune instead of the base: predict what adding it to the base does.

## Exercises
### merge
Write `merge(base, finetuned, lam)`: `base` is a tensor of weights, `finetuned` a list of tensors fine-tuned from it. Return the base plus `lam` times each task vector (fine-tuned minus base).

```python
def merge(base, finetuned, lam=1.0):
    ...
```
```python solution
def merge(base, finetuned, lam=1.0):
    out = base
    for f in finetuned:
        out = out + lam * (f - base)
    return out
```
```python test
base = torch.tensor([1.0, 2.0, 0.0, -1.0])
math_ = torch.tensor([1.5, 2.0, 1.0, -1.0])
code = torch.tensor([1.0, 1.0, 0.0, -0.5])
assert merge(base, [math_, code]).tolist() == [1.5, 1.0, 1.0, -0.5], "both skills"
assert merge(base, [math_, code], 0.5).tolist() == [1.25, 1.5, 0.5, -0.75], "lam 0.5 is the soup"
assert merge(base, [math_], -1.0).tolist() == [0.5, 2.0, -1.0, -1.0], "subtract to remove"
assert merge(base, []).tolist() == base.tolist(), "no fine-tunes: the base"
```
