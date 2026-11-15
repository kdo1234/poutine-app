"""
context_tools.py -- Phase 8, "Prompting and context" (step 44): constrained decoding and agent
memory, each shown on a small, deterministic stand-in for a model.

NOTHING HERE IS A REAL LANGUAGE MODEL, AND NOTHING CALLS THE NETWORK. The app has neither, so
each idea runs on a scripted toy:

  Part 1  Constrained decoding  a 7-token vocabulary and a bigram "model" (its logits depend only
                                on the previous token) that likes to chat ("Sure! ") and to
                                capitalise ("Mat"). A grammar -- {"place": "<lowercase word>"} --
                                is a small state machine; before each token, every token whose
                                characters the machine refuses gets logit -inf. The output always
                                fits the grammar, but can still say "moon". (Willard & Louf 2023,
                                Outlines.) Validate-and-retry is the alternative: sample freely,
                                check, try again.
  Part 2  Agent memory          a short chat, a token budget (1 word = 1 token here), and three
                                ways to decide what goes into the window: a sliding window of
                                recent turns, a summary of older turns, and notes in a long-term
                                store retrieved by recency + importance + relevance (Park et al.
                                2023, Generative Agents; Packer et al. 2023, MemGPT). The
                                summaries and notes are written by hand; a real app asks a model.

    python packs/ai/python/context_tools.py               # real torch
    python packs/ai/python/context_tools.py --minitorch   # the numpy torch used in the app

Randomness uses `random.Random(seed)`, which gives the same numbers on every platform and under
both backends. Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a concept page
shows.
"""

import json
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402


# =====================================================================================
# Part 1 -- Constrained decoding: a state machine decides which tokens may come next
# =====================================================================================

LOWER = "abcdefghijklmnopqrstuvwxyz"

# The grammar, as parts in order: a fixed opening, one or more lowercase letters, a fixed close.
# It allows infinitely many outputs ({"place": "mat"}, {"place": "matmoon"}, ...), so it can't be
# a list of valid strings; a state machine handles it with 16 states.
PARTS = [("text", '{"place": "'), ("word", LOWER), ("text", '"}')]
START = (0, 0)          # a state is (part index, characters done in that part)

# The toy vocabulary. Tokens don't line up with the grammar's parts: 'mat"}' ends the word and
# closes the object in one token.
VOCAB = ['{"place": "', "Sure! ", "Mat", "mat", "moon", '"}', 'mat"}']

# The stand-in "model": next-token logits given the previous token (None = the start).
NEXT_LOGITS = {
    None:          [1.0, 3.0, 0.0, 0.0, 0.0, 0.0, 0.0],     # chatty: "Sure! " first
    "Sure! ":      [3.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],     # then the JSON opening
    '{"place": "': [0.0, 0.0, 3.0, 2.0, 0.1, 0.5, 1.0],     # likes "Mat", then "mat"
    "Mat":         [0.0, 0.0, 0.0, 0.0, 0.0, 3.0, 0.0],     # after a word: close it
    "mat":         [0.0, 0.0, 0.0, 0.0, 0.0, 3.0, 0.0],
    "moon":        [0.0, 0.0, 0.0, 0.0, 0.0, 3.0, 0.0],
}


def next_logits(prev):
    """The stand-in's logits over VOCAB, given the previous token."""
    return torch.tensor(NEXT_LOGITS.get(prev, [0.0] * len(VOCAB)))


def step(state, ch):
    """Move the state machine along one character; None if the grammar refuses it."""
    i, k = state
    if i == len(PARTS):
        return None                                   # finished: nothing more is allowed
    kind, arg = PARTS[i]
    if kind == "text":
        if ch != arg[k]:
            return None
        return (i + 1, 0) if k + 1 == len(arg) else (i, k + 1)
    if ch in arg:
        return (i, 1)                                 # one more letter of the word
    return step((i + 1, 0), ch) if k else None        # leave the word, only if it isn't empty


def done(state):
    return state is not None and state[0] == len(PARTS)


def walk(state, token):
    """Run every character of a token through the machine; the new state, or None."""
    for ch in token:
        state = state and step(state, ch)             # None once any character is refused
    return state


def all_states():
    """Every state of the machine: 11 + 2 + 2 characters' worth, plus finished = 16."""
    states = []
    for i, (kind, arg) in enumerate(PARTS):
        states += [(i, k) for k in range(len(arg) if kind == "text" else 2)]
    return states + [(len(PARTS), 0)]


def masked_logits(logits, state, vocab=VOCAB):
    """Constrained decoding, one step: every token the machine refuses gets logit -inf, so
    softmax gives it exactly 0."""
    # <concept:constrained-decoding>
    ok = [walk(state, tok) is not None for tok in vocab]      # every character, not just the first
    mask = torch.tensor([0.0 if a else float("-inf") for a in ok])
    return logits + mask
    # </concept:constrained-decoding>


def allowed(state, vocab=VOCAB):
    """The tokens allowed in this state."""
    return [tok for tok in vocab if walk(state, tok) is not None]


def build_index(vocab=VOCAB):
    """Willard & Louf's idea: work out the allowed tokens for every state once, ahead of time,
    so each generation step is a lookup instead of a walk over the whole vocabulary."""
    return {s: allowed(s, vocab) for s in all_states()}


def _pick(probs, rng):
    """Greedy (rng None) or a sample, in plain Python so both backends agree."""
    p = probs.tolist()
    if rng is None:
        return max(range(len(p)), key=lambda j: p[j])
    r, total = rng.random(), 0.0
    for j, pj in enumerate(p):
        total += pj
        if r < total:
            return j
    return max(j for j, pj in enumerate(p) if pj > 0)


def generate(constrained=True, seed=None, max_steps=8):
    """Generate with the stand-in; greedy unless a seed is given. Constrained: stop once the
    grammar is finished. Unconstrained: stop at the first "}"."""
    rng = random.Random(seed) if seed is not None else None
    text, prev, state = "", None, START
    for _ in range(max_steps):
        logits = next_logits(prev)
        if constrained:
            logits = masked_logits(logits, state)
        tok = VOCAB[_pick(torch.softmax(logits, dim=-1), rng)]
        text, prev, state = text + tok, tok, walk(state, tok)
        if done(state) if constrained else tok.endswith("}"):
            break
    return text


def fits(text):
    """Does the text match the grammar exactly?"""
    return done(walk(START, text))


def parses(text):
    try:
        json.loads(text)
        return True
    except ValueError:
        return False


def valid_share(n=200, seed=0, constrained=True):
    """Sample n outputs: (share that parse as JSON, share whose place is "mat")."""
    outs = [generate(constrained, seed=seed + i) for i in range(n)]
    ok = [o for o in outs if parses(o)]
    return len(ok) / n, sum(json.loads(o).get("place") == "mat" for o in ok) / n


def validate_and_retry(seed=0, tries=50):
    """The alternative: sample with no mask, check the result, try again. (text, attempts), or
    (None, tries) if nothing valid came out."""
    for attempt in range(1, tries + 1):
        text = generate(constrained=False, seed=seed * 1000 + attempt)
        if parses(text) and fits(text):
            return text, attempt
    return None, tries


# =====================================================================================
# Part 2 -- Agent memory: choosing what goes into the window on every call
# =====================================================================================

SYSTEM = "You are a helpful assistant"
QUESTION = "what is my cat called"
TURNS = ["my cat is called Miso", "Miso is a lovely name", "I had toast for breakfast",
         "toast is a fine breakfast", "is it cold out today", "yes it is cold today"]
# Hand-written one-line summaries of each turn ("" = nothing worth keeping); a real app asks
# the model to write them.
GISTS = ["cat: Miso;", "", "breakfast: toast;", "", "asked if cold;", ""]
# Notes in the long-term store: (text, hours ago, importance 1-10). Generative Agents asks the
# model to rate importance; these are rated by hand.
NOTES = [("cat is called Miso", 30, 6), ("had toast for breakfast", 2, 1), ("asked if it was cold", 1, 2)]
STOP_WORDS = {"what", "is", "my", "a", "the", "it", "if", "was", "for", "did", "i", "have"}
DECAY = 0.99            # recency per hour (the paper uses 0.995 per game hour)


def tokens(text):
    """The toy's token count: one word, one token."""
    return len(text.split())


def window(turns, budget):
    """Sliding window: the newest turns that fit in the budget, oldest first."""
    kept, used = [], 0
    for turn in reversed(turns):
        if used + tokens(turn) > budget:
            break
        kept.insert(0, turn)
        used += tokens(turn)
    return kept


def summarize(turns):
    """The stand-in summarizer: the hand-written gists of these turns."""
    return " ".join(GISTS[TURNS.index(t)] for t in turns if GISTS[TURNS.index(t)])


def relevance(note, question=QUESTION):
    """Share of the question's content words found in the note (a stand-in for embedding
    similarity, which the paper uses)."""
    want = set(question.lower().split()) - STOP_WORDS
    return len(want & set(note.lower().split())) / len(want)


def memory_score(note, question=QUESTION, decay=None):
    """Generative Agents' retrieval score: recency + importance + relevance, each 0 to 1."""
    text, hours_ago, importance = note
    decay = DECAY if decay is None else decay
    return decay ** hours_ago + importance / 10 + relevance(text, question)


def with_summary(turns, left):
    """Keep as many recent turns as fit alongside a summary of the older ones."""
    for n in range(len(turns) + 1):                   # n = how many old turns to summarize
        old, recent = turns[:n], turns[n:]
        summary = [summarize(old)] if summarize(old) else []
        if sum(tokens(p) for p in summary + recent) <= left:
            return summary + recent
    return []


def build_context(strategy, budget=20, turns=TURNS, question=QUESTION, notes=NOTES):
    """The pieces sent to the model, in order. The system line and the question always go in;
    the strategy ("window", "summary" or "memory") decides how the rest of the budget is spent."""
    if strategy == "summary":
        return [SYSTEM] + with_summary(turns, budget - tokens(SYSTEM) - tokens(question)) + [question]
    # <concept:agent-memory>
    left = budget - tokens(SYSTEM) - tokens(question)          # always in: the rules, the question
    notes_in = []
    if strategy == "memory":                                   # the best-scoring note from the store
        best = max(notes, key=lambda n: memory_score(n, question))[0]
        notes_in = [best] if tokens(best) <= left else []
    recent = window(turns, left - sum(tokens(n) for n in notes_in))
    # </concept:agent-memory>
    return [SYSTEM] + notes_in + recent + [question]


def toy_answer(context):
    """The stand-in's reply to the cat question: it can only use what is in the window."""
    return "Miso" if "Miso" in " ".join(context) else "I don't know"


def used(context):
    return sum(tokens(p) for p in context)


# =====================================================================================
# Demo
# =====================================================================================

if __name__ == "__main__":
    print("no mask:", generate(constrained=False), "| grammar:", generate())
    s = walk(START, '{"place": "')
    print("allowed after the opening:", allowed(s))
    print("valid share, constrained:", valid_share(), "unconstrained:", valid_share(constrained=False))
    print("validate and retry:", validate_and_retry())
    for strat in ("window", "summary", "memory"):
        ctx = build_context(strat)
        print(strat, used(ctx), toy_answer(ctx), ctx)
    print({n[0]: round(memory_score(n), 2) for n in NOTES})
