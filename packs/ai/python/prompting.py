"""
prompting.py -- Phase 8, "Prompting well" (step 44): in-context learning, chain-of-thought
prompting and tree of thoughts, each shown on a small, deterministic stand-in for a model.

NOTHING HERE IS A REAL LANGUAGE MODEL, AND NOTHING CALLS THE NETWORK. The app has neither, so
each idea runs on a scripted toy that behaves the way the papers report real models behaving:

  Part 1  In-context learning   a toy "model" whose only weights are how often it saw four word
                                tasks (copy, plural, upper, reverse) in pretraining. The prompt's
                                examples pick the task; the weights never change. A toy stand-in
                                for fine-tuning, by contrast, writes the change into the weights.
                                (Brown et al. 2020, GPT-3.)
  Part 2  Chain of thought      a toy solver for one-line word problems. Asked for the answer at
                                once it takes a one-pass shortcut (left to right, 3 + 2 × 4 = 20);
                                shown or asked for steps, it writes one operation per step (= 11).
                                Self-consistency: sample several chains that sometimes slip, and
                                majority-vote the final answers. (Wei et al. 2022; Kojima et al.
                                2022; Wang et al. 2022.)
  Part 3  Tree of thoughts      the Game of 24 (reach 24 from four numbers with + - × ÷). A thought
                                is one equation; a toy judge scores states sure / maybe /
                                impossible; breadth-first search keeps the best b states per step
                                (a beam), depth-first search backtracks. (Yao et al. 2023.)

    python packs/ai/python/prompting.py               # real torch (not used: plain Python)
    python packs/ai/python/prompting.py --minitorch   # the numpy torch used in the app

Plain Python throughout, so it behaves the same under both. Randomness uses `random.Random(seed)`,
which gives the same numbers on every platform. Regions fenced `# <concept:ID>` ... `# </concept:ID>`
are the slices a concept page shows.
"""

import os
import random
import sys
from fractions import Fraction

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()


# =====================================================================================
# Part 1 -- In-context learning: the prompt's examples pick the task, the weights stay put
# =====================================================================================

TASKS = ("copy", "plural", "upper", "reverse")

# The stand-in's weights: how often it saw each task in pretraining (they add up to 1).
PRIORS = {"copy": 0.4, "plural": 0.3, "upper": 0.2, "reverse": 0.1}

# Each example a task gets wrong multiplies that task's score by MISS.
MISS = 0.1

# Words in an instruction that point at a task (a zero-shot prompt has only these), and how much
# such a word multiplies that task's score.
INSTRUCTION_WORDS = {"copy": "copy", "repeat": "copy", "plural": "plural", "uppercase": "upper",
                     "capitals": "upper", "reverse": "reverse", "backwards": "reverse"}
INSTRUCTION_BOOST = 10.0


def apply_task(task, word):
    """What each task does to a word."""
    if task == "copy":
        return word
    if task == "plural":
        return word + "s"
    if task == "upper":
        return word.upper()
    if task == "reverse":
        return word[::-1]
    raise ValueError(f"unknown task {task!r}")


def few_shot_prompt(examples, query, instruction=""):
    """A prompt: an optional instruction line, one `x -> y` line per example, then `query ->`.
    No examples is zero-shot, one is one-shot, several is few-shot."""
    lines = [instruction] if instruction else []
    lines += [f"{x} -> {y}" for x, y in examples]
    lines.append(f"{query} ->")
    return "\n".join(lines)


def read_prompt(prompt):
    """(instruction, examples, query) back out of a `few_shot_prompt` string."""
    instruction, examples, query = [], [], None
    for line in prompt.splitlines():
        if "->" not in line:
            instruction.append(line)
            continue
        x, y = (part.strip() for part in line.split("->", 1))
        if y:
            examples.append((x, y))
        else:
            query = x
    return " ".join(instruction), examples, query


def task_scores(prompt, priors=PRIORS, recency=1):
    """How well each task fits the prompt, as shares that add up to 1. Start from the weights
    (priors); an instruction word multiplies its task by INSTRUCTION_BOOST; each example a task
    gets wrong multiplies it by MISS. `recency` > 1 makes the last example count that many
    times, a stand-in for the recency bias real models show (so example order matters)."""
    instruction, examples, _ = read_prompt(prompt)
    # <concept:in-context-learning>
    scores = dict(priors)                                    # a copy: the weights are only read
    # </concept:in-context-learning>
    for word in instruction.lower().replace(".", " ").replace(":", " ").split():
        if word in INSTRUCTION_WORDS:
            scores[INSTRUCTION_WORDS[word]] *= INSTRUCTION_BOOST
    # <concept:in-context-learning>
    for i, (x, y) in enumerate(examples):
        times = recency if i == len(examples) - 1 else 1
        for task in scores:
            if apply_task(task, x) != y:
                scores[task] *= MISS ** times
    # </concept:in-context-learning>
    total = sum(scores.values())
    return {task: s / total for task, s in scores.items()}


def complete(prompt, priors=PRIORS, recency=1):
    """The stand-in's reply: the best-fitting task applied to the query word."""
    scores = task_scores(prompt, priors, recency)
    best = max(scores, key=scores.get)                       # ties: the first task listed
    return apply_task(best, read_prompt(prompt)[2])


def fine_tune_toy(priors, examples):
    """A stand-in for fine-tuning, for contrast: the same fit to the examples, but written into
    new weights, so every later prompt (even one with no examples) uses it. Not gradient descent;
    just the scores of an examples-only prompt kept as the new weights."""
    return task_scores(few_shot_prompt(examples, "x"), priors)


# =====================================================================================
# Part 2 -- Chain of thought: write the steps, then the answer; self-consistency votes
# =====================================================================================

SYMBOL = {"+": "+", "-": "−", "*": "×", "/": "÷"}

# The stand-in reads a problem through this table: problem text -> its expression, as tokens.
PROBLEMS = {
    "The cat has 3 toys. It gets 2 boxes of 4 toys each. How many toys does it have now?": [3, "+", 2, "*", 4],
    "A mat has 2 rows of 5 cats, and 3 more cats sit on the rug. How many cats are there?": [2, "*", 5, "+", 3],
    "The cat eats 12 treats from 3 bags of 5. How many treats are left?": [3, "*", 5, "-", 12],
}
QUESTION = "The cat has 3 toys. It gets 2 boxes of 4 toys each. How many toys does it have now?"
EXEMPLAR = "A mat has 2 rows of 5 cats, and 3 more cats sit on the rug. How many cats are there?"
STEP_BY_STEP = "Let's think step by step."


def _op(a, op, b):
    if op == "+":
        return a + b
    if op == "-":
        return a - b
    if op == "*":
        return a * b
    q = Fraction(a, b)
    return q.numerator if q.denominator == 1 else q


def left_to_right(tokens):
    """The one-pass shortcut: every operation in the order written, ignoring × before +."""
    value = tokens[0]
    for op, b in zip(tokens[1::2], tokens[2::2]):
        value = _op(value, op, b)
    return value


def steps(tokens):
    """The working: one operation per step, × and ÷ before + and −, as (text, value) pairs."""
    tokens, out = list(tokens), []
    for ops in (("*", "/"), ("+", "-")):
        i = 1
        while i < len(tokens):
            if tokens[i] in ops:
                a, op, b = tokens[i - 1], tokens[i], tokens[i + 1]
                v = _op(a, op, b)
                out.append((f"{a} {SYMBOL[op]} {b} = {v}", v))
                tokens[i - 1:i + 2] = [v]
            else:
                i += 2
    return out


def worked_answer(question):
    """An exemplar's answer with its working shown, as in a few-shot chain-of-thought prompt."""
    return " ".join(text + "." for text, _ in steps(PROBLEMS[question])) + \
        f" The answer is {steps(PROBLEMS[question])[-1][1]}."


def cot_prompt(question, exemplars=(), shown_steps=True, step_by_step=False):
    """Q:/A: prompt. Exemplars are solved questions: with `shown_steps` their answers show the
    working (few-shot chain of thought), else just the answer (plain few-shot). `step_by_step`
    ends the prompt with "Let's think step by step." (zero-shot chain of thought)."""
    parts = []
    for q in exemplars:
        a = worked_answer(q) if shown_steps else f"The answer is {steps(PROBLEMS[q])[-1][1]}."
        parts.append(f"Q: {q}\nA: {a}")
    parts.append(f"Q: {question}\nA:" + (" " + STEP_BY_STEP if step_by_step else ""))
    return "\n\n".join(parts)


def toy_solve(prompt):
    """The stand-in's reply to a Q:/A: prompt (scripted, like the models in the papers): it writes
    the working only if the prompt shows some (an exemplar answer with "=") or asks for it
    ("Let's think step by step."); otherwise it answers at once, with the one-pass shortcut."""
    question = prompt.rsplit("Q: ", 1)[1].split("\nA:", 1)[0]
    tokens = PROBLEMS[question]
    # <concept:chain-of-thought>
    shows_working = any("=" in block.split("\nA:", 1)[1] for block in prompt.split("Q: ")[1:-1])
    if shows_working or prompt.rstrip().endswith(STEP_BY_STEP):
        chain = steps(tokens)
        return " ".join(t + "." for t, _ in chain) + f" The answer is {chain[-1][1]}.", chain[-1][1]
    answer = left_to_right(tokens)
    return f"The answer is {answer}.", answer
    # </concept:chain-of-thought>


def sample_chain(question, rng, slip=0.2):
    """One sampled chain: each step slips (its result off by one) with chance `slip`, and a slip
    carries into the steps after it. Returns the final answer."""
    tokens, value = list(PROBLEMS[question]), None
    for ops in (("*", "/"), ("+", "-")):
        i = 1
        while i < len(tokens):
            if tokens[i] in ops:
                value = _op(tokens[i - 1], tokens[i], tokens[i + 1])
                if rng.random() < slip:
                    value += rng.choice((-1, 1))
                tokens[i - 1:i + 2] = [value]
            else:
                i += 2
    return value


def vote(answers):
    """Majority vote over final answers; ties go to the answer seen first."""
    counts = {}
    for a in answers:
        counts[a] = counts.get(a, 0) + 1
    return max(counts, key=counts.get)                       # dicts keep first-seen order


def self_consistency(question, n, seed=0, slip=0.2):
    """Sample n chains, vote on their final answers: (answers, winner)."""
    rng = random.Random(seed)
    answers = [sample_chain(question, rng, slip) for _ in range(n)]
    return answers, vote(answers)


def vote_right_rate(question, n, trials=200, slip=0.2, seed=0):
    """Share of `trials` votes of n chains that land on the right answer."""
    right = steps(PROBLEMS[question])[-1][1]
    rng = random.Random(seed)
    return sum(vote([sample_chain(question, rng, slip) for _ in range(n)]) == right
               for _ in range(trials)) / trials


# =====================================================================================
# Part 3 -- Tree of thoughts: propose, judge, keep the best few (or backtrack)
# =====================================================================================

TARGET = 24
PUZZLE = (4, 5, 6, 10)
VALUE = {"sure": 1.0, "maybe": 0.5, "impossible": 0.0}


def _fmt(x):
    return str(x) if not isinstance(x, Fraction) or x.denominator != 1 else str(x.numerator)


def propose(state):
    """Every next thought from a state (numbers left, equations so far): pick two numbers, combine
    them with +, − (larger minus smaller), × or ÷ (only when it divides exactly), and put the
    result after the numbers left. Order: pairs left to right, then + − × ÷."""
    nums, eqs = state
    out = []
    for i in range(len(nums)):
        for j in range(i + 1, len(nums)):
            a, b = max(nums[i], nums[j]), min(nums[i], nums[j])
            rest = [n for k, n in enumerate(nums) if k not in (i, j)]
            for op in ("+", "-", "*", "/"):
                if op == "/" and (b == 0 or a % b):
                    continue
                v = _op(a, op, b)
                out.append((tuple(rest + [v]), eqs + (f"{_fmt(a)} {SYMBOL[op]} {_fmt(b)} = {_fmt(v)}",)))
    return out


def _reachable(nums):
    """Every value the numbers can make (used by the judge on small states only)."""
    if len(nums) == 1:
        return {nums[0]}
    vals = set()
    for child, _ in propose((tuple(nums), ())):
        vals |= _reachable(child)
    return vals


def judge(state):
    """The toy judge, standing in for asking the model "can these numbers still reach 24?". Like
    the model's own guesses, it is quick and sometimes wrong. Two numbers or fewer: it checks
    exactly (sure or impossible). More: a 24 already on the table looks sure (a hasty guess: the
    other numbers still have to go); too small to ever reach 24 is impossible; anything else, maybe."""
    nums = state[0]
    if len(nums) <= 2:
        return "sure" if TARGET in _reachable(nums) else "impossible"
    if TARGET in nums:
        return "sure"
    return "maybe" if max(_reachable(nums)) >= TARGET else "impossible"


def tree_search_bfs(puzzle=PUZZLE, beam=5):
    """Breadth-first tree of thoughts: each step, propose every next thought from every kept state,
    judge them all, keep the `beam` best (ties: first proposed). Returns (equations or None,
    states judged)."""
    frontier, judged = [(tuple(puzzle), ())], 0
    # <concept:tree-of-thought>
    for _ in range(len(puzzle) - 1):
        children = [c for s in frontier for c in propose(s)]
        judged += len(children)
        scored = sorted(children, key=lambda c: -VALUE[judge(c)])   # stable: ties keep order
        frontier = [c for c in scored if VALUE[judge(c)] > 0][:beam]
    wins = [s for s in frontier if s[0] == (TARGET,)]
    # </concept:tree-of-thought>
    return (wins[0][1] if wins else None), judged


def tree_search_dfs(state=None, visited=None):
    """Depth-first tree of thoughts: follow the best-judged thought; if a state is judged
    impossible, back up and try the next. Returns (equations or None, states judged)."""
    state = state if state is not None else (PUZZLE, ())
    visited = visited if visited is not None else [0]
    if len(state[0]) == 1:
        return (state[1] if state[0] == (TARGET,) else None), visited[0]
    children = propose(state)
    visited[0] += len(children)
    for child in sorted(children, key=lambda c: -VALUE[judge(c)]):
        if VALUE[judge(child)] == 0:
            break                                            # the rest are impossible too
        found, _ = tree_search_dfs(child, visited)
        if found:
            return found, visited[0]
    return None, visited[0]


def single_chain(puzzle=PUZZLE):
    """Chain of thought, no search: take the first thought proposed each step, never look back."""
    state = (tuple(puzzle), ())
    while len(state[0]) > 1:
        state = propose(state)[0]
    return state[1], state[0] == (TARGET,)


# =====================================================================================
# Demo
# =====================================================================================

if __name__ == "__main__":
    for ex in ([], [("mom", "mom")], [("mom", "mom"), ("cat", "tac")]):
        p = few_shot_prompt(ex, "mat")
        print(len(ex), "examples:", complete(p), {t: round(s, 3) for t, s in task_scores(p).items()})
    print(toy_solve(cot_prompt(QUESTION)))
    print(toy_solve(cot_prompt(QUESTION, step_by_step=True)))
    print(self_consistency(QUESTION, 5))
    print("one chain:", single_chain())
    print("bfs:", tree_search_bfs(beam=1), tree_search_bfs(beam=5))
    print("dfs:", tree_search_dfs())
