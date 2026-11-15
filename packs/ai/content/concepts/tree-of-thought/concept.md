+++
slug = "tree-of-thought"
tier = "core"
review = "draft"
code = ["tree-of-thought"]

# Game of 24 figures from Yao et al. 2023, Table 2 (arXiv 2305.10601, read 2026-09-28): 100 hard games
# (indices 901-1,000); GPT-4 with IO prompting 7.3%, CoT 4.0%, CoT self-consistency (k = 100) 9.0%,
# ToT b = 1 45%, ToT b = 5 74%. Three thought steps (one equation each); breadth-first search keeping the
# best b = 5; each state valued sure / maybe / impossible, sampled 3 times. Crosswords used depth-first search.
why = "Some problems need trying ideas and backing out of bad ones; one chain of thought can't undo a step."
key_points = ["A thought is one step; propose several at each point", "A judge scores states; keep the best b, or backtrack", "Game of 24: chain of thought 4%, tree of thoughts 74%"]

[pretest]
question = "A chain of thought makes a bad first step in a puzzle. Can it go back and try another?"
answer = "No: it only writes forward. A tree search keeps alternatives and can back up."

[mistake]
wrong = "Tree of thoughts is a new kind of model, trained to search."
right = "It's a program around an ordinary model: the model proposes and judges thoughts, and plain code runs the search."

[paper]
title = "Tree of Thoughts: Deliberate Problem Solving with Large Language Models"
authors = ["Shunyu Yao", "Dian Yu", "Jeffrey Zhao", "Izhak Shafran", "Thomas L. Griffiths", "Yuan Cao", "Karthik Narasimhan"]
venue = "NeurIPS 2023"
year = 2023
arxiv = "2305.10601"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "root", label = "4 5 6 10" },
  { id = "a", label = "5 10 24: sure?" },
  { id = "a1", label = "all 10 impossible ✗" },
  { id = "b", label = "6 9 10: maybe" },
  { id = "c", label = "6 10 20: maybe" },
  { id = "c1", label = "4 20: sure" },
  { id = "c2", label = "24 ✓" },
]
edges = [
  { from = "root", to = "a", op = "6 × 4" }, { from = "root", to = "b", op = "5 + 4" },
  { from = "root", to = "c", op = "5 × 4" }, { from = "a", to = "a1", op = "any" },
  { from = "c", to = "c1", op = "10 − 6" }, { from = "c1", to = "c2", op = "20 + 4" },
]

[[cards]]
id = "predict-judge-calls-6-4"
type = "predict"
front = "The judge calls 6 × 4 = 24 sure, but 5 and 10 can't be used up. With b = 1, what happens?"
back = "The search dead-ends: its one kept state fails, with nothing to fall back on."

[[cards]]
id = "name-thought-tree-thoughts"
type = "name"
front = "What is a \"thought\" in tree of thoughts?"
back = "One coherent step toward the answer, like one equation in the Game of 24."

[[cards]]
id = "code-write-keep-best-states"
type = "code"
front = "Write `keep_best(states, scores, b)`: the b best-scored states, ties in order, zero scores dropped."
exercise = "keep-best"
back = "Sort `zip(states, scores)` by score, highest first (a stable sort keeps ties in order), drop zeros, take the first b."

[[explainers]]
title = "Tree of Thoughts (ToT)"
by = "DAIR.AI (Prompt Engineering Guide)"
url = "https://www.promptingguide.ai/techniques/tot"
kind = "article"
note = "The Game of 24 set-up step by step: propose equations, judge sure / maybe / impossible, keep five."

[[explainers]]
title = "tree-of-thought-llm (official code for the paper)"
by = "Princeton NLP (Shunyu Yao)"
url = "https://github.com/princeton-nlp/tree-of-thought-llm"
kind = "code"
note = "The real prompts and breadth-first search the paper ran, with a Game of 24 quick start."
+++

## In one sentence
Tree of thoughts (ToT) has a model propose several next steps, judge them, and search: keep the best few, or back up.

## Picture it
A maze in pencil: try a turn; at a dead end, rub it out and try another. Breaks down where: the model's "dead end" is a guess, and can be wrong.

## How it works
A chain of thought commits to each step. Tree of thoughts (Yao et al. 2023) wraps the model in a search over thoughts (single steps, like one equation). Each round:
1. Propose: the model offers several next thoughts.
2. Judge: the model rates each new state sure, maybe or impossible.
3. Keep: breadth-first keeps the b best, like beam search's k drafts but scored by the judge. Depth-first follows the best and backs up from impossible ones.

In the Game of 24 (make 24 from four numbers with + − × ÷), GPT-4 with chain of thought solved 4% of 100 games; ToT with b = 5, 74%, for many more model calls.

## Worked example
Puzzle 4 5 6 10. The offline stand-in proposes 19 first thoughts; its toy judge calls "6 × 4 = 24" sure (a 24 is there already) and the other 18 maybe.
One chain, first idea each time: 5 + 4 = 9, 10 + 6 = 16, 16 + 9 = 25. Wrong, and no way back.
b = 1 keeps only 6 × 4 = 24; all 10 next states from 5 10 24 are impossible, so it fails.
b = 4 also keeps 5 × 4 = 20 (the 3rd maybe) and finds 10 − 6 = 4, then 20 + 4 = 24.
Depth-first tries 6 × 4 first, backs up, and finds the same answer after judging 63 states.

```python check
import prompting as pr
first = pr.propose((pr.PUZZLE, ()))
verdicts = [pr.judge(s) for s in first]
assert len(first) == 19 and verdicts.count("sure") == 1 and verdicts.count("maybe") == 18
assert first[verdicts.index("sure")][1] == ("6 × 4 = 24",) and 6 * 4 == 24
assert [s[1][-1] for s in first if pr.judge(s) == "maybe"][2] == "5 × 4 = 20"
assert pr.single_chain() == (("5 + 4 = 9", "10 + 6 = 16", "16 + 9 = 25"), False) and 16 + 9 == 25
after = pr.propose(((5, 10, 24), ()))
assert len(after) == 10 and all(pr.judge(s) == "impossible" for s in after)
assert pr.tree_search_bfs(beam=1)[0] is None and pr.tree_search_bfs(beam=3)[0] is None
assert pr.tree_search_bfs(beam=4)[0] == ("5 × 4 = 20", "10 − 6 = 4", "20 + 4 = 24") and 10 - 6 == 4 and 20 + 4 == 24
assert pr.tree_search_dfs() == (("5 × 4 = 20", "10 − 6 = 4", "20 + 4 = 24"), 63)
```

## The name
- **thought**: one coherent step, here one equation.
- **tree**: each state branches into several thoughts; a chain of thought is one path.

## Try it
```python
import prompting as pr
for state in pr.propose((pr.PUZZLE, ()))[:6]:              # the first 6 of 19 proposed thoughts
    print(state[1][-1], "->", state[0], pr.judge(state))
print("one chain:", pr.single_chain())
for b in [1, 3, 4, 5]:
    print("breadth-first, b =", b, pr.tree_search_bfs(beam=b))   # (equations or None, states judged)
print("depth-first:", pr.tree_search_dfs())
# Change: pass puzzle=(1, 1, 4, 6) to single_chain and tree_search_bfs. Predict whether b = 1 works now.
```

## Break it
- Wrap `pr.judge` so it never says "sure" with 3 numbers left (say "maybe" instead). Predict which beam widths now find 24.

## Exercises
### keep-best
Write `keep_best(states, scores, b)`: the `b` states with the highest scores, highest first. States with equal scores keep their original order, and states scored 0 (impossible) are dropped.

```python
def keep_best(states, scores, b):
    ...  # your code
```
```python solution
def keep_best(states, scores, b):
    ranked = sorted(zip(states, scores), key=lambda pair: -pair[1])   # stable: ties keep their order
    return [state for state, score in ranked if score > 0][:b]
```
```python test
import prompting as pr
assert keep_best(["a", "b", "c"], [0.5, 1.0, 0.5], 2) == ["b", "a"]
assert keep_best(["a", "b", "c"], [0.5, 0.0, 0.5], 5) == ["a", "c"], "drop impossible states"

# Edge cases: everything impossible, and b = 0.
assert keep_best(["a", "b"], [0.0, 0.0], 3) == []
assert keep_best(["a", "b"], [1.0, 0.5], 0) == []

# On the page's puzzle: b = 4 keeps the sure guess and the first three maybes.
first = pr.propose((pr.PUZZLE, ()))
kept = keep_best(first, [pr.VALUE[pr.judge(s)] for s in first], 4)
assert [s[1][-1] for s in kept] == ["6 × 4 = 24", "5 + 4 = 9", "5 − 4 = 1", "5 × 4 = 20"]
```
