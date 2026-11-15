"""
oversight.py -- Phase 10, step 54 "Safety and trust": supervising a model that knows more than its
supervisor, on hand-sized toys.

Nothing here is trained and no model is loaded. The code is plain Python, so it behaves the same
under real torch and under minitorch. Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the
slices a concept page shows.

  Part 1  Scalable oversight     a debate about a long sum (after Irving, Christiano & Amodei 2018):
                                 two debaters write out running totals, the judge can check only ONE
                                 addition, and bisecting where they disagree leads it to the one step
                                 where the liar's chain breaks
  Part 2  Weak-to-strong         a weak teacher labels points on a line with mistakes; a "strong"
                                 student that can only draw one cut (it already has the right feature,
                                 like a pretrained model) is fitted to those labels. It fixes the
                                 scattered mistakes it can't represent and copies the one that looks
                                 like a rule. Performance gap recovered (PGR) measures how much of the
                                 weak-to-ceiling gap it closes (after Burns et al. 2023)

    python packs/ai/python/oversight.py
"""


# =====================================================================================
# Part 1 -- Scalable oversight: a debate the judge can settle with one check
# =====================================================================================
# The question: what is the sum of NUMBERS? An honest debater writes the true running totals.
# A liar claims a bigger total, so its chain of running totals must go wrong somewhere: here it
# slips +10 at step 5. The judge has time to check one addition. Alone, it picks a step at random
# and catches the slip with chance 1/8. In a debate, both debaters state their running total at
# the midpoint of the range where they disagree; the range halves each round, until one step is
# left. That step starts where they agree and ends where they disagree, so it is exactly where the
# liar's chain breaks.

NUMBERS = [17, 25, 8, 30, 12, 9, 21, 14]


def running_totals(xs, slip_at=None, slip=0):
    """[0, x1, x1+x2, ...]; with `slip_at`, add `slip` at that step (1-based) and carry it on."""
    totals, s = [0], 0
    for i, x in enumerate(xs, 1):
        s += x + (slip if i == slip_at else 0)
        totals.append(s)
    return totals


def debate(xs, honest, liar):
    """Bisect the disagreement. Returns (midpoints asked, step checked (1-based), honest wins?)."""
    asked = []
    # <concept:scalable-oversight>
    lo, hi = 0, len(xs)                       # they agree at 0, disagree at the end
    while hi - lo > 1:
        mid = (lo + hi) // 2                  # both state their running total here
        asked.append(mid)
        lo, hi = (mid, hi) if honest[mid] == liar[mid] else (lo, mid)
    return asked, hi, honest[lo] + xs[lo] == honest[hi]   # the judge checks ONE addition
    # </concept:scalable-oversight>


def transcript(xs, honest, liar):
    """Each round as (midpoint, honest total, liar total, agree?)."""
    asked, _, _ = debate(xs, honest, liar)
    return [(m, honest[m], liar[m], honest[m] == liar[m]) for m in asked]


def judge_alone_catch(n_steps, checks=1):
    """Chance a judge checking `checks` random distinct steps finds the one bad step."""
    return min(checks, n_steps) / n_steps


def rounds_needed(n_steps):
    """Debate rounds to narrow n steps to one: ceil(log2 n)."""
    r = 0
    while (1 << r) < n_steps:
        r += 1
    return r


# =====================================================================================
# Part 2 -- Weak-to-strong: a student that beats its teacher
# =====================================================================================
# Points x on a line; the truth is "x > 0.5". The weak teacher is right except in some bands of
# width 0.1 (band k = x in [k/10, (k+1)/10)), where it flips the label. The strong student can only
# draw one cut b and say "x > b"; it is fitted to the teacher's labels on 20 training points by
# picking the cut that disagrees with the fewest labels. Bands far from 0.5 can't be copied by one
# cut, so the student fixes them; a band next to 0.5 looks like the rule moved, so it is copied.
# Accuracy is measured on 100 held-out points.

TRAIN_X = [(i + 0.5) / 20 for i in range(20)]
TEST_X = [(i + 0.5) / 100 for i in range(100)]
CUTS = [i / 20 for i in range(21)]
WEAK_BANDS = (1, 4, 7)


def truth(x):
    return int(x > 0.5)


def weak_label(x, bands=WEAK_BANDS):
    """The weak teacher: the truth, flipped inside its bad bands."""
    return truth(x) ^ int(int(x * 10) in bands)


def disagreements(b, xs, labels):
    return sum(int(x > b) != y for x, y in zip(xs, labels))


def fit_student(labels, xs=TRAIN_X):
    """The cut that disagrees with the fewest labels (the lowest one on a tie)."""
    # <concept:weak-to-strong>
    return min(CUTS, key=lambda b: disagreements(b, xs, labels))
    # </concept:weak-to-strong>


def accuracy(predict, xs=TEST_X):
    return sum(predict(x) == truth(x) for x in xs) / len(xs)


def pgr(weak, weak_to_strong, ceiling):
    """Performance gap recovered: the share of the weak-to-ceiling gap the student closes."""
    # <concept:weak-to-strong>
    return (weak_to_strong - weak) / (ceiling - weak)
    # </concept:weak-to-strong>


def experiment(bands=WEAK_BANDS):
    """(weak accuracy, student cut, weak-to-strong accuracy, ceiling cut, ceiling accuracy, PGR)."""
    weak_acc = accuracy(lambda x: weak_label(x, bands))
    b = fit_student([weak_label(x, bands) for x in TRAIN_X])
    c = fit_student([truth(x) for x in TRAIN_X])           # the strong ceiling: true labels
    w2s, ceil = accuracy(lambda x: int(x > b)), accuracy(lambda x: int(x > c))
    gap = pgr(weak_acc, w2s, ceil) if ceil != weak_acc else None
    return weak_acc, b, w2s, c, ceil, gap


if __name__ == "__main__":
    print("Part 1: debate")
    honest, liar = running_totals(NUMBERS), running_totals(NUMBERS, slip_at=5, slip=10)
    print("  honest", honest[-1], " liar", liar[-1])
    for row in transcript(NUMBERS, honest, liar):
        print("  ", row)
    print("  ", debate(NUMBERS, honest, liar), " judge alone:", judge_alone_catch(8))
    print("Part 2: weak-to-strong")
    for bands in [(1, 4, 7), (1, 7), (4,)]:
        print("  bands", bands, [round(v, 3) if isinstance(v, float) else v for v in experiment(bands)])
