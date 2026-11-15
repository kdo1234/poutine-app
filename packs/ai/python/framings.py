"""
framings.py -- Phase 10, step 55 "Framings and critiques": three ways of looking at what neural
networks are, each as a few readable lines small enough to check by hand.

Nothing here is trained at scale and no model is loaded. Every function runs in well under a
second, under real PyTorch and under minitorch (the numpy torch used in the app); the code is
plain Python, so both backends give the same numbers. Randomness uses Python's `random` with
fixed seeds. Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a page shows.

  Part 1  Software 2.0          the same function, Celsius to Fahrenheit, written by hand
                                (Software 1.0) and found by gradient descent from 5 examples
                                (Software 2.0); one wrong example changes the program
  Part 2  Stochastic parrots    a bigram "parrot": counts which word follows which, then
                                babbles fluent-looking sentences it never saw, with no memory
                                beyond the last word
  Part 3  Moravec's paradox     a table of milestone years: skills hard for people fell early,
                                skills a toddler has fell late or not yet

    python packs/ai/python/framings.py               # real torch
    python packs/ai/python/framings.py --minitorch   # the numpy torch used in the app
"""

import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402,F401  (imported so both backends load this module the same way)


# =====================================================================================
# Part 1 -- Software 2.0: a program found by optimization instead of written by hand
# =====================================================================================
# Karpathy 2017, "Software 2.0" (Medium essay): Software 1.0 is code a person writes;
# Software 2.0 is a network's weights, found by optimization against a dataset and a goal.
# The programmer's job becomes curating the examples. A cartoon: Celsius to Fahrenheit.
# The 1.0 program is one line. The 2.0 program is two numbers, w and b, in `w * c + b`,
# found by gradient descent on 5 examples (Celsius -2 .. 2, kept small so a learning rate
# of 0.1 is stable). Two parameters, a few hundred plain-Python steps.

def to_fahrenheit(c):
    """Software 1.0: a person wrote the rule."""
    return c * 9 / 5 + 32


EXAMPLES_C = [-2, -1, 0, 1, 2]
EXAMPLES_F = [to_fahrenheit(c) for c in EXAMPLES_C]   # 28.4, 30.2, 32.0, 33.8, 35.6


def fit_line(xs, ys, steps, lr=0.1):
    """Software 2.0: find w, b so that w * x + b matches the examples (average squared
    error), by gradient descent from w = b = 0. Returns (w, b)."""
    w, b, n = 0.0, 0.0, len(xs)
    # <concept:software-2>
    for _ in range(steps):
        err = [w * x + b - y for x, y in zip(xs, ys)]            # how wrong on each example
        w -= lr * 2 * sum(e * x for e, x in zip(err, xs)) / n    # slope of the error for w
        b -= lr * 2 * sum(err) / n                               # ... and for b
    # </concept:software-2>
    return w, b


def learned_program(xs, ys, steps=200):
    """The Software 2.0 program itself: a function whose behaviour came from the examples."""
    w, b = fit_line(xs, ys, steps)
    return lambda c: w * c + b


def with_bad_example(ys, index=4, error=10.0):
    """The same examples with one label recorded `error` degrees too high."""
    return [y + error if i == index else y for i, y in enumerate(ys)]


# =====================================================================================
# Part 2 -- Stochastic parrots: fluent text from counts, with no meaning behind it
# =====================================================================================
# Bender, Gebru, McMillan-Major & Shmitchell 2021 (FAccT '21): a language model stitches
# together forms it has seen, by probability, "without any reference to meaning". This is
# the smallest possible such model, a bigram model: it counts which word follows which in a
# tiny corpus, then samples one word at a time. Every word pair it writes was in the corpus;
# the sentences often weren't. Its only memory is the last word. (Real LLMs condition on the
# whole context and are far richer; whether they build internal models of the world is
# exactly what the debate is about. This toy only shows fluency without understanding.)

CORPUS = "the cat sat on the mat . the dog sat on the rug . the cat ate the fish . the dog chased the cat ."


def bigram_counts(words):
    """{word: {next word: how many times it followed}}."""
    counts = {}
    # <concept:stochastic-parrots>
    for a, b in zip(words, words[1:]):          # every neighbouring pair of words
        counts.setdefault(a, {})
        counts[a][b] = counts[a].get(b, 0) + 1  # one more time b followed a
    # </concept:stochastic-parrots>
    return counts


def next_word_probs(counts, word):
    """The parrot's next-word probabilities after `word`: counts divided by their total."""
    following = counts.get(word, {})
    total = sum(following.values())
    return {w: n / total for w, n in following.items()}


def babble(counts, start="the", seed=0, max_words=12):
    """Sample one sentence: start at `start`, pick each next word in proportion to its
    count, stop after "." or `max_words` words."""
    rng = random.Random(seed)
    out = [start]
    while out[-1] != "." and len(out) < max_words and counts.get(out[-1]):
        following = counts[out[-1]]
        words = list(following)
        out.append(rng.choices(words, [following[w] for w in words])[0])
    return " ".join(out)


def corpus_sentences(text=CORPUS):
    """The corpus's own sentences, each ending in " ."."""
    return [s.strip() + " ." for s in text.split(" .") if s.strip()]


def all_pairs_seen(sentence, counts):
    """True when every neighbouring word pair in `sentence` occurs in the counts."""
    words = sentence.split()
    return all(b in counts.get(a, {}) for a, b in zip(words, words[1:]))


# =====================================================================================
# Part 3 -- Moravec's paradox: what is hard for people fell early, toddler skills late
# =====================================================================================
# Moravec 1988, Mind Children (pp. 15-16): adult-level performance on intelligence tests or
# checkers is comparatively easy for computers; a one-year-old's perception and mobility are
# hard. Minsky and Brooks made similar points in the 1980s. Year = when a computer first
# matched skilled people at the task (None: not reached as of 2026).
#   1961  SAINT (Slagle): solved 84 of 86 symbolic integration problems, freshman-calculus level
#   1997  Deep Blue beat world chess champion Garry Kasparov in a match
#   2015  ResNet (He et al.): 3.57% top-5 error on ImageNet, below the 5.1% human estimate
#         (Karpathy's own attempt, reported in Russakovsky et al. 2015)
#   None  a robot that tidies any unfamiliar home: research demos only, as of 2026

HARD_FOR_PEOPLE = "hard for people"
EASY_FOR_TODDLERS = "easy for a toddler"

# <concept:moravec-paradox>
MILESTONES = [                                              # (task, who finds it easy, year)
    ("integrate freshman calculus problems", HARD_FOR_PEOPLE, 1961),
    ("beat the world chess champion", HARD_FOR_PEOPLE, 1997),
    ("name the object in a photo", EASY_FOR_TODDLERS, 2015),
    ("tidy an unfamiliar home", EASY_FOR_TODDLERS, None),   # not yet, as of 2026
]
# </concept:moravec-paradox>


def solved_by(milestones, year):
    """Tasks computers had matched skilled people at by `year` (None = not yet)."""
    return [task for task, _, done in milestones if done is not None and done <= year]


def years_apart(milestones, task_a, task_b):
    """Years between two tasks' milestones."""
    year = {task: done for task, _, done in milestones}
    return year[task_b] - year[task_a]


def _demo():
    for steps in (1, 10, 50, 200):
        w, b = fit_line(EXAMPLES_C, EXAMPLES_F, steps)
        print(f"{steps:3d} steps: w = {w:.4f}, b = {b:.4f}, 100 C -> {w * 100 + b:.2f} F")
    bad = learned_program(EXAMPLES_C, with_bad_example(EXAMPLES_F))
    print("one bad example, 100 C ->", round(bad(100), 2))
    counts = bigram_counts(CORPUS.split())
    print("after 'the':", next_word_probs(counts, "the"))
    for seed in range(4):
        print("parrot:", babble(counts, seed=seed))
    for year in (1970, 2000, 2026):
        print(year, solved_by(MILESTONES, year))


if __name__ == "__main__":
    _demo()
