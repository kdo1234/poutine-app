+++
slug = "ppo"
review = "draft"
name = "Plain policy gradient can only take one gradient step per batch of samples: reuse the batch for a second update and the ratio between the new and old policy can drift arbitrarily far, wrecking training. PPO ('Proximal' = 'staying close') fixes this by clipping that ratio to a narrow band around 1, so a batch can be reused for several update steps -- once a sample's probability has moved far enough in the helpful direction, its gradient switches off."
roots = "PPO is a simpler, first-order stand-in for Trust Region Policy Optimization (TRPO; Schulman et al., 2015), which enforced the same 'don't move too far from the old policy per update' idea with a hard constraint on KL divergence, solved by a more expensive second-order optimization step."
code = ["ppo"]

[paper]
title = "Proximal Policy Optimization Algorithms"
authors = ["John Schulman", "Filip Wolski", "Prafulla Dhariwal", "Alec Radford", "Oleg Klimov"]
venue = "arXiv preprint"
year = 2017
arxiv = "1707.06347"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
series = [
  { label = "clipped objective, advantage > 0", x = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8, 2.0], y = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.2, 1.2, 1.2, 1.2] },
  { label = "clipped objective, advantage < 0", x = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8, 2.0], y = [-0.8, -0.8, -0.8, -0.8, -0.8, -1.0, -1.2, -1.4, -1.6, -1.8, -2.0] },
]

[[cards]]
type = "fact"
front = "Who introduced PPO, and when?"
back = "John Schulman and coauthors at OpenAI, in a 2017 arXiv paper (1707.06347)."

[[cards]]
type = "name"
front = "Why \"proximal\" policy optimization?"
back = "\"Proximal\" means staying close to a reference point. PPO's clipped objective keeps each updated policy close to the policy that generated the batch (the 'old' policy), so a single batch of samples can safely drive several gradient steps."

[[cards]]
type = "formula"
front = "PPO's clipped surrogate objective, with ratio $r(\\theta) = \\pi_\\theta(y)/\\pi_{\\theta_{\\text{old}}}(y)$ and advantage $A$: $L^{\\text{CLIP}} = ▢$"
back = "$E\\big[\\min\\big(r(\\theta)\\,A,\\ \\text{clip}(r(\\theta),\\,1-\\epsilon,\\,1+\\epsilon)\\,A\\big)\\big]$ -- the smaller (more pessimistic) of the raw and clipped terms, so a move that already helped enough stops getting extra credit."

[[cards]]
type = "predict"
front = "For a NEGATIVE advantage, if the ratio $r$ shoots well past $1+\\epsilon$, does clipping cap how large the resulting loss can grow?"
back = "No. Clipping only ever limits how much credit a MOVE-IN-THE-HELPFUL-DIRECTION can claim; it never limits the penalty for moving the wrong way. With $A<0$, the min-of-two picks the unclipped (more negative) term once $r$ exceeds $1+\\epsilon$, so the penalty keeps growing exactly as far as the ratio does."

[[cards]]
type = "shape"
front = "`lp` and `old_lp` both have shape `(B, L)` (per-token log-probs for `B` sampled completions, `L` tokens each); `advantage` has shape `(B,)`. What shape is `ratio = (lp - old_lp).exp()`, and what does `advantage.view(-1, 1)` do before multiplying?"
back = "`ratio: (B, L)` -- same shape as the log-probs, one ratio per token. `advantage.view(-1, 1)` reshapes `(B,)` to `(B, 1)` so it broadcasts against `(B, L)`: every token in a completion shares that one completion's advantage."

[[cards]]
type = "code"
front = "Implement PPO's clipped surrogate loss from per-token log-probabilities and a per-sample advantage."
exercise = "ppo-clip-loss"
back = "`ratio = (lp - old_lp).exp()`; take `torch.minimum` of `ratio * A` and `ratio.clamp(1-eps, 1+eps) * A`; negate and average (a loss to minimize, not an objective to maximize)."
+++

## Explain

Plain REINFORCE has a wasteful property: every batch of sampled completions can drive exactly one gradient step. Take a second step on the same batch and you're no longer doing gradient ascent on $E_{y \sim \pi_{\theta_{\text{old}}}}[R(y)]$ -- you're extrapolating from stale samples, and if the policy has drifted far enough, that extrapolation can point in a badly wrong direction and destroy an otherwise-good model.

Proximal policy optimization (PPO) fixes this starting from a simple observation: the policy-gradient estimate can be rewritten using a probability **ratio**, $r(\theta) = \pi_\theta(y)/\pi_{\theta_{\text{old}}}(y)$, in place of $\log \pi_\theta(y)$ -- at $\theta = \theta_{\text{old}}$, $r=1$ and its gradient matches REINFORCE's exactly, but now you have a quantity you can directly *bound*. Maximizing $r(\theta) \cdot A$ (advantage $A$, as in the last concept) would push $r$ to extremes with no limit. PPO instead clips $r$ to a narrow band, $[1-\epsilon, 1+\epsilon]$ (here $\epsilon=0.2$), and takes the more pessimistic (smaller) of the clipped and unclipped objective. For a helpful move ($A>0$), once $r$ has grown past $1+\epsilon$, the clipped term stops increasing and gets picked, so the gradient there is exactly zero -- no incentive to push further. For a harmful move already caught by a bad advantage ($A<0$), clipping the *lower* end similarly stops the update from over-punishing a probability that has already dropped enough. Critically, clipping is one-sided per sign of $A$: it never limits how much a *wrong-direction* move gets penalized, only how much credit a right-direction move can claim once it's gone far enough. That asymmetry is what makes reusing a batch for several update steps ("PPO epochs") safe.

Real PPO also learns a **value function** (a small network predicting expected future reward from a partial sequence) to compute a lower-variance, per-token advantage than a single scalar baseline. The toy version here keeps the running-average baseline from before instead, for simplicity -- the clipping mechanism above is unaffected either way.

## Math

**Ratio form of the gradient.** At $\theta = \theta_{\text{old}}$: $\nabla_\theta r(\theta)\big|_{\theta_{\text{old}}} = \nabla_\theta \log \pi_\theta(y)\big|_{\theta_{\text{old}}}$ (since $\nabla_\theta \pi_\theta(y)/\pi_{\theta_{\text{old}}}(y) = \pi_{\theta_{\text{old}}}(y)\nabla_\theta \log\pi_\theta(y)/\pi_{\theta_{\text{old}}}(y)$, which equals $\nabla_\theta \log \pi_\theta(y)$ exactly when $\theta=\theta_{\text{old}}$), so maximizing $E[r(\theta)A]$ locally matches the policy-gradient objective, but $r(\theta)$ can now be clipped directly.

**Clipped surrogate.**

$$L^{\text{CLIP}}(\theta) = E\Big[\min\big(r(\theta)A,\ \text{clip}(r(\theta), 1-\epsilon, 1+\epsilon)\,A\big)\Big]$$

**Worked example, $\epsilon = 0.2$.** With $A=1$ (helpful move) and $r=2.0$ (probability doubled): unclipped term $=2.0$, clipped term $=\text{clip}(2.0, 0.8, 1.2)\times 1 = 1.2$. $\min(2.0, 1.2) = 1.2$ -- the objective is capped, so there's no more gradient pushing $r$ even higher. With $A=-1$ (harmful move) and the *same* $r=2.0$: unclipped $=-2.0$, clipped $=1.2\times(-1)=-1.2$. $\min(-2.0,-1.2)=-2.0$ -- the more negative, *unclipped* term wins, so the penalty for making a bad action twice as likely is not softened at all. This asymmetry is exactly what the two curves above plot.

**Loss (minimized).** `ppo_loss` implements $-L^{\text{CLIP}}$ averaged over both the batch and the token dimension, since `torch.optim` minimizes.

**Shapes.** `lp, old_lp: (B, L)`; `ratio = (lp - old_lp).exp(): (B, L)`; `advantage: (B,)` reshaped with `.view(-1, 1)` to `(B, 1)`, broadcasting over the `L` tokens of each sampled completion; the final loss is a scalar.

## Try it

```python
# Sweep the probability ratio at a fixed advantage sign to see the clip kick in.
import preference as pref
old_lp = torch.log(torch.tensor([[0.5]]))
for A in (1.0, -1.0):
    print(f"advantage={A:+.0f}")
    for new_p in (0.5, 0.7, 0.9, 0.99):
        lp = torch.log(torch.tensor([[new_p]]))
        ratio = (lp - old_lp).exp().item()
        loss = pref.ppo_loss(lp, old_lp, torch.tensor([A])).item()
        print(f"  pi_new={new_p:.2f} ratio={ratio:.2f} loss={loss:+.4f}")
```

## Exercises

### ppo-clip-loss
Implement PPO's clipped surrogate loss from per-token log-probabilities and a per-sample advantage.

```python
def ppo_loss(lp, old_lp, advantage, clip_eps=0.2):
    ...  # your code
```
```python solution
def ppo_loss(lp, old_lp, advantage, clip_eps=0.2):
    ratio = (lp - old_lp).exp()
    A = advantage.view(-1, 1)
    unclipped = ratio * A
    clipped = ratio.clamp(min=1.0 - clip_eps, max=1.0 + clip_eps) * A
    return -torch.minimum(unclipped, clipped).mean()
```
```python test
old_lp = torch.zeros(1, 1)

# ratio == 1 (no change from the sampling policy): clipping never engages.
lp0 = torch.zeros(1, 1)
loss0 = ppo_loss(lp0, old_lp, torch.tensor([2.0]))
assert torch.allclose(loss0, torch.tensor(-2.0), atol=1e-5)

# Positive advantage, ratio doubled: the ceiling (1 + eps = 1.2) caps the credit.
lp_up = torch.log(torch.tensor([[2.0]]))
loss_up = ppo_loss(lp_up, old_lp, torch.tensor([1.0]))
assert torch.allclose(loss_up, torch.tensor(-1.2), atol=1e-4)

# Edge case: the SAME doubled ratio with a NEGATIVE advantage is not clipped at all --
# PPO never limits the penalty for moving a bad action's probability the wrong way.
loss_down = ppo_loss(lp_up, old_lp, torch.tensor([-1.0]))
assert torch.allclose(loss_down, torch.tensor(2.0), atol=1e-4)
```
