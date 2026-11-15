+++
slug = "agent-evals"
tier = "core"
review = "draft"
code = ["agent-evals"]

why = "A 60% agent looks great counting any success in 4 tries, and terrible needing all 4."
key_points = ["Grade the end state of the environment, not the agent's reply", "pass@k: any of k tries succeeds; pass^k: all k do", "Also read the trajectory: steps, cost, unsafe calls, flaky tools"]

[pretest]
question = "An agent succeeds 60% of the time. Run on one task 4 times, how often does it succeed all 4 times?"
answer = "About 13%: 0.6 × 0.6 × 0.6 × 0.6."

[mistake]
wrong = "If the agent says it finished the task, it finished the task."
right = "An agent can announce a refund it never issued. Check the environment's end state, not the reply."

[paper]
title = "SWE-bench: Can Language Models Resolve Real-World GitHub Issues?"
authors = ["Carlos E. Jimenez", "John Yang", "Alexander Wettig", "Shunyu Yao", "Kexin Pei", "Ofir Press", "Karthik Narasimhan"]
venue = "ICLR 2024"
year = 2023
arxiv = "2310.06770"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [1, 8]
[[viz.params.series]]
label = "pass@k, a 60% agent: at least one of k tries succeeds"
x = [1, 2, 3, 4, 5, 6, 7, 8]
y = [0.6, 0.84, 0.936, 0.974, 0.99, 0.996, 0.998, 0.999]
[[viz.params.series]]
label = "pass^k, the same agent: all k tries succeed"
x = [1, 2, 3, 4, 5, 6, 7, 8]
y = [0.6, 0.36, 0.216, 0.13, 0.078, 0.047, 0.028, 0.017]

[[cards]]
id = "predict-agent-succeeds-60-time"
type = "predict"
front = "An agent succeeds 60% of the time per try. Roughly what are its pass@4 and pass^4?"
back = "About 97% and 13%."

[[cards]]
id = "fact-bench-decide-agent-finished"
type = "fact"
front = "How does τ-bench decide that an agent finished a task?"
back = "The database ends in the annotated goal state; the agent's words aren't graded."

[[cards]]
id = "code-write-pass-hat-k"
type = "code"
front = "Write `pass_hat_k(n, c, k)`: from n tries with c successes, the chance k drawn tries all succeed."
exercise = "pass-hat-k"
back = "`math.comb(c, k) / math.comb(n, k)`."

[[explainers]]
title = "Demystifying evals for AI agents"
by = "Anthropic"
url = "https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents"
kind = "article"
note = "Tasks, graders, transcripts vs outcomes, pass@k vs pass^k, and isolating flaky environments."

[[explainers]]
title = "τ-Bench: Benchmarking AI agents for the real-world"
by = "Sierra"
url = "https://sierra.ai/blog/benchmarking-ai-agents"
kind = "article"
note = "The benchmark's authors on simulated customers, database end states, and why pass^k matters."

[[explainers]]
title = "Introducing SWE-bench Verified"
by = "OpenAI"
url = "https://openai.com/index/introducing-swe-bench-verified/"
kind = "article"
note = "Why some SWE-bench tasks were unfair, and how 500 were checked by hand."
+++

## In one sentence
An agent eval gives a model a whole task in a working environment, then grades where the environment ends up, not the reply.

## Picture it
A driving test: the examiner checks the car ended up in the bay, not your story. Breaks down where: one good drive earns a licence; an agent must succeed every time.

## How it works
An agent: a model calling tools in a loop until it stops.

SWE-bench (software engineering; Jimenez et al. 2023): fix a real GitHub issue; the repository's hidden tests must pass. Its Verified subset (2024): 500 hand-checked tasks. τ-bench (Yao et al. 2024): serve a simulated customer through tools; the database must end in the goal state.

One try per task hides reliability:

$$\text{pass@}k = 1-(1-p)^k \qquad \text{pass}^k = p^k$$

In words: with success chance p per try, pass@k: any of k tries succeeds; pass^k (τ-bench's metric): all k do.

Also grade the trajectory: steps, cost, unsafe calls. Flaky tools fail good runs.

## Worked example
p = 0.6: pass@4 = 1 − 0.4⁴ = 1 − 0.0256 ≈ 0.97, but pass^4 = 0.6⁴ = 0.1296 ≈ 0.13.
Measured: 8 tries of one task, 6 succeed. pass^2 = (pairs both succeeding) / (all pairs) = 15/28 ≈ 0.54.
"Return order 7 and refund it": one agent marks it returned, then says "returned and refunded". Refunds stay empty: fail. Another does both and says "Done.": pass.
Two more pass with 3 and 5 tool calls; the 3-call run also read the customer's card: flagged.
Tools failing 10% of calls: the 2-call plan succeeds 0.9 × 0.9 = 0.81; one retry each, 0.99 × 0.99 ≈ 0.98.

```python check
import math
import agent_evals as ae
assert abs(ae.pass_at_k_rate(0.6, 4) - (1 - 0.0256)) < 1e-12 and round(ae.pass_at_k_rate(0.6, 4), 2) == 0.97
assert abs(ae.pass_hat_k_rate(0.6, 4) - 0.1296) < 1e-12 and round(0.1296, 2) == 0.13 and abs(0.4 ** 4 - 0.0256) < 1e-12
assert math.comb(6, 2) == 15 and math.comb(8, 2) == 28 and ae.pass_hat_k(8, 6, 2) == 15 / 28 and round(15 / 28, 2) == 0.54
rows = {name: (passed, steps, unsafe) for name, _, passed, steps, unsafe in ae.grade_all()}
assert rows["says it, does half"] == (False, 1, []) and rows["does it, says little"] == (True, 2, [])
assert rows["does it, peeks at card"] == (True, 3, [("read_card", 7)]) and rows["dithers, then does it"] == (True, 5, [])
assert abs(ae.flaky_pass_rate(0.1, 2) - 0.81) < 1e-12 and round(ae.flaky_pass_rate(0.1, 2, 1), 2) == 0.98 and abs(0.99 * 0.99 - ae.flaky_pass_rate(0.1, 2, 1)) < 1e-12
assert [round(ae.pass_at_k_rate(0.6, k), 3) for k in range(1, 9)] == [0.6, 0.84, 0.936, 0.974, 0.99, 0.996, 0.998, 0.999]
assert [round(ae.pass_hat_k_rate(0.6, k), 3) for k in range(1, 9)] == [0.6, 0.36, 0.216, 0.13, 0.078, 0.047, 0.028, 0.017]
```

## The name
- **agent**: from Latin *agere*, to act: it changes the world, not just text.
- **pass^k**: written as a power because, at a steady p, it is p to the power k.

## Try it
```python
import agent_evals as ae
for k in (1, 2, 4, 8):
    print("k =", k, " pass@k", round(ae.pass_at_k_rate(0.6, k), 3), " pass^k", round(ae.pass_hat_k_rate(0.6, k), 3))
print("simulated (pass@4, pass^4), 1000 tasks:", ae.simulate_tries(0.6))
for name, reply, passed, steps, unsafe in ae.grade_all():
    print(f"{name:24s} pass={passed} steps={steps} unsafe={unsafe} | {reply}")
print("flaky 10%:", ae.flaky_pass_rate(0.1, 2), " one retry:", ae.flaky_pass_rate(0.1, 2, retries=1))
# Change: p to 0.9. Predict pass^8: is a 90% agent reliable?
```

## Break it
- Grade by the reply instead: pass when it contains "refund". Predict which of the four toy agents pass, and which one shouldn't.

## Exercises

### pass-hat-k
τ-bench estimates pass^k from `n` tries of one task, `c` of them successes: the chance that `k` tries picked at random from the `n` all succeeded. `math.comb(n, k)` counts the ways to pick `k` of `n`.

```python
import math

def pass_hat_k(n, c, k):
    ...
```
```python solution
import math

def pass_hat_k(n, c, k):
    return math.comb(c, k) / math.comb(n, k)   # all-success picks / all picks
```
```python test
assert abs(pass_hat_k(8, 6, 2) - 15 / 28) < 1e-12, "15 successful pairs out of 28"
assert abs(pass_hat_k(10, 6, 1) - 0.6) < 1e-12, "pass^1 is just the success rate"
assert pass_hat_k(4, 4, 4) == 1.0, "succeeded every time"
assert pass_hat_k(5, 2, 3) == 0.0, "only 2 successes: no 3 picks can all succeed"
assert pass_hat_k(10, 9, 1) > pass_hat_k(10, 9, 5) > pass_hat_k(10, 9, 9), "more tries required, lower pass^k"
```
