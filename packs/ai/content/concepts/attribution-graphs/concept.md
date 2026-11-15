+++
slug = "attribution-graphs"
tier = "core"
review = "draft"
code = ["attribution-graphs"]

why = "It turns one prompt's computation into a diagram of readable features, so you can see and test the steps."
key_points = ["A transcoder swaps an MLP for sparse features that compute its output", "Edge = source strength times decoder-encoder alignment", "Prune to the strong edges; error nodes hold what the stand-in misses"]

[pretest]
question = "Feature A has strength 2; its output lines up with feature B's input by 1.5. With linear steps between, how hard does A push B?"
answer = "2 × 1.5 = 3."

[mistake]
wrong = "An attribution graph shows exactly how the model computed its answer."
right = "It shows how a stand-in built from transcoders computed it; error nodes hold what it misses, and attention's choices go unexplained."

[paper]
title = "Circuit Tracing: Revealing Computational Graphs in Language Models"
authors = ["Emmanuel Ameisen", "Jack Lindsey", "Adam Pearce", "Wes Gurnee", "Nicholas L. Turner", "Brian Chen", "Craig Citro", "David Abrahams", "Shan Carter", "Basil Hosmer", "Jonathan Marcus", "Michael Sklar", "Adly Templeton", "Trenton Bricken", "Callum McDougall", "Hoagy Cunningham", "Thomas Henighan", "Adam Jermyn", "Andy Jones", "Andrew Persic", "Zhenyi Qi", "T. Ben Thompson", "Sam Zimmerman", "Kelley Rivoire", "Thomas Conerly", "Chris Olah", "Joshua Batson"]
venue = "Transformer Circuits Thread"
year = 2025
arxiv = ""
doi = ""
url = "https://transformer-circuits.pub/2025/attribution-graphs/methods.html"

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "dallas", label = "Dallas (token)" }, { id = "capital", label = "capital (token)" }, { id = "texas", label = "Texas (layer 1)" }, { id = "say", label = "say Austin (layer 2)" }, { id = "austin", label = "Austin (logit)" }]
edges = [{ from = "dallas", to = "texas", op = "2" }, { from = "texas", to = "say", op = "2" }, { from = "capital", to = "say", op = "1" }, { from = "say", to = "austin", op = "3" }, { from = "dallas", to = "austin", op = "0.4: pruned" }]
stepper = "forward"

[[cards]]
id = "predict-feature-off-strength-0"
type = "predict"
front = "A feature is off, strength 0, on this prompt. What weight do its outgoing edges get?"
back = "0: an edge is the source's strength times a fixed alignment."

[[cards]]
id = "why-build-graph-transcoders-rather"
type = "why"
front = "Why build the graph from transcoders rather than from SAEs on each layer?"
back = "Transcoder features compute the MLP's output, so feature-to-feature effects become linear edges."

[[cards]]
id = "code-write-strongest-input-acts"
type = "code"
front = "Write `strongest_input(acts, D, target, names)`: the source with the largest edge, by size, into one target."
exercise = "strongest-input"
back = "`w = acts * (D @ target)`; return `names[w.abs().argmax().item()]`."

[[explainers]]
title = "On the Biology of a Large Language Model"
by = "Lindsey et al., Anthropic"
url = "https://transformer-circuits.pub/2025/attribution-graphs/biology.html"
kind = "article"
note = "Interactive graphs for Claude 3.5 Haiku: two-hop facts, planned rhymes, mental arithmetic, and their limits."

[[explainers]]
title = "Open-sourcing circuit tracing tools"
by = "Anthropic"
url = "https://www.anthropic.com/research/open-source-circuit-tracing"
kind = "article"
note = "Make and explore attribution graphs for open models like Gemma-2-2b yourself, on Neuronpedia."
+++

## In one sentence
An attribution graph is one prompt's wiring diagram: which readable features pushed which, from the input words to the answer.

## Picture it
A transit map of one journey: stations are features, lines are measured pushes, unused lines erased. Breaks down where: it maps a stand-in model; what it misses rides an "error" line.

## How it works
A transcoder (Dunefsky, Chlenski and Nanda 2024) replaces an MLP block: input → sparse features → output, trained to match the MLP's output. With this prompt's attention patterns frozen, everything between two features is linear, so each edge is one product:

```python
def edges(acts, D, target):      # acts: (n,) source strengths; D: (n, d) their decoder rows
    return acts * (D @ target)   # (n,): each source's push on one target (an encoder row)
```

Ameisen et al. (2025) did this on Claude 3.5 Haiku with up to 30 million features, kept the strongest edges, and added error nodes for the gaps. Lindsey et al. found two-hop facts (Dallas → Texas → Austin) and rhymes planned before a line starts. Limits: why attention looks where it does is not traced, and graphs satisfied the authors on about a quarter of prompts.

## Worked example
The last token's stream: Dallas 1, capital 1 (attention, frozen, brought them in).
Layer 1 "Texas" reads Dallas with weight 2: strength 2. Edge Dallas → Texas: 1 × 2 = 2.
Layer 2 "say Austin" reads capital + Texas, bias −1: 1 + 2 − 1 = 2. Edges: capital 1, Texas 2.
Austin's logit: 1.5 × say Austin, plus a 0.4 shortcut from Dallas = 3.4. Edges 3 and 0.4.
Prune edges under 0.5: the shortcut goes; Dallas → Texas → say Austin → Austin stays.
Set Texas to 0 and California to 2: "say Sacramento" fires, and Sacramento 3 beats Austin 0.4, as in the paper.

```python check
import interp_more as im
g = im.graph_toy()
f1, f2, logits = im.run_graph(*g)
assert f1.tolist() == [2.0, 0.0] and f2.tolist() == [2.0, 0.0] and [round(v, 4) for v in logits.tolist()] == [3.4, 0.0]
graph = im.graph_edges(*g)
assert {k: round(v, 4) for k, v in graph.items() if v} == {("Dallas", "Texas"): 2.0, ("capital", "say Austin"): 1.0, ("Texas", "say Austin"): 2.0, ("Dallas", "Austin"): 0.4, ("say Austin", "Austin"): 3.0}
assert set(im.prune(graph, 0.5)) == {("Dallas", "Texas"), ("capital", "say Austin"), ("Texas", "say Austin"), ("say Austin", "Austin")}
_, f2s, swapped = im.run_graph(*g, clamp1=[0.0, 2.0])
assert f2s.tolist() == [0.0, 2.0] and [round(v, 4) for v in swapped.tolist()] == [0.4, 3.0]
assert im.edges(torch.tensor([0.0, 1.0]), torch.tensor([[5.0, 5.0], [1.0, 0.0]]), torch.tensor([1.0, 1.0])).tolist() == [0.0, 1.0]   # the predict card
```

## The name
- **transcoder**: converts an MLP's input to its output via readable features.
- **error node**: what the stand-in gets wrong, kept so sums add up.

## Try it
```python
import interp_more as im
g = im.graph_toy()                       # "Fact: the capital of the state containing Dallas is"
f1, f2, logits = im.run_graph(*g)
print("Texas, California:", f1.tolist(), "| say Austin, say Sacramento:", f2.tolist())
print("logits Austin, Sacramento:", [round(v, 2) for v in logits.tolist()])
for keep in (0.1, 0.5, 2.5):
    print("edges of size >=", keep, im.prune(im.graph_edges(*g), keep))
print("Texas swapped for California:", [round(v, 2) for v in im.run_graph(*g, clamp1=[0.0, 2.0])[2].tolist()])
print("error node at pre-activations 0, 2, -2:", [round(v, 3) for v in im.error_node(torch.tensor([0.0, 2.0, -2.0])).tolist()])
# Change: clamp1=[1.0, 1.0], half Texas, half California. Predict which city wins.
```

## Break it
- Drop the "capital" token (set `x[1] = 0` in `g[0]`): predict say Austin's strength and Austin's logit, and which edge disappears.

## Exercises
### strongest-input
Write `strongest_input(acts, D, target, names)`: `acts` are the sources' strengths, the rows of `D` their decoder directions, `target` one feature's encoder row. Return the name of the source whose edge into the target is largest by size (ignore the sign).

```python
def strongest_input(acts, D, target, names):
    ...
```
```python solution
def strongest_input(acts, D, target, names):
    w = acts * (D @ target)                  # one edge per source
    return names[w.abs().argmax().item()]
```
```python test
import interp_more as im
x, E1, b1, D1, E2, b2, D2, U = im.graph_toy()
acts = torch.tensor([1.0, 1.0, 2.0])                                # Dallas, capital, Texas
D = torch.tensor([im._unit(0), im._unit(1), im._unit(3)])
assert strongest_input(acts, D, E2[0], ["Dallas", "capital", "Texas"]) is not None
assert strongest_input(acts, D, E2[0], ["Dallas", "capital", "Texas"]) == "Texas", "Texas pushes say Austin by 2"
two = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
assert strongest_input(torch.tensor([1.0, 1.0]), two, torch.tensor([0.5, -3.0]), ["a", "b"]) == "b", "size, not sign"
assert strongest_input(torch.tensor([0.0, 1.0]), torch.tensor([[10.0, 0.0], [0.0, 1.0]]), torch.tensor([1.0, 1.0]), ["off", "on"]) == "on", "an off source pushes nothing"
```
