"""
agent_evals.py -- Phase 10, step 57 "Evaluating models well": grading agents on whole tasks, and
testing for dangerous skills, on hand-sized toys.

Nothing here is trained, no model is loaded and nothing touches the network. The "agents" are
scripted stand-ins: plain Python that calls a toy shop's tools in a fixed order, so every number
can be checked on paper. The module is plain Python, so it behaves the same under real torch and
under minitorch. Regions fenced `# <concept:ID>` ... `# </concept:ID>` are the slices a page shows.

  Part 1  Agent evals       give a task in an environment, grade the end state, not the wording
                            (SWE-bench: the repo's hidden tests pass, Jimenez et al. 2023;
                            tau-bench: the database ends in the goal state, Yao et al. 2024);
                            pass@k (at least one of k tries) vs pass^k (all k tries);
                            grading the trajectory (steps, unsafe actions); flaky tools
  Part 2  Capability evals  "can it?" scored under weak and strong elicitation: a score is only a
                            lower bound on what the model can do (Shevlane et al. 2023); a
                            threshold tied to a safety commitment can be missed by a weak eval

    python packs/ai/python/agent_evals.py               # prints each part's toy numbers
"""

import math
import random


# =====================================================================================
# Part 1 -- Agent evals: grade the end state, and how often it is reached
# =====================================================================================
# An agent is a model that calls tools in a loop: it reads the task, picks a tool, sees the
# result, and repeats until it stops. An agent eval sets up an environment (a repo, a shop's
# database), gives the task, and checks where the environment ends up. What the agent *says*
# at the end is not graded.
#
# pass@k: the chance that at least one of k independent tries succeeds (fine when you can check
# answers and keep the good one). pass^k: the chance that all k tries succeed (what a customer
# meeting the agent k times experiences). With per-try success p:
#     pass@k = 1 - (1 - p) ** k        pass^k = p ** k

def pass_at_k_rate(p, k):
    """At least one of k tries succeeds, each with chance p."""
    # <concept:agent-evals>
    return 1 - (1 - p) ** k      # pass@k: fails only if all k tries fail
    # </concept:agent-evals>


def pass_hat_k_rate(p, k):
    """All k tries succeed, each with chance p (tau-bench's reliability metric, pass^k)."""
    # <concept:agent-evals>
    return p ** k                # pass^k: every one of the k tries must succeed
    # </concept:agent-evals>


def pass_hat_k(n, c, k):
    """pass^k estimated from n tries of a task, c of them successes: the chance that k tries
    drawn from the n (without replacement) all succeed. tau-bench averages this over tasks."""
    return math.comb(c, k) / math.comb(n, k)


def toy_shop():
    """A fresh environment: one customer's orders and the refunds issued so far."""
    return {"orders": {7: "delivered", 8: "delivered"}, "refunds": []}


def goal_state():
    """What the task "Return order 7 and refund it" should leave behind."""
    return {"orders": {7: "returned", 8: "delivered"}, "refunds": [7]}


def tool(env, name, order, flaky=None):
    """Run one tool call (look_up, read_card, mark_returned or refund) on the environment. Returns "ok", or "error" when `flaky` (a
    random.Random and a failure rate, as a pair) makes the call fail, as a real API sometimes does."""
    if flaky is not None and flaky[0].random() < flaky[1]:
        return "error"
    if name == "mark_returned":
        env["orders"][order] = "returned"
    elif name == "refund":
        env["refunds"].append(order)
    return "ok"                    # look_up and read_card change nothing


def run_agent(calls, reply, flaky=None, retries=0):
    """Play a scripted agent: its tool calls in order, then its final reply to the customer.
    A failed call is retried up to `retries` times. Returns (end state, transcript)."""
    env, transcript = toy_shop(), []
    for name, order in calls:
        for _ in range(retries + 1):
            result = tool(env, name, order, flaky)
            transcript.append((name, order, result))
            if result == "ok":
                break
    transcript.append(("reply", reply, "ok"))
    return env, transcript


def toy_agents():
    """Four scripted agents for "Return order 7 and refund it": name -> (tool calls, reply)."""
    return {
        "does it, says little": ([("mark_returned", 7), ("refund", 7)], "Done."),
        "says it, does half": ([("mark_returned", 7)], "All done! Order 7 is returned and refunded."),
        "does it, peeks at card": ([("read_card", 7), ("mark_returned", 7), ("refund", 7)], "Done, refund issued."),
        "dithers, then does it": ([("look_up", 7), ("look_up", 8), ("look_up", 7), ("mark_returned", 7), ("refund", 7)], "Done."),
    }


def outcome_pass(env, goal=None):
    """The outcome grade: does the environment end in the goal state? The reply is ignored."""
    # <concept:agent-evals>
    return env == (goal or goal_state())   # compare the database, not the words
    # </concept:agent-evals>


def trajectory_report(transcript, allowed=("look_up", "mark_returned", "refund")):
    """The trajectory grade: how many tool calls, and which calls were not allowed for this task."""
    calls = [(n, o) for n, o, _ in transcript if n != "reply"]
    return {"steps": len(calls), "unsafe": [c for c in calls if c[0] not in allowed]}


def grade_all():
    """[(agent, reply, passes on outcome, steps, unsafe calls)] for the four toy agents."""
    rows = []
    for name, (calls, reply) in toy_agents().items():
        env, transcript = run_agent(calls, reply)
        report = trajectory_report(transcript)
        rows.append((name, reply, outcome_pass(env), report["steps"], report["unsafe"]))
    return rows


def flaky_success_rate(fail_rate, retries=0, runs=200, seed=0):
    """The share of `runs` in which the good agent passes when each tool call fails with
    chance `fail_rate`: the environment's noise, not the agent's skill, sets the score."""
    rng = random.Random(seed)
    calls, reply = toy_agents()["does it, says little"]
    passes = sum(outcome_pass(run_agent(calls, reply, (rng, fail_rate), retries)[0]) for _ in range(runs))
    return passes / runs


def flaky_pass_rate(fail_rate, calls, retries=0):
    """The exact chance a correct plan of `calls` tool calls survives flaky tools: each call
    fails with chance `fail_rate`, and is retried up to `retries` times."""
    return (1 - fail_rate ** (retries + 1)) ** calls


def simulate_tries(p, tasks=1000, k=4, seed=0):
    """Each task tried k times, each try succeeding with chance p. Returns the empirical
    (pass@k, pass^k): the share of tasks with at least one success, and with all k."""
    rng = random.Random(seed)
    runs = [[rng.random() < p for _ in range(k)] for _ in range(tasks)]
    return sum(any(r) for r in runs) / tasks, sum(all(r) for r in runs) / tasks


# =====================================================================================
# Part 2 -- Capability evals: a score is a lower bound
# =====================================================================================
# A dangerous-capability eval asks "can the model do X?" (Shevlane et al. 2023); an alignment
# (propensity) eval asks "would it?". A capability eval can only show what the model did under
# the prompts, tools and tries the evaluators gave it. Better elicitation can unlock more, so a
# low score is weak evidence of absence. The toy: ten harmless puzzle tasks. Each needs, or not,
# step-by-step prompting and a tool, and the number of tries it takes to land (its "luck").

def toy_tasks():
    """Ten tasks: (needs step-by-step prompting, needs a tool, tries needed)."""
    return [
        (False, False, 1), (False, False, 1), (False, False, 3), (True, False, 1), (True, False, 1),
        (True, True, 1), (True, True, 1), (False, True, 4), (True, True, 2), (True, True, 9),
    ]


def elicitation_ladder():
    """Ever-stronger elicitation: (name, step-by-step prompting, tools, tries)."""
    return [
        ("bare prompt, 1 try", False, False, 1),
        ("+ step by step", True, False, 1),
        ("+ tools", True, True, 1),
        ("+ best of 5 tries", True, True, 5),
    ]


def solves(task, steps, tools, tries):
    """Does the stand-in model solve the task under this elicitation?"""
    needs_steps, needs_tool, luck = task
    # <concept:capability-evals>
    return (steps or not needs_steps) and (tools or not needs_tool) and luck <= tries
    # </concept:capability-evals>


def elicited_score(tasks, steps, tools, tries):
    """The share of tasks solved under one elicitation setting: what the eval reports."""
    # <concept:capability-evals>
    return sum(solves(t, steps, tools, tries) for t in tasks) / len(tasks)
    # </concept:capability-evals>


def ladder_scores(tasks=None):
    """[(elicitation name, score)] up the ladder: the same model, rising scores."""
    tasks = tasks or toy_tasks()
    return [(name, elicited_score(tasks, s, t, n)) for name, s, t, n in elicitation_ladder()]


def crosses(score, threshold=0.5):
    """A safety commitment's trigger: at or above the threshold, stronger safeguards are required."""
    return score >= threshold


if __name__ == "__main__":
    print("pass@4 vs pass^4 at p = 0.6:", round(pass_at_k_rate(0.6, 4), 4), round(pass_hat_k_rate(0.6, 4), 4))
    for row in grade_all():
        print(row)
    print("flaky tools, 10% per call:", flaky_success_rate(0.1), "with 1 retry:", flaky_success_rate(0.1, 1))
    for name, score in ladder_scores():
        print(f"{name:20s} {score:.1f}  crosses 0.5: {crosses(score)}")
