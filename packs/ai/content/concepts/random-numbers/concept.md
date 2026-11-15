+++
slug = "random-numbers"
review = "draft"
name = "A 'random' number from a computer is produced by a deterministic algorithm — a pseudorandom number generator — that starts from a seed and grinds out a sequence that *looks* statistically random. Same seed in, same sequence out, every single time. That determinism is the whole point: it's what makes an experiment, or a training run, reproducible."
roots = "Early PRNGs: von Neumann's middle-square method (1946) was fast but famously flawed, quickly collapsing into short repeating cycles; Lehmer's linear congruential generator (1949) fixed that and became the workhorse design for decades."
code = ["random-numbers"]

[paper]
title = "Mathematical Methods in Large-Scale Computing Units"
authors = ["D. H. Lehmer"]
venue = "Proceedings of the Second Symposium on Large-Scale Digital Calculating Machinery"
year = 1949    # VERIFY: the symposium was held in 1949; the proceedings volume (Harvard University Press) was published in 1951 — exact publication year uncertain from primary sources available here.
arxiv = ""
doi = ""
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["1", "2", "3", "4", "5", "6"]
probs = [0.17, 0.17, 0.17, 0.17, 0.16, 0.16]

[[cards]]
type = "fact"
front = "What was wrong with von Neumann's 1946 middle-square method, and what 1949 design replaced it as the standard?"
back = "Middle-square generators quickly collapse into short repeating cycles. Lehmer's 1949 linear congruential generator fixed that and became the standard approach for decades."

[[cards]]
type = "name"
front = "Why call it a *pseudo*random number generator instead of just a random number generator?"
back = "The sequence isn't actually random — it's produced by a fixed, deterministic algorithm from a seed. It's called 'pseudo' because it only needs to look statistically random, not to be unpredictable."

[[cards]]
type = "predict"
front = "You call `torch.manual_seed(0)`, then draw with `torch.randint`. Later you call `torch.manual_seed(0)` again and draw the same way. Do the two draws match?"
back = "Yes — identical. The seed fully determines every number the generator produces next; reseeding with the same value resets it to the same starting state."

[[cards]]
type = "code"
front = "Complete `seeded_draw` so it seeds the generator, then returns `n` random integers in `[0, high)` as a plain Python list."
exercise = "seeded-draw"
back = "`torch.manual_seed(seed)` fixes the generator's state, then `torch.randint(high, (n,))` draws from it; `.tolist()` turns the result into plain Python ints."
+++

## Explain

"Random" is doing something slightly dishonest here: a computer can't flip an actual coin, so it uses a **pseudorandom number generator** (PRNG) — an algorithm that starts from a **seed** number and produces a long sequence of outputs that pass statistical tests for randomness, even though every step is completely deterministic. Feed it the same seed twice, and you get the exact same sequence back both times.

That determinism sounds like the opposite of what you'd want, but it's essential for building and debugging anything that uses randomness. `torch.manual_seed(0)` fixes the generator's starting state; every `torch.randint`, `torch.multinomial`, or other random draw that follows is now fully reproducible. Without seeding, two runs of the same training script would pick different random batches, initialize weights differently, and be almost impossible to compare or debug.

`torch.randint(high, (n,))` draws `n` integers, each uniformly in `[0, high)` — every value in that range is (in the long run) equally likely, which is exactly the uniform probability distribution from the previous concept. A single draw won't look perfectly even, but averaged over many draws the counts settle toward that shape.

Randomness shows up constantly in training a model: which chunk of text becomes the next training example, how weights get initialized before any training happens, which neurons dropout (a later concept) turns off. None of that requires true unpredictability — it just needs numbers that behave statistically like chance, and a seed you can pin down when you need the same run twice.

`torch.manual_seed` sets one *global* generator that every later random call reads from and advances, so seeding once at the start of a script is usually enough — call it again mid-run only if you deliberately want to reset back to a known state, for example so two different pieces of code draw the same "random" numbers for a fair comparison.

## Math

A linear congruential generator — the design Lehmer introduced in 1949 and the ancestor of many PRNGs since — produces its next value from its current state $x_n$ by:

$$x_{n+1} = (a \cdot x_n + c) \bmod m$$

for fixed constants $a$, $c$, and modulus $m$. Everything about the sequence is determined by the seed $x_0$: run the same recurrence from the same $x_0$ and every subsequent $x_n$ comes out identical. The "randomness" is entirely in how unpredictable the sequence *looks* to something that doesn't know $a$, $c$, $m$, and $x_0$ — not in any actual chance event.

`torch.randint(high, (n,))` draws $n$ values uniformly from $\{0, 1, \dots, \text{high} - 1\}$: in the limit of many draws, each value appears with probability $\frac{1}{\text{high}}$, matching the uniform distribution.

## Try it

```python
for seed in (0, 0, 1):
    torch.manual_seed(seed)
    draw = torch.randint(0, 1_000_000, (5,)).tolist()
    print("seed", seed, "->", draw)
```

## Exercises

### seeded-draw
Seed the global random generator, then draw a fixed number of random integers as a plain list.

```python
def seeded_draw(seed, high, n):
    ...  # your code
```
```python solution
def seeded_draw(seed, high, n):
    torch.manual_seed(seed)
    return torch.randint(high, (n,)).tolist()
```
```python test
# Same seed -> identical sequence, every time.
a = seeded_draw(0, 1_000_000, 5)
b = seeded_draw(0, 1_000_000, 5)
assert a == b

# Different seed -> (overwhelmingly likely, with a range this large) a different sequence.
c = seeded_draw(1, 1_000_000, 5)
assert c != a

# Edge case: drawing zero numbers should just return an empty list, no error.
assert seeded_draw(0, 100, 0) == []
```
