"""
preference.py -- Phase 3: learning from preferences and rewards, on a hand-sized toy.

After SFT a model follows the format; now we want it to prefer GOOD outputs. Everything
here uses one checkable notion of "good" so you can see each algorithm push the right way:

    the completion (2 tokens after the prompt "the") contains the word "my"

The toy "language" has 6 words and the policy is a randomly initialised 1-layer GPT
(sft.tiny_gpt), so it starts out nearly uniform: P(completion contains "my") is about
1 - (5/6)^2 = 0.31. With only 6^2 = 36 possible completions we can compute that expected
reward EXACTLY, and watch a single update of each method raise it.

  Part 1  Maths: sigmoid, Bradley-Terry, expected value, KL divergence
  Part 2  The toy: sampling completions, scoring their log-probabilities, exact reward
  Part 3  Reward model: a GPT trunk + a score head, one Bradley-Terry step
  Part 4  REINFORCE (policy gradient with a baseline): one step
  Part 5  PPO: clipped objective + KL penalty to a frozen reference = one RLHF step
  Part 6  DPO: preference pairs straight into the policy, no reward model, no sampling
  Part 7  GRPO: group-relative advantages with a verifiable reward

Each "step" function is ONE update. Real post-training repeats them thousands of times on a
real pretrained model; nothing here runs more than a handful of steps.

    python packs/ai/python/preference.py               # real torch
    python packs/ai/python/preference.py --minitorch   # the numpy torch used in the app
"""

import itertools
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()

import torch  # noqa: E402
import torch.nn as nn  # noqa: E402
from torch.nn import functional as F  # noqa: E402

import gpt2_reference as ref  # noqa: E402
from sft import tiny_gpt  # noqa: E402

VOCAB = ["the", "my", "sword", "love", "night", "."]   # 6 token ids: 0..5
PROMPT = [0]              # "the"
TARGET = 1                # "my"
COMPLETION_LEN = 2        # every completion has exactly 2 tokens: no padding needed


# =====================================================================================
# Part 1 -- The maths
# =====================================================================================

# <concept:sigmoid>
def sigmoid(x):
    """1 / (1 + e^-x): squashes any real number into (0, 1). sigmoid(0) = 0.5,
    sigmoid(-x) = 1 - sigmoid(x). torch.sigmoid(x) is the same function."""
    return 1.0 / (1.0 + torch.exp(-x))
# </concept:sigmoid>


# <concept:bradley-terry>
def bradley_terry_prob(reward_a, reward_b):
    """P(a is preferred over b) = sigmoid(r_a - r_b)   (Bradley & Terry, 1952).
    Only the DIFFERENCE of rewards matters: adding 100 to every reward changes nothing."""
    return sigmoid(reward_a - reward_b)


def bradley_terry_loss(reward_chosen, reward_rejected):
    """Negative log-likelihood of the human choices: -log sigmoid(r_chosen - r_rejected),
    averaged over pairs. Minimizing it pushes chosen rewards above rejected ones."""
    return -torch.log(sigmoid(reward_chosen - reward_rejected)).mean()
# </concept:bradley-terry>


# <concept:expectation>
def expected_value(probs, values):
    """E[f(X)] = sum_x p(x) f(x): the probability-weighted average."""
    return (probs * values).sum()


def monte_carlo_estimate(probs, values, n):
    """Estimate the same number by SAMPLING n outcomes and averaging f over them. RL uses
    this: we cannot sum over every possible completion, but we can sample some."""
    draws = torch.multinomial(torch.stack([probs] * n), num_samples=1)   # (n, 1) outcome ids
    vals = values.tolist()
    return sum(vals[i] for i in draws.view(n).tolist()) / n
# </concept:expectation>


# <concept:kl-divergence>
def kl_divergence(logp, logq):
    """KL(p || q) = sum_x p(x) (log p(x) - log q(x)) between next-token distributions given
    as LOG-probabilities over the last dim, e.g. (B, L, V) -> (B, L).
    >= 0, and 0 only when p == q. Not symmetric: KL(p||q) != KL(q||p)."""
    return (logp.exp() * (logp - logq)).sum(dim=-1)
# </concept:kl-divergence>


# =====================================================================================
# Part 2 -- The toy: sampling completions and scoring them
# =====================================================================================

def toy_policy(seed=0):
    """A fresh random 1-layer GPT over the 6-word vocabulary (untrained, near-uniform)."""
    return tiny_gpt(len(VOCAB), seed=seed)


def sample_completions(model, n, prompt=PROMPT, length=COMPLETION_LEN):
    """n completions of one prompt, sampled at temperature 1: (n, P + length) token ids."""
    idx = torch.tensor([list(prompt)] * n, dtype=torch.long)
    return ref.generate(model, idx, length)


def verifiable_reward(seqs, P, tid=TARGET):
    """1.0 if the completion (tokens after the P prompt tokens) contains token tid, else 0.0.
    A program checks it -- no human, no learned model. Returns (B,) float."""
    return torch.tensor([1.0 if tid in row[P:] else 0.0 for row in seqs.tolist()])


def completion_logprobs(model, seqs, P):
    """Log-probability the model assigns to each COMPLETION token, plus the full next-token
    log-distributions at those positions (needed for KL).

    seqs: (B, T) with the prompt in the first P columns.
    Returns lp: (B, L) with L = T - P, and logp_all: (B, L, V)."""
    logits, _ = model(seqs[:, :-1])                       # (B, T-1, V); position t predicts t+1
    B, Tm1, V = logits.size()
    targets = seqs[:, 1:].contiguous()                    # (B, T-1)
    # log p(target) = -cross_entropy(logits, target), one number per position
    lp = -F.cross_entropy(logits.view(B * Tm1, V), targets.view(B * Tm1),
                          reduction="none").view(B, Tm1)
    # Position P-1 predicts the first completion token, so keep columns P-1 onward.
    return lp[:, P - 1:], F.log_softmax(logits[:, P - 1:, :], dim=-1)


def exact_expected_reward(model, prompt=PROMPT, length=COMPLETION_LEN, tid=TARGET):
    """E[reward] computed EXACTLY by enumerating all 6^length completions:
    sum over y of pi(y) * R(y). Only possible because the toy is tiny."""
    rows = [list(prompt) + list(c) for c in itertools.product(range(len(VOCAB)), repeat=length)]
    seqs = torch.tensor(rows, dtype=torch.long)                    # (36, P + L)
    with torch.no_grad():
        lp, _ = completion_logprobs(model, seqs, len(prompt))
    probs = lp.sum(dim=-1).exp()                                   # (36,) pi(y), sums to 1
    return (probs * verifiable_reward(seqs, len(prompt), tid)).sum().item()


def make_optimizer(model, lr):
    return torch.optim.AdamW([{"params": list(model.parameters()), "weight_decay": 0.0}],
                             lr=lr, betas=(0.9, 0.95), eps=1e-8)


def toy_preference_pairs():
    """Hand-written "human" labels: each chosen completion contains "my", its rejected
    partner does not. (N, 3) token ids each: the prompt "the" + 2 completion tokens."""
    chosen = [[0, 1, 3], [0, 2, 1], [0, 1, 4], [0, 5, 1]]      # the my love / the sword my ...
    rejected = [[0, 3, 5], [0, 2, 4], [0, 4, 5], [0, 5, 3]]    # the love . / the sword night ...
    return torch.tensor(chosen, dtype=torch.long), torch.tensor(rejected, dtype=torch.long)


# =====================================================================================
# Part 3 -- A reward model from preference pairs
# =====================================================================================

def gpt_hidden_states(gpt, idx):
    """GPT.forward from gpt2_reference WITHOUT the lm_head: (B, T) ids -> (B, T, C)."""
    B, T = idx.size()
    x = gpt.wte(idx) + gpt.wpe(torch.arange(0, T))
    for block in gpt.h:
        x = block(x)
    return gpt.ln_f(x)


class RewardModel(nn.Module):
    """A GPT trunk + a scalar head: text in, one number ("how good") out.
    The score is read from the LAST token, the only position that has seen everything.
    (InstructGPT starts the trunk from the SFT model; here it is the random toy GPT.)"""

    def __init__(self, gpt):
        super().__init__()
        self.trunk = gpt
        # <concept:reward-model>
        self.score_head = nn.Linear(gpt.config.n_embd, 1)       # C -> 1
        # </concept:reward-model>
        torch.nn.init.normal_(self.score_head.weight, mean=0.0, std=0.02)  # small random start
        torch.nn.init.zeros_(self.score_head.bias)

    def forward(self, idx):                                     # idx: (B, T)
        # <concept:reward-model>
        h = gpt_hidden_states(self.trunk, idx)                  # (B, T, C)
        return self.score_head(h[:, -1, :]).view(-1)            # (B,) one reward per text
        # </concept:reward-model>


def preference_accuracy(rm, chosen, rejected):
    """How often the RM ranks the chosen text above the rejected one."""
    with torch.no_grad():
        return (rm(chosen) > rm(rejected)).float().mean().item()


def reward_model_step(rm, optimizer, chosen, rejected):
    """ONE Bradley-Terry update: push r(chosen) above r(rejected). Returns the loss."""
    # <concept:reward-model>
    loss = bradley_terry_loss(rm(chosen), rm(rejected))
    # </concept:reward-model>
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    optimizer.step()
    return loss.item()


# =====================================================================================
# Part 4 -- REINFORCE: the policy-gradient theorem in five lines
# =====================================================================================

# Goal: maximize J = E_{y ~ pi}[ R(y) ], the EXPECTED reward of the model's own samples.
# We cannot differentiate through sampling, but the log-derivative trick gives
#       grad J = E[ R(y) * grad log pi(y) ]
# so "raise the log-probability of each sample in proportion to its reward".
# Subtracting a baseline b (a running average of R) keeps the SAME expected gradient
# but far less noise: better-than-usual samples go up, worse-than-usual go down.
def reinforce_step(policy, optimizer, baseline, batch_size=32):
    """ONE REINFORCE update. Returns (mean reward of the batch, updated baseline)."""
    P = len(PROMPT)
    # <concept:policy-gradient>
    seqs = sample_completions(policy, batch_size)                   # y ~ pi   (no grad)
    reward = verifiable_reward(seqs, P)                             # (B,)
    lp, _ = completion_logprobs(policy, seqs, P)                    # (B, L)
    seq_logprob = lp.sum(dim=-1)                                    # (B,) log pi(y) = sum over tokens
    advantage = reward - baseline                                   # (B,)
    loss = -(advantage * seq_logprob).mean()                        # minus: optimizers MINIMIZE
    # </concept:policy-gradient>
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    optimizer.step()
    return reward.mean().item(), 0.9 * baseline + 0.1 * reward.mean().item()


# =====================================================================================
# Part 5 -- PPO with a KL penalty = the RLHF loop
# =====================================================================================

# <concept:ppo>
def ppo_loss(lp, old_lp, advantage, clip_eps=0.2):
    """PPO's clipped surrogate, per token.

    ratio = pi_new(token) / pi_old(token) = exp(lp - old_lp). Plain policy gradient would
    maximize ratio * A. PPO clips the ratio to [1 - eps, 1 + eps] and takes the MIN of the
    clipped and unclipped terms: once a token's probability has moved far enough in the
    helpful direction, the gradient switches off. That lets us reuse one batch of samples
    for several update steps without the policy running away.
    lp, old_lp: (B, L); advantage: (B,) one value per completion, shared by its tokens."""
    ratio = (lp - old_lp).exp()                                     # (B, L)
    A = advantage.view(-1, 1)                                       # (B, 1) broadcast over L
    unclipped = ratio * A
    clipped = ratio.clamp(min=1.0 - clip_eps, max=1.0 + clip_eps) * A
    return -torch.minimum(unclipped, clipped).mean()
# </concept:ppo>


# <concept:rlhf>
def rlhf_step(policy, reference, reward_fn, optimizer, batch_size=32, ppo_epochs=2,
              kl_coef=0.1):
    """ONE RLHF iteration (InstructGPT recipe, simplified): sample -> score with the
    reward model (reward_fn: (B, T) ids -> (B,) scores) -> a few PPO updates on that same
    batch, with a KL penalty that keeps the policy close to the frozen reference model
    (so it cannot drift into gibberish that fools the reward model).

    Simplification: real PPO learns a value network ("critic") to estimate each token's
    advantage; we use the batch-mean score as the baseline instead.
    Returns (mean score, KL to the reference)."""
    P = len(PROMPT)
    seqs = sample_completions(policy, batch_size)
    with torch.no_grad():
        old_lp, _ = completion_logprobs(policy, seqs, P)            # pi_old: the sampling policy
        _, ref_logp = completion_logprobs(reference, seqs, P)       # (B, L, V) frozen reference
        score = reward_fn(seqs)                                     # (B,) learned reward
    advantage = (score - score.mean()) / (score.std() + 1e-6)       # normalized, mean 0
    for _ in range(ppo_epochs):                                      # reuse the same samples
        lp, logp = completion_logprobs(policy, seqs, P)
        kl = kl_divergence(logp, ref_logp).mean()                   # avg over tokens and batch
        loss = ppo_loss(lp, old_lp, advantage) + kl_coef * kl
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        optimizer.step()
    return score.mean().item(), kl.item()
# </concept:rlhf>


# =====================================================================================
# Part 6 -- DPO: skip the reward model and the sampling
# =====================================================================================

def dpo_loss(pi_chosen, pi_rejected, ref_chosen, ref_rejected, beta=0.5):
    """Direct Preference Optimization (Rafailov et al. 2023).

    Inputs are SEQUENCE log-probs (sum over completion tokens), each (B,). The implicit
    reward of a text is beta * (log pi(y) - log pi_ref(y)): how much MORE likely the policy
    makes it than the reference does. Plug that into Bradley-Terry:
        loss = -log sigmoid( beta * [(pi_c - ref_c) - (pi_r - ref_r)] )
    Returns (loss, margin) where margin is the bracket (how strongly chosen is preferred)."""
    # <concept:dpo>
    margin = (pi_chosen - ref_chosen) - (pi_rejected - ref_rejected)       # (B,)
    loss = -torch.log(sigmoid(beta * margin)).mean()
    # </concept:dpo>
    return loss, margin.mean()


def dpo_step(policy, reference, chosen, rejected, optimizer, beta=0.5):
    """ONE DPO update on a batch of (chosen, rejected) pairs. Returns (loss, margin)."""
    P = len(PROMPT)
    # <concept:dpo>
    with torch.no_grad():                        # the reference never changes
        ref_c = completion_logprobs(reference, chosen, P)[0].sum(dim=-1)   # (N,)
        ref_r = completion_logprobs(reference, rejected, P)[0].sum(dim=-1)
    pc = completion_logprobs(policy, chosen, P)[0].sum(dim=-1)
    # </concept:dpo>
    pr = completion_logprobs(policy, rejected, P)[0].sum(dim=-1)
    loss, margin = dpo_loss(pc, pr, ref_c, ref_r, beta)
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    optimizer.step()
    return loss.item(), margin.item()


# =====================================================================================
# Part 7 -- GRPO: group-relative advantages, verifiable reward, no critic
# =====================================================================================

def group_advantages(rewards, eps=1e-4):
    """GRPO's baseline: sample a GROUP of G answers to the SAME prompt and compare each to
    its siblings: A_i = (r_i - mean(r)) / (std(r) + eps). No value network needed.
    If every answer in the group got the same reward, all advantages are 0: nothing to learn."""
    # <concept:grpo>
    mean = rewards.mean()
    std = rewards.std(unbiased=False)
    return (rewards - mean) / (std + eps)
    # </concept:grpo>


def grpo_kl(lp, ref_lp):
    """GRPO's per-token KL estimate from the sampled tokens only (Schulman's "k3"):
    exp(ref - lp) - (ref - lp) - 1. Always >= 0, cheaper than the full-vocab sum."""
    d = ref_lp - lp
    return (d.exp() - d - 1.0).mean()


def grpo_step(policy, reference, optimizer, group_size=16, kl_coef=0.02):
    """ONE GRPO update: sample a group, score it with a PROGRAM (does it contain "my"?),
    compute group-relative advantages, and apply the PPO clipped loss + KL penalty.
    (With one update per batch, ratio == 1 and the clip is inactive; GRPO keeps it for
    when batches are reused.) Returns the group's mean reward."""
    P = len(PROMPT)
    seqs = sample_completions(policy, group_size)
    # <concept:grpo>
    reward = verifiable_reward(seqs, P)                            # (G,) 0/1
    advantage = group_advantages(reward)                           # (G,)
    # </concept:grpo>
    with torch.no_grad():
        old_lp, _ = completion_logprobs(policy, seqs, P)
        ref_lp, _ = completion_logprobs(reference, seqs, P)
    lp, _ = completion_logprobs(policy, seqs, P)
    # <concept:grpo>
    loss = ppo_loss(lp, old_lp, advantage) + kl_coef * grpo_kl(lp, ref_lp)
    # </concept:grpo>
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    optimizer.step()
    return reward.mean().item()


# =====================================================================================
# Demo: each method for a handful of single steps on the toy
# =====================================================================================

def main(steps=5, lr=0.05):
    torch.manual_seed(0)
    print("== maths")
    x = torch.tensor([-2.0, 0.0, 3.0])
    print("sigmoid", [round(v, 4) for v in sigmoid(x).tolist()], "  P(a > b) for r_a=2, r_b=1:",
          round(bradley_terry_prob(torch.tensor(2.0), torch.tensor(1.0)).item(), 4))
    probs, values = torch.tensor([0.5, 0.3, 0.2]), torch.tensor([1.0, 0.0, 5.0])
    print("E[f] exact", round(expected_value(probs, values).item(), 3),
          " Monte Carlo (1000 draws)", round(monte_carlo_estimate(probs, values, 1000), 3))
    p = torch.log(torch.tensor([0.7, 0.2, 0.1]))
    q = torch.log(torch.tensor([0.4, 0.4, 0.2]))
    print("KL(p||q)", round(kl_divergence(p, q).item(), 4), " KL(q||p)",
          round(kl_divergence(q, p).item(), 4))

    start = exact_expected_reward(toy_policy())
    print(f"\nP(completion contains 'my') for the random policy: {start:.3f}")

    chosen, rejected = toy_preference_pairs()
    rm = RewardModel(toy_policy(seed=1))
    opt = make_optimizer(rm, lr)
    before = preference_accuracy(rm, chosen, rejected)
    losses = [reward_model_step(rm, opt, chosen, rejected) for _ in range(steps)]
    print(f"reward model: BT loss {losses[0]:.3f} -> {losses[-1]:.3f}, pair accuracy "
          f"{before:.2f} -> {preference_accuracy(rm, chosen, rejected):.2f}")

    policy = toy_policy()
    opt, baseline = make_optimizer(policy, lr), 0.0
    for _ in range(steps):
        _, baseline = reinforce_step(policy, opt, baseline)
    print(f"REINFORCE, {steps} steps: {start:.3f} -> {exact_expected_reward(policy):.3f}")

    policy, reference = toy_policy(), toy_policy()
    opt = make_optimizer(policy, lr)
    for _ in range(steps):
        _, kl = rlhf_step(policy, reference, rm, opt)
    print(f"RLHF (PPO + KL, reward model above), {steps} steps: {start:.3f} -> "
          f"{exact_expected_reward(policy):.3f}, KL {kl:.4f}")

    policy = toy_policy()
    opt = make_optimizer(policy, lr)
    hist = [dpo_step(policy, reference, chosen, rejected, opt) for _ in range(steps)]
    print(f"DPO, {steps} steps: loss {hist[0][0]:.3f} -> {hist[-1][0]:.3f}, "
          f"margin {hist[0][1]:+.3f} -> {hist[-1][1]:+.3f}")

    policy = toy_policy()
    opt = make_optimizer(policy, lr)
    for _ in range(steps):
        grpo_step(policy, reference, opt)
    print(f"GRPO, {steps} steps: {start:.3f} -> {exact_expected_reward(policy):.3f}")


if __name__ == "__main__":
    main()
