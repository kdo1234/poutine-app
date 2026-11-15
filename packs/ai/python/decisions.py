"""
decisions.py -- Phase 6, "Fast decisions": models that answer a fixed menu of typed questions
with probabilities instead of writing text, each idea as a few readable lines on hand-sized
tensors.

Nothing here is trained and no model is loaded. Head weights are written by hand (or drawn at
random, untrained) so every number can be checked on paper. Regions fenced
`# <concept:ID>` ... `# </concept:ID>` are the slices a concept page shows.

  Part 1  Classification heads   yes/no = one logit through a sigmoid; pick one = softmax over
                                 just its options; a score = a sigmoid stretched over [lo, hi]
  Part 2  Calibration            reliability table, expected calibration error (ECE), Brier
                                 score, log loss, and temperature scaling fitted by search
  Part 2b Conformal prediction   held-out scores set a threshold; the answer set holds the
                                 truth 90% of the time; an empty or large set means abstain
  Part 3  Parallel decoding      one pass for every position vs one pass per token; why
                                 independent positions can contradict each other
  Part 4  Decision models        a TOY decision head (an illustration, NOT Jev's real design,
                                 which TypeSafe AI has not published): typed questions answered
                                 in one pass from one state vector, plus a proper scoring rule
                                 as the reward

    python packs/ai/python/decisions.py               # real torch
    python packs/ai/python/decisions.py --minitorch   # the numpy torch used in the app

Shapes: d state size, K options in a choice question, N answers, T positions, V vocabulary.
"""

import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402
from torch.nn import functional as F  # noqa: E402


# =====================================================================================
# Part 1 -- Classification heads: a fixed menu of answers
# =====================================================================================
# A GPT ends in lm_head: one score per vocabulary token (V of them). A classification head
# ends in a few scores instead, one per allowed answer, so the answer can't leave the menu.
# h: (d,) the state vector; w: (d,); W: (K, d), one row per option.

# <concept:classification-head>
def yes_no(h, w):                          # one logit through a sigmoid -> P(yes)
    return torch.sigmoid(h @ w)
def pick_one(h, W):                        # one logit per option, softmax over just those
    return torch.softmax(W @ h, dim=-1)
def score(h, w, lo, hi):                   # a sigmoid stretched over the range [lo, hi]
    return lo + (hi - lo) * torch.sigmoid(h @ w)
# </concept:classification-head>


def example_state():
    """The running example's final vector at the last "the" (the logits page): h = [2, 1]."""
    return torch.tensor([2.0, 1.0])


def example_heads():
    """Hand-written weights for three questions about "the cat sat on the ...":
    yes/no "is an animal mentioned?", pick one "where is the cat?" (mat, rug, moon: the logits
    page's rows, so the shares are 0.66, 0.24, 0.10), and a 0-10 score "how calm is it?"."""
    return {
        "animal": torch.tensor([1.0, -1.0]),                                  # logit 2 - 1 = 1
        "where": torch.tensor([[1.0, 0.0], [0.0, 1.0], [0.05, 0.0]]),         # logits 2, 1, 0.1
        "where_options": ["mat", "rug", "moon"],
        "calm": torch.tensor([0.5, -1.0]),                                    # logit 1 - 1 = 0
    }


# =====================================================================================
# Part 2 -- Calibration: does 80% sure mean 80% right?
# =====================================================================================
# conf: (N,) the probability each answer was given; correct: (N,) 1.0 if it was right, else 0.0.

def reliability(conf, correct, n_bins=5):
    """Group answers into equal-width confidence bins. Returns one row per non-empty bin:
    (average confidence, accuracy, count). Calibrated: the first two match in every row."""
    bins = (conf * n_bins).long().clamp(max=n_bins - 1)      # 0.8 in 5 bins -> bin 4
    rows = []
    for b in range(n_bins):
        inside = bins == b
        if bool(inside.any()):
            rows.append((conf[inside].mean().item(), correct[inside].mean().item(), int(inside.sum().item())))
    return rows


def expected_calibration_error(conf, correct, n_bins=5):
    """ECE: the gap |confidence - accuracy| in each bin, averaged with each bin weighted by its
    share of the answers. 0 is perfectly calibrated."""
    # <concept:calibration>
    n, ece = conf.numel(), 0.0
    for avg_conf, accuracy, count in reliability(conf, correct, n_bins):
        ece += count / n * abs(avg_conf - accuracy)      # a bin's gap, weighted by its size
    return ece
    # </concept:calibration>


def brier_score(p, outcome):
    """Mean squared distance between the probability given and what happened (1 or 0)."""
    return ((p - outcome) ** 2).mean()


def log_loss(p, outcome):
    """Cross-entropy for yes/no answers: -log of the probability given to what happened."""
    return -(outcome * torch.log(p) + (1 - outcome) * torch.log(1 - p)).mean()


def fit_temperature(logits, labels, temps=None):
    """Temperature scaling: try one temperature for ALL answers and keep the one with the lowest
    log loss on held-out answers. logits: (N, K); labels: (N,) int64. Nothing else changes, so
    the top pick (and so the accuracy) stays the same; only the confidence moves."""
    if temps is None:
        temps = [0.25 + 0.05 * i for i in range(96)]           # 0.25 ... 5.0
    # <concept:calibration>
    losses = [F.cross_entropy(logits / T, labels).item() for T in temps]
    return temps[losses.index(min(losses))]                     # the best single divisor
    # </concept:calibration>


def overconfident_answers():
    """A toy reliability test: 20 answers from an overconfident model. It says 0.9 on ten of
    them (7 right) and 0.6 on the other ten (5 right). conf, correct: (20,) each."""
    conf = torch.tensor([0.9] * 10 + [0.6] * 10)
    correct = torch.tensor([1.0] * 7 + [0.0] * 3 + [1.0] * 5 + [0.0] * 5)
    return conf, correct


def answers_as_logits(conf, correct):
    """Turn yes/no answers into 2-option logits for temperature scaling: option 0 is the answer
    given (logit log(c / (1 - c)), so softmax gives back c), option 1 the other (logit 0).
    labels: 0 where the answer was right, 1 where it was wrong. -> (N, 2), (N,) int64."""
    logit = torch.log(conf / (1 - conf))
    logits = torch.stack([logit, torch.zeros(conf.shape[0])]).T
    return logits, (1 - correct).long()


def scale_confidence(conf, T):
    """The confidence after dividing the answer's logit by temperature T (T > 1: humbler)."""
    return torch.sigmoid(torch.log(conf / (1 - conf)) / T)


def overconfident_logits():
    """Held-out answers for temperature scaling: 10 questions with 2 options each; the model
    gives the first option logit 3 and the second 0 every time (P = 0.95), yet the first option
    is right only 7 times in 10. logits: (10, 2), labels: (10,) int64."""
    logits = torch.tensor([[3.0, 0.0]] * 10)
    labels = torch.tensor([0] * 7 + [1] * 3, dtype=torch.long)
    return logits, labels


# =====================================================================================
# Part 2b -- Conformal prediction: answer sets that hold the truth 90% of the time
# =====================================================================================
# Split conformal prediction (Angelopoulos & Bates 2021 give a gentle introduction): score n
# held-out questions by how surprised the model was by the true answer, 1 - P(true answer).
# A new question's score is equally likely to land in any of the n + 1 places among them, so
# the ceil((n + 1) * 0.9)-th smallest held-out score is a threshold a new score stays under at
# least 90% of the time. The answer set keeps every option whose score is under it. Nothing
# about the model is assumed, only that new questions come from the same source.

def conformal_threshold(true_probs, coverage=0.9):
    """true_probs: (n,) the probability the model gave the TRUE answer on n held-out questions.
    Returns the threshold q; with too few questions to promise `coverage`, infinity (keep all)."""
    # <concept:conformal-prediction>
    scores = sorted((1 - true_probs).tolist())         # surprise at the truth, smallest first
    k = math.ceil((len(scores) + 1) * coverage)        # 9 held-out, 90%: k = 9, the largest
    return scores[k - 1] if k <= len(scores) else math.inf
    # </concept:conformal-prediction>


def answer_set(probs, options, q):
    """Every option the model finds no more surprising than the threshold: 1 - p <= q."""
    # <concept:conformal-prediction>
    return [o for o, p in zip(options, probs.tolist()) if 1 - p <= q + 1e-9]
    # </concept:conformal-prediction>


def act_or_abstain(probs, options, q):
    """Act only when the set has exactly one answer; an empty or larger set means "not sure"."""
    kept = answer_set(probs, options, q)
    return kept[0] if len(kept) == 1 else "abstain"


def held_out_probs():
    """9 held-out questions: the probability the model gave the true answer each time."""
    return torch.tensor([0.95, 0.9, 0.9, 0.85, 0.8, 0.7, 0.6, 0.5, 0.4])


def where_questions():
    """Three "where is the cat?" states, options mat, rug, moon: sure, torn between two, and
    a strange input none of the answers fits well."""
    return {
        "the cat sat on the": torch.tensor([0.66, 0.24, 0.10]),
        "the cat slept on the": torch.tensor([0.45, 0.45, 0.10]),
        "the cat ate the": torch.tensor([0.35, 0.35, 0.30]),
    }


def coverage_rate(true_probs, coverage=0.9):
    """Empirical check: for each question in turn, set the threshold from all the OTHERS and
    test whether its own true answer lands in the set. Returns the share that did."""
    hits, n = 0, true_probs.shape[0]
    for i in range(n):
        rest = torch.cat([true_probs[:i], true_probs[i + 1:]])
        q = conformal_threshold(rest, coverage)
        hits += int(1 - true_probs[i].item() <= q + 1e-9)
    return hits / n


# =====================================================================================
# Part 3 -- Parallel decoding: every answer in one pass
# =====================================================================================
# The toy translator: `joint` (V1, V2) holds P(word 1 = i AND word 2 = j). Translating
# "merci" it says "thank you" half the time and "many thanks" the other half.

def translator_joint():
    """Rows: first word (thank, many); columns: second word (you, thanks)."""
    return torch.tensor([[0.5, 0.0], [0.0, 0.5]])


def autoregressive_pair_probs(joint):
    """Word 1 first, then word 2 GIVEN word 1 (a second pass that sees word 1). Every pair
    keeps its real chance, so "thank thanks" never happens."""
    p1 = joint.sum(dim=1)                                   # P(word 1)
    p2_given_1 = joint / p1.view(-1, 1)                     # P(word 2 | word 1): rows sum to 1
    return p1.view(-1, 1) * p2_given_1


def parallel_pair_probs(joint):
    """Both words in the same pass: each position only knows its own chances, so a pair's
    chance is the product, as if the two choices were unrelated."""
    # <concept:parallel-decoding>
    p1 = joint.sum(dim=1)                    # position 1's own chances (thank, many)
    p2 = joint.sum(dim=0)                    # position 2's own chances (you, thanks)
    return p1.view(-1, 1) * p2.view(1, -1)   # every pair = product: no word sees the other
    # </concept:parallel-decoding>


def mixed_chance(joint):
    """How often parallel decoding produces a pair the real translator never says."""
    never = (joint == 0).float()
    return (parallel_pair_probs(joint) * never).sum().item()


def model_runs(n_answers, parallel):
    """Passes through the network: one per token when autoregressive, one in all when parallel."""
    return 1 if parallel else n_answers


# =====================================================================================
# Part 4 -- Decision models: a TOY decision head (not Jev's real design) + a proper reward
# =====================================================================================
# TypeSafe AI's Jev (announced September 2026) takes a state and typed questions and returns
# probabilities for all of them in one pass. Its architecture and weights are unpublished.
# This is only an illustration built from Parts 1 and 3: one state vector, one head per
# question, all read at once, so no answer depends on another and none can be off the menu.

def decide(h, questions):
    """questions: {name: {"type": "yes_no" | "choice" | "score", ...weights}} -> {name: answer}.
    yes_no -> P(yes); choice -> {option: P}; score -> a number in its range."""
    answers = {}
    # <concept:decision-models>
    for name, q in questions.items():        # every head reads the same h, in the same pass
        if q["type"] == "yes_no":   answers[name] = yes_no(h, q["w"]).item()
        elif q["type"] == "choice": answers[name] = dict(zip(q["options"], pick_one(h, q["W"]).tolist()))
        else:                       answers[name] = score(h, q["w"], *q["range"]).item()
    # </concept:decision-models>
    return answers


def example_questions():
    """The Part 1 heads as typed questions."""
    w = example_heads()
    return {
        "animal mentioned?": {"type": "yes_no", "w": w["animal"]},
        "where is the cat?": {"type": "choice", "options": w["where_options"], "W": w["where"]},
        "how calm, 0-10?": {"type": "score", "w": w["calm"], "range": (0.0, 10.0)},
    }


def log_score_reward(p_yes, happened):
    """A proper scoring rule used as the reward: the log of the probability the model gave to
    what really happened. Always <= 0; confident and right is near 0, confident and wrong is
    very negative."""
    # <concept:decision-models>
    return math.log(p_yes if happened else 1.0 - p_yes)
    # </concept:decision-models>


def brier_reward(p_yes, happened):
    """Another proper scoring rule: minus the squared distance from the outcome."""
    return -(p_yes - (1.0 if happened else 0.0)) ** 2


def right_or_wrong_reward(p_yes, happened):
    """NOT proper: 1 if the side you leaned to (above or below 0.5) happened, else 0. Saying
    0.51 or 0.99 earns the same, so it gives no reason to report honest odds."""
    return 1.0 if (p_yes > 0.5) == happened else 0.0


def expected_reward(report, true_p, reward=log_score_reward):
    """The average reward for reporting `report` when "yes" really happens with chance true_p.
    A proper scoring rule is highest exactly at report == true_p (Gneiting & Raftery 2007)."""
    return true_p * reward(report, True) + (1 - true_p) * reward(report, False)


def best_report(true_p, reward=log_score_reward, grid=99):
    """The report in 0.01 ... 0.99 with the highest expected reward (ties: the first)."""
    reports = [(i + 1) / (grid + 1) for i in range(grid)]
    values = [expected_reward(r, true_p, reward) for r in reports]
    return reports[values.index(max(values))]


# =====================================================================================

def _demo():
    h, w = example_state(), example_heads()
    print("yes/no  P(animal):", round(yes_no(h, w["animal"]).item(), 2))
    print("choice  where:", [round(p, 2) for p in pick_one(h, w["where"]).tolist()])
    print("score   calm 0-10:", round(score(h, w["calm"], 0.0, 10.0).item(), 2))
    conf, correct = overconfident_answers()
    print("reliability:", reliability(conf, correct))
    print("ECE:", round(expected_calibration_error(conf, correct), 3))
    logits, labels = overconfident_logits()
    print("fitted temperature:", round(fit_temperature(logits, labels), 2))
    T = fit_temperature(*answers_as_logits(conf, correct))
    print("the 20 answers, T =", round(T, 2), "->", [round(c, 2) for c in scale_confidence(torch.tensor([0.9, 0.6]), T).tolist()])
    q = conformal_threshold(held_out_probs())
    print("conformal threshold:", round(q, 2), {k: answer_set(p, ["mat", "rug", "moon"], q) for k, p in where_questions().items()})
    print("parallel pairs:", parallel_pair_probs(translator_joint()).tolist())
    print("decide:", decide(h, example_questions()))
    print("best report when truth is 0.7 (log, brier):", best_report(0.7), best_report(0.7, brier_reward))


if __name__ == "__main__":
    _demo()
