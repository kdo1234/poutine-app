+++
id = "calibration-error"
phase = 6
title = "Measure calibration"
pages = ["calibration"]
hints = [
  "Split confidences into n_bins equal ranges: 0–0.2, 0.2–0.4, …. A confidence of exactly 1.0 belongs in the top bin.",
  "For each bin that isn't empty: gap = |average confidence − fraction right|.",
  "Weight each gap by the bin's share of all answers, then add them up.",
]
+++

From memory, write `expected_calibration_error(conf, correct, n_bins=5)`. `conf` holds each answer's confidence and `correct` holds 1.0 if it was right, 0.0 if not, both shape (N,). Return the expected calibration error (ECE) as a plain number: the size-weighted average gap between confidence and accuracy across the bins.

```python
def expected_calibration_error(conf, correct, n_bins=5):
    # conf, correct: (N,) float tensors. Return a float.
    pass
```
```python solution
def expected_calibration_error(conf, correct, n_bins=5):
    n = conf.shape[0]
    bins = (conf * n_bins).clamp(max=n_bins - 1).tolist()
    total = 0.0
    for b in range(n_bins):
        idx = [i for i in range(n) if int(bins[i]) == b]
        if not idx:
            continue
        c = sum(conf[i].item() for i in idx) / len(idx)
        a = sum(correct[i].item() for i in idx) / len(idx)
        total += len(idx) / n * abs(c - a)
    return total
```
```python test
def ece(conf, correct, n_bins=5):
    got = expected_calibration_error(torch.tensor(conf), torch.tensor(correct), n_bins)
    assert got is not None, "return a number"
    return float(got)

# 10 answers at 0.9 with 7 right, 10 at 0.6 with 5 right: gaps 0.2 and 0.1, each half the answers.
toy = ece([0.9] * 10 + [0.6] * 10, [1.0] * 7 + [0.0] * 3 + [1.0] * 5 + [0.0] * 5)
assert abs(toy - 0.15) < 1e-6, f"expected 0.15, got {toy}"
assert abs(ece([0.8] * 10, [1.0] * 8 + [0.0] * 2)) < 1e-6, "perfectly calibrated answers give 0"
assert abs(ece([1.0, 1.0], [1.0, 0.0]) - 0.5) < 1e-6, "a confidence of exactly 1.0 goes in the top bin"
# Weighted by bin size: 3 answers at 0.9, all right (gap 0.1); 1 at 0.6, wrong (gap 0.6).
weighted = ece([0.9, 0.9, 0.9, 0.6], [1.0, 1.0, 1.0, 0.0])
assert abs(weighted - 0.225) < 1e-6, f"weight each bin by its share of answers: expected 0.225, got {weighted}"
```
