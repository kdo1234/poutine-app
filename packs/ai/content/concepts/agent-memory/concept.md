+++
slug = "agent-memory"
tier = "core"
review = "draft"
code = ["agent-memory"]

# Checked 2026-09-29. Park et al. 2023 (arXiv 2304.03442, UIST '23): retrieval score = recency + importance
# + relevance, each min-max scaled to [0, 1], all weights 1; recency decays by 0.995 per game hour since last
# retrieval; importance rated 1-10 by the model; relevance = cosine similarity of embeddings. Packer et al.
# 2023 (arXiv 2310.08560): "virtual context management", moving data between memory tiers as an operating
# system does. Liu et al., "Lost in the Middle: How Language Models Use Long Contexts" (arXiv 2307.03172,
# TACL 2024, vol. 12): accuracy highest with the relevant text at the start or end; GPT-3.5-Turbo with the
# answer in the middle scored below its closed-book 56.1%.
why = "The model can use only what is in its window, so what you put there decides what it knows."
key_points = ["The window is the only working memory; the app refills it", "Sliding window, summaries, or notes retrieved from a long-term store", "More context costs more and can hide facts in the middle"]

[pretest]
question = "Your chat app keeps only the newest turns that fit. The user's name was in turn 1 of 50. Can the model use it?"
answer = "No: it left the window. Only a summary or a stored note brings it back."

[mistake]
wrong = "With a million-token window the model remembers everything, so memory strategies aren't needed."
right = "Each call re-sends what you keep and pays for every token, and facts in the middle of long contexts get missed more."

[paper]
title = "Generative Agents: Interactive Simulacra of Human Behavior"
authors = ["Joon Sung Park", "Joseph C. O'Brien", "Carrie J. Cai", "Meredith Ringel Morris", "Percy Liang", "Michael S. Bernstein"]
venue = "UIST 2023"
year = 2023
arxiv = "2304.03442"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[5, 0, 10, 5], [5, 7, 0, 5], [5, 4, 5, 5]]
rowLabels = ["sliding window: I don't know", "summary: Miso", "memory note: Miso"]
colLabels = ["system line", "summary or note", "recent turns", "question"]
caption = "Tokens each strategy spends of a 20-token budget in the offline stand-in. The window keeps only the newest turns, so \"my cat is called Miso\" is gone; a summary or a retrieved note brings it back."

[[cards]]
id = "predict-move-key-fact-middle"
type = "predict"
front = "You move the key fact from the middle of a 20-document prompt to its start. What happens to accuracy?"
back = "It usually rises: models use the start and end of long contexts best."

[[cards]]
id = "why-summarize-old-turns-instead"
type = "why"
front = "Why summarize old turns instead of just dropping them?"
back = "The gist of old facts stays, for a fraction of the tokens."

[[cards]]
id = "code-write-window-turns-budget"
type = "code"
front = "Write `window(turns, budget)`: the newest turns whose word counts fit in the budget, oldest first."
exercise = "fit-window"
back = "Walk the turns newest first, stop at the first that doesn't fit, return them in order."

[[explainers]]
title = "Effective context engineering for AI agents"
by = "Anthropic"
url = "https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents"
kind = "article"
note = "Why the window is a limited budget, and compaction, note-taking and retrieval for long-running agents."

[[explainers]]
title = "LLM Powered Autonomous Agents (Memory)"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2023-06-23-agent/#component-two-memory"
kind = "article"
note = "Short-term memory as the context window, long-term memory as an external store searched when needed."
+++

## In one sentence
Agent memory: the app's rules for what goes into the model's context window each call, since that's all it sees.

## Picture it
A small desk with a filing cabinet behind it: each call, you pick which papers go on the desk. Breaks down where: you can open the cabinet; the model sees only the desk.

## How it works
The window is the model's only working memory; the API keeps nothing between calls. Context engineering is choosing what fills it each call: instructions, tool results, retrieved notes, recent turns.
- **Sliding window**: keep the newest turns that fit; older ones vanish.
- **Summary**: replace old turns with a short summary.
- **Long-term store**: save notes outside; retrieve a few. Generative Agents (Park et al. 2023) scores them by recency + importance + relevance. In MemGPT (Packer et al. 2023) the model moves text in and out itself, with tool calls.

More isn't always better: tokens cost, and models miss facts mid-context (Liu et al. 2023).

## Worked example
Budget 20 tokens (1 word = 1 token here). The system line and "what is my cat called" take 5 each: 10 left.
Sliding window: of 6 earlier 5-token turns, the newest 2 fit. Turn 1, "my cat is called Miso", is gone: "I don't know".
Notes score recency (0.99 per hour) + importance ÷ 10 + share of the key words cat, called. "cat is called Miso", 30 hours old, importance 6: 0.74 + 0.6 + 1.0 = 2.34.
"had toast for breakfast", 2 hours, importance 1: 0.98 + 0.1 + 0 = 1.08. The cat note wins.
It costs 4 tokens, leaving 6: the newest turn fits too, 19 in all. Reply: "Miso".

```python check
import context_tools as ct
assert ct.tokens(ct.SYSTEM) == 5 and ct.tokens(ct.QUESTION) == 5 and len(ct.TURNS) == 6
assert all(ct.tokens(t) == 5 for t in ct.TURNS) and ct.TURNS[0] == "my cat is called Miso"
w = ct.build_context("window", budget=20)
assert w[1:-1] == ct.TURNS[-2:] and ct.used(w) == 20 and ct.toy_answer(w) == "I don't know"
assert ct.DECAY == 0.99 and ct.relevance("cat is called Miso") == 1.0 and ct.relevance("had toast for breakfast") == 0
assert round(0.99 ** 30, 2) == 0.74 and round(0.74 + 0.6 + 1.0, 2) == 2.34 == round(ct.memory_score(ct.NOTES[0]), 2)
assert round(0.99 ** 2, 2) == 0.98 and round(0.98 + 0.1 + 0, 2) == 1.08 == round(ct.memory_score(ct.NOTES[1]), 2)
m = ct.build_context("memory", budget=20)
assert m[1] == "cat is called Miso" and ct.tokens(m[1]) == 4 and m[2:-1] == ct.TURNS[-1:] and ct.used(m) == 19 and ct.toy_answer(m) == "Miso"
```

## The name
- **context engineering**: prompt writing, widened to everything in the window.
- **memory**: stored text the app re-sends; the weights never change.

## Try it
```python
import context_tools as ct
for strategy in ["window", "summary", "memory"]:
    ctx = ct.build_context(strategy, budget=20)
    print(strategy, ct.used(ctx), "tokens ->", ct.toy_answer(ctx), ctx[1:-1])
for note in ct.NOTES:                                  # (text, hours ago, importance)
    print(note, "score", round(ct.memory_score(note), 2))
big = ct.build_context("window", budget=40)             # a bigger window: everything fits
print(ct.used(big), "tokens ->", ct.toy_answer(big))
# Change: budget=15. Predict which strategies still answer "Miso".
```

## Break it
- Set `ct.DECAY = 0.5`, so old notes fade fast. Predict the cat note's score, and whether it still wins.
- Ask about breakfast: `ct.build_context("memory", question="what did I have for breakfast")`. Predict which note is retrieved.

## Exercises
### fit-window
Write `window(turns, budget)`: the newest turns whose word counts (one word = one token) add up to at most `budget`, returned oldest first. Stop at the first turn, going backwards, that doesn't fit.

```python
def window(turns, budget):
    ...
```
```python solution
def window(turns, budget):
    kept, used = [], 0
    for turn in reversed(turns):
        used += len(turn.split())
        if used > budget:
            break
        kept.insert(0, turn)
    return kept
```
```python test
import context_tools as ct
got = window(ct.TURNS, 10)
assert got == ct.TURNS[-2:], f"the newest two 5-word turns fit in 10, got {got}"
assert window(ct.TURNS, 14) == ct.TURNS[-2:], "a third turn would need 15"
assert window(ct.TURNS, 100) == ct.TURNS, "everything fits, in the original order"
# Edge cases: no room at all, and no turns.
assert window(ct.TURNS, 4) == []
assert window([], 10) == []
```
