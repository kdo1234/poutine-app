+++
id = "dpo-objective"
phase = 3
title = "The DPO loss"
pages = ["reward-model", "rlhf", "dpo"]
hints = [
  "For each reply, the gain is the model's log-probability minus the frozen copy's.",
  "The margin is β times (chosen reply's gain − rejected reply's gain).",
  "The loss is −log(sigmoid(margin)), averaged over the pairs: 0.693 when the margin is 0.",
]
+++

From memory, write `dpo_loss(pol_chosen, pol_rejected, ref_chosen, ref_rejected, beta=0.1)`. Each argument holds one log-probability per pair: of the preferred (chosen) or rejected reply, under the model being trained (`pol_`) or the frozen copy (`ref_`). Return the mean DPO loss.

```python
def dpo_loss(pol_chosen, pol_rejected, ref_chosen, ref_rejected, beta=0.1):
    # Each argument: (N,) log-probabilities. Return a 0-d tensor.
    pass
```
```python solution
def dpo_loss(pol_chosen, pol_rejected, ref_chosen, ref_rejected, beta=0.1):
    chosen_gain = pol_chosen - ref_chosen
    rejected_gain = pol_rejected - ref_rejected
    margin = beta * (chosen_gain - rejected_gain)
    return -torch.log(torch.sigmoid(margin)).mean()
```
```python test
import math
z = torch.zeros(2)
got = dpo_loss(z, z, z, z)
assert got is not None and abs(got.item() - math.log(2)) < 1e-5, "with no gains the loss is log 2 ≈ 0.693"
pc, pr = torch.tensor([-1.0, -2.0]), torch.tensor([-3.0, -2.0])
rc, rr = torch.tensor([-2.0, -2.0]), torch.tensor([-2.0, -2.0])
# Pair 1: gains +1 and -1, margin 0.5 * 2 = 1. Pair 2: no gains, margin 0.
want = (math.log(1 + math.exp(-1.0)) + math.log(2)) / 2
got = dpo_loss(pc, pr, rc, rr, beta=0.5)
assert abs(got.item() - want) < 1e-5, f"{got.item():.4f} vs {want:.4f}"
# Same model scores, but the frozen copy liked the rejected reply more: gains +1 and -0.5, margin 1.5.
one = torch.tensor([-1.0])
got = dpo_loss(one, one, torch.tensor([-2.0]), torch.tensor([-0.5]), beta=1.0)
assert abs(got.item() - math.log(1 + math.exp(-1.5))) < 1e-5, "gains are measured against the frozen copy"
assert dpo_loss(pc, pr, rc, rr, beta=0.5).item() < dpo_loss(pr, pc, rr, rc, beta=0.5).item(), \
    "raising the chosen reply should lower the loss"
```
