+++
slug = "arena-ratings"
tier = "core"
review = "draft"
code = ["arena-ratings"]

why = "Head-to-head votes from many people rank chat models on real prompts, if you know what the ratings can't see."
key_points = ["Each vote is one game: A beat B", "Elo nudges ratings game by game; Bradley-Terry fits all votes at once", "Style, small samples and private testing can skew the board"]

[pretest]
question = "A model rated 400 points above another wins one more vote. Should its rating jump a lot?"
answer = "No: it was expected to win 10 times in 11, so it barely moves."

[mistake]
wrong = "An arena rating measures which model gives the most correct answers."
right = "It measures which replies voters preferred; length, formatting and tone sway votes, so style control tries to subtract them."

[paper]
title = "Chatbot Arena: An Open Platform for Evaluating LLMs by Human Preference"
authors = ["Wei-Lin Chiang", "Lianmin Zheng", "Ying Sheng", "Anastasios Nikolas Angelopoulos", "Tianle Li", "Dacheng Li", "Hao Zhang", "Banghua Zhu", "Michael Jordan", "Joseph E. Gonzalez", "Ion Stoica"]
venue = "ICML 2024 (PMLR 235)"
year = 2024
arxiv = "2403.04132"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [0, 11]
[[viz.params.series]]
label = "A's Elo rating, vote by vote"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
y = [1000, 1016, 1031, 1012, 1027, 1041, 1054, 1066, 1044, 1044, 1044, 1044]
[[viz.params.series]]
label = "B's Elo rating"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
y = [1000, 984, 969, 988, 988, 988, 988, 988, 988, 1003, 1017, 997]
[[viz.params.series]]
label = "C's Elo rating"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
y = [1000, 1000, 1000, 1000, 985, 970, 958, 946, 967, 952, 939, 958]
[[viz.params.series]]
label = "Bradley-Terry, all 11 votes at once: A 1120"
x = [0, 11]
y = [1120, 1120]
[[viz.params.series]]
label = "Bradley-Terry: B 1000"
x = [0, 11]
y = [1000, 1000]
[[viz.params.series]]
label = "Bradley-Terry: C 880"
x = [0, 11]
y = [880, 880]

[[cards]]
id = "predict-same-arena-votes-arrive"
type = "predict"
front = "The same arena votes arrive in a different order. Do Elo and Bradley-Terry ratings change?"
back = "Elo's do; Bradley-Terry's don't: it fits all votes at once."

[[cards]]
id = "name-400-point-rating-gap"
type = "name"
front = "What does a 400-point rating gap mean?"
back = "The higher-rated model is expected to win 10 games for every 1 it loses."

[[cards]]
id = "code-write-elo-update-r"
type = "code"
front = "Write `elo_update(r_win, r_lose, k=32)`: both ratings after one game."
exercise = "elo-update"
back = "`e = 1 / (1 + 10 ** ((r_lose - r_win) / 400))`; winner gains `k * (1 - e)`, loser loses it."

[[explainers]]
title = "Chatbot Arena: New models & Elo system update"
by = "LMSYS Org"
url = "https://www.lmsys.org/blog/2023-12-07-leaderboard/"
kind = "article"
note = "Why the arena moved from game-by-game Elo to Bradley-Terry, with confidence intervals shown."

[[explainers]]
title = "Does style matter? Disentangling style and substance in Chatbot Arena"
by = "LMSYS Org"
url = "https://www.lmsys.org/blog/2024-08-28-style-control/"
kind = "article"
note = "How length and markdown sway votes, and how the ranking shifts once they are controlled."
+++

## In one sentence
An arena turns people's "A beat B" votes between anonymous models' replies into ratings, as chess does.

## Picture it
A chess ladder: every game nudges both players' ratings. Breaks down where: voters reward style; long, well-formatted replies win votes beyond their substance.

## How it works
Chatbot Arena (Chiang et al. 2024): a visitor sees two anonymous replies to their prompt and votes. Each vote is a game.

$$P(\text{A beats B}) = \frac{1}{1 + 10^{(R_B - R_A)/400}}$$

In words: the rating gap sets the win chance; 400 points is 10-to-1 odds. The reward model's sigmoid of a gap, rescaled.

Elo updates after each game: the winner gains 32 × (1 − its win chance), the loser drops as much, so ratings depend on game order. Bradley–Terry fits all votes at once; the arena switched in December 2023. Refitting on resampled votes gives each rating a range.

Weak points: "style control" subtracts length and formatting's pull. Singh et al. (2025) found labs privately testing many variants, publishing the best one.

## Worked example
A and B start at 1000; A wins. A's win chance was 0.5, so A gains 32 × 0.5 = 16: 1016 and 984.
A at 1400 beats B at 1000: chance 10 ÷ 11 = 0.91, so A gains only 32 ÷ 11 = 2.9. Had B won, B gains 29.1.
Eleven votes among A, B and C: Elo ends at A 1044 in one order, A 1056 in another.
Bradley–Terry, either order: strengths 4 : 2 : 1, ratings A 1120, B 1000, C 880.
A beats B with chance 4 ÷ (4 + 2) = 0.67, the same as 1 ÷ (1 + 10^(−120.4 ÷ 400)).
```python check
import math
import grading as gr
assert gr.elo_expected(1000, 1000) == 0.5 and gr.elo_update(1000, 1000) == (1016.0, 984.0)
assert round(gr.elo_expected(1400, 1000), 2) == 0.91 and round(gr.elo_update(1400, 1000)[0] - 1400, 1) == 2.9
assert round(gr.elo_update(1000, 1400)[0] - 1000, 1) == 29.1
models = ["A", "B", "C"]
assert round(gr.elo_ratings(gr.toy_votes(), models)["A"]) == 1044 and round(gr.elo_ratings(gr.interleaved_votes(), models)["A"]) == 1056
bt = gr.bradley_terry(gr.toy_votes(), models)
bt2 = gr.bradley_terry(gr.interleaved_votes(), models)
assert {m: round(r) for m, r in bt.items()} == {"A": 1120, "B": 1000, "C": 880} and max(abs(bt[m] - bt2[m]) for m in models) < 1e-9
assert round(bt["A"] - bt["B"], 1) == 120.4 and round(4 / 6, 2) == 0.67 and abs(gr.elo_expected(bt["A"], bt["B"]) - 4 / 6) < 1e-9
h = gr.elo_history(gr.toy_votes(), models)
assert [round(x["A"]) for x in h] == [1000, 1016, 1031, 1012, 1027, 1041, 1054, 1066, 1044, 1044, 1044, 1044]
assert [round(x["B"]) for x in h] == [1000, 984, 969, 988, 988, 988, 988, 988, 988, 1003, 1017, 997]
assert [round(x["C"]) for x in h] == [1000, 1000, 1000, 1000, 985, 970, 958, 946, 967, 952, 939, 958]
```

## The name
- **Elo**: Arpad Elo, a physicist; a name, not "ELO".
- **Bradley–Terry**: Ralph Bradley and Milton Terry's 1952 model of paired comparisons.
- **arena**: models face off, anonymous until the vote.

## Try it
```python
import grading as gr
models, votes = ["A", "B", "C"], gr.toy_votes()          # 11 votes, each (winner, loser)
print("Elo, grouped: ", {m: round(r) for m, r in gr.elo_ratings(votes, models).items()})
print("Elo, shuffled:", {m: round(r) for m, r in gr.elo_ratings(gr.interleaved_votes(), models).items()})
print("Bradley-Terry:", {m: round(r) for m, r in gr.bradley_terry(votes, models).items()})
print("90% ranges:", {m: (round(lo), round(hi)) for m, (lo, hi) in gr.rating_range(votes, models, n=50).items()})
for k in [8, 32, 128]:                                       # how far one game moves a rating
    print("k =", k, "-> A beats B from 1000 each:", gr.elo_update(1000, 1000, k))
# Change: votes = gr.toy_votes() * 10. Predict whether Bradley-Terry's ratings move, and the ranges.
```

## Break it
- Drop both of C's wins from the votes and refit Bradley–Terry. Predict what happens to a model that never wins.

## Exercises

### elo-update
Write `elo_update(r_win, r_lose, k=32)`: the winner's expected chance is `1 / (1 + 10 ** ((r_lose - r_win) / 400))`. The winner gains `k × (1 − chance)` and the loser loses the same. Return both new ratings.

```python
def elo_update(r_win, r_lose, k=32):
    ...
```
```python solution
def elo_update(r_win, r_lose, k=32):
    chance = 1 / (1 + 10 ** ((r_lose - r_win) / 400))
    move = k * (1 - chance)                     # big for an upset, small for a sure thing
    return r_win + move, r_lose - move
```
```python test
assert elo_update(1000, 1000) == (1016.0, 984.0), "even match: half of k"
w, l = elo_update(1400, 1000)
assert abs(w - (1400 + 32 / 11)) < 1e-9 and abs(l - (1000 - 32 / 11)) < 1e-9, "expected win: small move"
w, l = elo_update(1000, 1400)
assert abs(w - (1000 + 320 / 11)) < 1e-9, "upset: big move"
assert abs(sum(elo_update(1234, 987, k=20)) - (1234 + 987)) < 1e-9, "points only move between the two"
assert elo_update(1000, 1000, k=0) == (1000, 1000)
```
