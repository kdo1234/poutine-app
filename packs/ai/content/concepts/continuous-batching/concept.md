+++
slug = "continuous-batching"
tier = "core"
review = "checked"
code = ["continuous-batching"]

# The idea comes from Orca: Gyeong-In Yu, Joo Seong Jeong, Geon-Woo Kim, Soojeong Kim, Byung-Gon Chun,
# "Orca: A Distributed Serving System for Transformer-Based Generative Models", OSDI 2022 (USENIX; no arXiv
# id or DOI, so the checker can't verify it). The [paper] below is the vLLM paper, which serves this way and
# is credited on the next page; the text credits Orca.
why = "A chat service answers thousands of users at once; refilling each freed slot at every step serves far more."
key_points = ["A batch advances every reply by one token per step", "Finished replies leave and waiting ones join at every step", "No slot waits for the slowest reply, so more replies finish sooner"]

[pretest]
question = "Replies of 2 and 6 tokens share a batch. With the batch kept whole, when can a new request use the short reply's slot?"
answer = "Only after step 6, when the longest reply ends."

[mistake]
wrong = "Continuous batching makes each reply's tokens come out faster."
right = "Each step still makes one token per reply; the gain is that no slot sits idle and nobody waits for the slowest reply."

[paper]
title = "Efficient Memory Management for Large Language Model Serving with PagedAttention"
authors = ["Woosuk Kwon", "Zhuohan Li", "Siyuan Zhuang", "Ying Sheng", "Lianmin Zheng", "Cody Hao Yu", "Joseph E. Gonzalez", "Hao Zhang", "Ion Stoica"]
venue = "SOSP 2023"
year = 2023
arxiv = "2309.06180"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[1, 1, 0, 0, 0, 0, 3, 3, 3], [2, 2, 2, 2, 2, 2, 4, 4, 0], [1, 1, 3, 3, 3, 4, 4, 0, 0], [2, 2, 2, 2, 2, 2, 0, 0, 0]]
rowLabels = ["static: slot 1", "static: slot 2", "continuous: slot 1", "continuous: slot 2"]
colLabels = ["1", "2", "3", "4", "5", "6", "7", "8", "9"]
caption = "Which request (1 = A … 4 = D) holds each slot at each step; 0 = empty. Static takes 9 steps, continuous 7."

[[cards]]
id = "predict-slots-replies-need-2"
type = "predict"
front = "Two slots; replies need 2, 6, 3 and 2 tokens. How many steps do static and continuous batching take?"
back = "Static 9, continuous 7."

[[cards]]
id = "why-decoding-step-8-replies"
type = "why"
front = "Why does one decoding step for 8 replies cost about the same as for 1?"
back = "Reading the weights from memory takes the time, and one read serves every reply."

[[cards]]
id = "name-called-continuous-batching"
type = "name"
front = "Why is it called *continuous* batching?"
back = "The batch is re-formed at every step, not once per group of requests."

[[explainers]]
title = "How continuous batching enables 23x throughput in LLM inference while reducing p50 latency"
by = "Anyscale (Cade Daniel, Chen Shen, Eric Liang, Richard Liaw)"
url = "https://www.anyscale.com/blog/continuous-batching-llm-inference"
kind = "article"
note = "Side-by-side drawings of static and continuous batching, then real throughput measurements."

[[explainers]]
title = "Continuous batching from first principles"
by = "Hugging Face (Rémi Ouazan Reboul, Arthur Zucker, Luc Georges)"
url = "https://huggingface.co/blog/continuous_batching"
kind = "article"
note = "Builds up from attention and the KV cache to mixing new prompts into a running batch."
+++

## In one sentence
Continuous batching lets new requests join a running batch at every step, instead of waiting for the slowest reply to end.

## Picture it
A restaurant seating a new party the moment a table frees up, not when the whole room finishes dessert. Breaks down where: seating costs work; a newcomer's prompt must be read before its first token.


## How it works
A server answers many users at once: a batch, one row per reply, each advanced one token per step. A step for 8 replies costs about the same as for 1: the time goes into reading the weights, as in speculative decoding.

Static batching keeps a batch until its longest reply ends, so finished rows idle and new requests wait. Continuous batching (Orca, Yu et al. 2022) re-forms the batch every step: a finished reply leaves, and a waiting one takes its row, its prompt read in that step. Each reply keeps its own KV cache, so lengths needn't match.


## Worked example
Two slots; replies A, B, C, D need 2, 6, 3 and 2 tokens, one per step.
Static: A and B run together for 6 steps (A's slot sits empty after step 2), then C and D for 3: 9 steps.
Continuous: C takes A's slot at step 3 and ends at step 5; D joins at 6 and ends at 7; B ends at 6: 7 steps.
Busy slot-steps: 2 + 6 + 3 + 2 = 13 of 2 × 9 = 18 static (72%), 13 of 2 × 7 = 14 continuous (93%).

```python check
import serving as sv
steps, done, tl = sv.static_batching([2, 6, 3, 2], 2)
assert steps == 9 and round(sv.busy_fraction(tl), 2) == 0.72 and 13 / 18 < 0.73
steps, done, tl = sv.continuous_batching([2, 6, 3, 2], 2)
assert steps == 7 and done == {0: 2, 2: 5, 1: 6, 3: 7} and round(13 / 14, 2) == 0.93
assert [row[0] for row in tl] == [1, 1, 3, 3, 3, 4, 4]
```

## The name
- **batch**: the replies advanced together, one row each, like a training batch.
- **continuous**: re-formed at every step; also called in-flight or iteration-level batching.

## Try it
```python
import serving as sv
lengths = [2, 6, 3, 2]                              # tokens each reply needs: A, B, C, D
for fn in [sv.static_batching, sv.continuous_batching]:
    steps, done, timeline = fn(lengths, slots=2)
    print(fn.__name__, "steps:", steps, " busy:", round(sv.busy_fraction(timeline), 2))
    print("  slot 1, step by step:", [row[0] for row in timeline])   # request number, 0 = empty
# Change: lengths = [6, 6, 6, 6]. Predict whether continuous batching still helps.
```

## Break it
- In `continuous_batching`, let newcomers join only when every slot is empty. Which kind of batching have you rebuilt?
- Give one request 100 tokens and the others 2. Predict how long the last request waits under each kind.
