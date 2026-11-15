# Torch subset used by `gpt2_reference.py`

This is minitorch's spec: every torch/numpy name, method, attribute, kwarg and operator that
`packs/ai/python/gpt2_reference.py` touches, with the exact call forms. Everything listed must work with
autograd where marked (AG) and must match PyTorch's result, `repr`, and shape-error text.
Anything else may raise a clear "not supported in minitorch" error.

Default dtype is float32. Integer tensors are int64 (`torch.long`). Bool tensors come only from
comparisons.

## Module-level functions (`torch.*`)

| Call form used | Notes |
|---|---|
| `torch.tensor(list_of_ints, dtype=torch.long)` | 1-D and 2-D (`[[...]]`) nested lists |
| `torch.tensor(np_ndarray)` | from a float32 ndarray (state-dict loading); dtype follows the array |
| `torch.zeros(n)`, `torch.ones(n)` | 1-D float32 (LayerNorm params) |
| `torch.ones(n, m)` | 2-D float32 (for the causal mask) |
| `torch.tril(t)` | 2-D, default `diagonal=0` |
| `torch.arange(start, end)` | int64 positions |
| `torch.randint(high, (n,))` | int64, uses the global generator |
| `torch.manual_seed(seed)` | global generator seed (called by callers of the file: tests, in-app cells) |
| `torch.stack(list_of_tensors)` | default `dim=0` |
| `torch.cat([a, b], dim=1)`, `torch.cat([a, b], dim=2)` | AG (dim=2 is the KV cache) |
| `torch.sqrt(t)` | AG |
| `torch.tanh(t)` | AG |
| `torch.argmax(t, dim=-1, keepdim=True)` | returns int64 |
| `torch.topk(t, k)` | returns `(values, indices)`; default `dim=-1`, `largest=True`, `sorted=True`; only `values` used |
| `torch.sort(t, dim=-1, descending=True)` | returns `(values, indices)` |
| `torch.cumsum(t, dim=-1)` | |
| `torch.gather(t, -1, index)` | positional `dim`; int64 `index` |
| `torch.multinomial(probs, num_samples=1)` | 2-D probs `(B, V)` -> `(B, 1)` int64; global generator |
| `torch.no_grad()` | context manager (`with torch.no_grad():`) |
| `torch.long` | dtype constant |

## `torch.nn.functional` (imported as `F`)

| Call form used | Notes |
|---|---|
| `F.softmax(t, dim=-1)` | AG; `-inf` entries must become exactly 0 |
| `F.cross_entropy(logits_2d, targets_1d)` | AG; `(N, V)` float, `(N,)` int64; default `reduction='mean'`; no `ignore_index` used |

(`F.gelu` and `nn.LayerNorm` are NOT used: the file writes GELU and LayerNorm out explicitly.)

## `torch.nn`

| Name | Used as |
|---|---|
| `nn.Module` | subclassed; `super().__init__()`; attribute assignment registers submodules and `nn.Parameter`s; `__call__` -> `forward(*args)` (positional extra args: `block(x, layer_cache)`, `self.attn(x, layer_cache)`; kwarg `model(idx, kv_cache=cache)`) |
| `nn.Parameter(tensor)` | AG leaf |
| `nn.Linear(in, out)`, `nn.Linear(in, out, bias=False)` | attrs `.weight` `(out, in)`, `.bias` `(out,)` or `None`; AG |
| `nn.Embedding(num, dim)` | attr `.weight` `(num, dim)`; called with int64 `(B, T)` or `(T,)`; AG (scatter-add grad) |
| `nn.Dropout(p)` | identity in eval mode and when `p == 0`; in train mode zero with prob p and scale by `1/(1-p)` |
| `nn.ModuleList([...])` | iteration, `enumerate`, `len` (via `[{} for _ in self.h]`) |
| `torch.nn.init.normal_(t, mean=0.0, std=s)` | in place, no grad |
| `torch.nn.init.zeros_(t)` | in place, no grad |
| `torch.nn.utils.clip_grad_norm_(params, max_norm)` | total L2 norm over all grads; scales in place by `max_norm / (norm + 1e-6)` when norm > max_norm; returns the norm |

### `nn.Module` methods and attributes

- `.parameters()` (deduplicates the tied weight), `.named_parameters()` -> `(name, p)` with dotted names
  (e.g. `h.0.attn.c_proj.weight`), deduplicated (first name wins: `wte.weight`)
- `.modules()` (self + all descendants, for `isinstance(module, nn.Linear)` / `nn.Embedding`)
- `.state_dict()` -> ordered `{name: detached tensor}` INCLUDING both tied names
  (`wte.weight` and `lm_head.weight`, same storage)
- `.load_state_dict(dict)` (strict; copies values in place, so tying survives)
- `.train()`, `.eval()` (recursive; return self)
- Weight tying by attribute assignment: `self.wte.weight = self.lm_head.weight`

## `torch.optim.AdamW`

- `torch.optim.AdamW(groups, lr=float, betas=(0.9, 0.95), eps=1e-8)` where `groups` is
  `[{"params": [...], "weight_decay": float}, ...]`
- `.param_groups` (list of dicts; the loop writes `group["lr"] = lr`)
- `.zero_grad(set_to_none=True)`, `.step()`
- Semantics: decoupled weight decay `p -= lr * wd * p`, then the Adam update with bias correction.

## Tensor methods and attributes

| Form used | AG |
|---|---|
| `t.size()` (tuple, unpacked `B, T, C = x.size()`), `t.size(0)`, `t.size(2)`, `t.size(-1)` | |
| `t.view(B, T, nh, hs)`, `t.view(B, T, C)`, `t.view(B * T, -1)`, `t.view(B * T)` | yes |
| `t.transpose(1, 2)`, `t.transpose(-2, -1)` | yes |
| `t.contiguous()` | yes |
| `t.masked_fill(bool_mask, float("-inf"))` (mask broadcasts, e.g. `(T, T_total)` over `(B, nh, T, T_total)`) | yes |
| `t.mean(dim=-1, keepdim=True)` | yes |
| `t.var(dim=-1, keepdim=True, unbiased=False)` | yes |
| `t.item()` (0-d loss; 1-element int tensor) | |
| `t.tolist()` (1-D int64) | |
| `t.numpy()` (on detached state-dict tensors) | |
| `t.dim()`, `t.numel()` | |
| `t.backward()` (scalar loss) | |
| `p.grad` (read by optimizer and clipping) | |
| `len(t)` (1-D data tensor) | |

## Operators

- Arithmetic (AG, broadcasting): `a + b`, `a - b`, `a * b`, `a / b`, `a @ b` (batched 4-D
  `(B, nh, T, hs) @ (B, nh, hs, T')`, and 3-D `(B, T, C)` inside `nn.Linear`), `x ** 3`
  (scalar exponent), scalar on either side (`0.5 * x`, `1.0 + t`, `t / float`).
- Comparisons -> bool tensors: `t == 0`, `a < b` (broadcast `(B, V) < (B, 1)`), `t > float`.
- Indexing / slicing:
  - 1-D: `data[:n]`, `data[n:]`, `data[i:i + T]`
  - 2-D: `idx[:, -T:]`, `idx[:, -1:]`, `values[:, -1:]`, `mask2d[P:, :]`, `out[0]`
  - 3-D: `logits[:, -1, :]` (AG)
- Python scalars `math.sqrt`, `math.exp`, `math.cos`, `math.pi`, `math.inf`, `float("-inf")`
  are plain Python, not torch.

## numpy (state-dict I/O only)

- `np.savez(path, **{name: ndarray})`, `np.load(path)` as a context manager, `f.files`, `f[name]`
- `ndarray.astype(np.float32)`

## Explicitly NOT used

`F.scaled_dot_product_attention`, `einsum`, `torch.compile`, autocast/AMP, CUDA/MPS,
DDP, `DataLoader`, `register_buffer`, `torch.save`/`torch.load`, `F.gelu`, `nn.LayerNorm`,
`nn.GELU`, `nn.ModuleDict`, `nn.Sequential`, `torch.Generator`, `scatter`, `F.layer_norm`.

## Exercise extension

Concept exercises hand-roll mechanisms that `gpt2_reference.py` only calls as opaque library functions.
minitorch also supports the following (autograd where differentiable, parity-tested against
PyTorch in `python/learn/minitorch/tests/test_ops.py`), so content authors may use them:

| Area | Supported forms |
|---|---|
| Elementwise | `torch.exp/log/sqrt/tanh/sigmoid/abs/round(t)`, `torch.maximum(a, b)`, `torch.max(a, b)`; `t.exp()`, `t.log()`, `t.sqrt()`, `t.tanh()`, `t.sigmoid()`, `t.abs()`, `t.round()`, `t.pow(n)` / `t ** n`, `t.clamp(min=, max=)`, `F.relu(t)` (also `t.relu()`, `torch.relu`) |
| Reductions | `t.sum/mean/var/std(dim=None \| int \| tuple, keepdim=)` (`var`/`std` take `unbiased=` or `correction=`), `t.max()/t.min()` (whole tensor), `t.max(dim, keepdim=)` / `t.min(dim, keepdim=)` returning `(values, indices)` with `.values` / `.indices`, `t.argmax(dim=None \| int, keepdim=)`, `torch.sum/mean/var/std/max/min/argmax(t, ...)` |
| Softmax & friends | `torch.softmax(t, dim)` (alias of `F.softmax`), `F.log_softmax(t, dim)`, `F.one_hot(int_tensor, num_classes)` (int64 result, no grad) |
| Creation | `torch.full(size, value)` (dtype from the value), `torch.zeros_like/ones_like(t)`, `torch.linspace(start, end, steps)` (same values as torch), `torch.arange(...)`, `torch.randn/rand(...)` |
| Comparison | `== != < <= > >=` -> bool tensors (broadcasting), `&`, `\|`, `~` on bool tensors, boolean-mask indexing `t[mask]` (AG), `torch.allclose(a, b, rtol=, atol=)`, `torch.isclose(...)`, `torch.equal(a, b)` (return Python bools / bool tensor) |
| Shape & dtype | `t.T`, `t.t()`, `t.permute(...)`, `t.unsqueeze(d)`, `t.squeeze(d)`, `t.flatten()`, `t.numel()`, `t.dim()`, `t.ndim`, `t.shape == (2, 3)` and `t.size() == torch.Size([2, 3])` (Size is a tuple), `t.dtype == torch.long` (dtype objects are singletons: `torch.float32 is torch.float`, `torch.int64 is torch.long`, `torch.bool`), `t.float()/long()/int()/bool()` |
| Scalars | `t.item()` (Python int / float / bool, usable in plain `assert`), `t.tolist()` |

## Phase 3-4 files (`sft.py`, `preference.py`, `modern_swaps.py`, `modern_llms.py`)

These modules live in `packs/ai/python/` with the other teaching modules. They use the subset above
plus the following forms, all already supported by minitorch (no new minitorch ops were needed;
`packs/ai/python/tests/test_phase34.py` and `packs/ai/python/tests/test_modern_llms.py` run every
claim under both):

| Form used | Where / notes |
|---|---|
| `F.cross_entropy(logits_2d, targets_1d, reduction="none")` | AG; per-token losses for loss masking and per-token log-probs (`log p = -CE`) |
| `F.cross_entropy(..., ignore_index=-1)` | tests only: checks the hand-written mask gives the same number |
| `torch.minimum(a, b)` | AG; PPO's clipped objective, speculative decoding's accepted mass |
| `torch.tensor(nested_float_lists)` | RoPE cos/sin tables, linear attention's decay mask (built with Python `math`) |
| `torch.cat([...], dim=0)`, `torch.cat([...], dim=-1)`, `torch.cat([...], dim=1)` of 3-D / 4-D | AG; grow the embedding table, RoPE rotate-half, GQA `repeat_kv`, the latent cache |
| `x[..., :h]`, `x[..., h:]`, `x[:, j:j + 1]`, `logits[:, P - 1:, :]`, `lp[:, P - 1:]`, `seqs[:, 1:]`, `logits[:, :T - d, :]`, `k[t]` | AG slicing (Ellipsis, ranges and integers on any dim) |
| `-t` (unary minus), `t.clamp(min=0)` on int64 and float, `(t != -1).float()`, `(idx == e).float()` | loss masking, MoE gates, speculative residual |
| `t.exp()`, `torch.exp`, `torch.log`, `torch.sigmoid`, `F.log_softmax`, `t.std(unbiased=False)`, `t.std()` | AG (already in the exercise extension) |
| `torch.randn(n, m)`, `torch.rand(1)`, `torch.linspace`, `torch.stack(rows)`, `torch.multinomial(probs_2d, num_samples=1)` | sampling toys and speculative decoding |
| `nn.Linear(in, out, bias=False)`, `module.load_state_dict(other_module.state_dict())` | GQA with `n_kv_head == n_head` loaded from `CausalSelfAttention` |
| `p.requires_grad_(False)` on a module's parameters | LoRA freezes the base layer; its `.grad` stays `None` |
| `t.T`, `A @ B` on 2-D, `(1, d) @ (d, dv)` outer products via `.view(-1, 1) @ .view(1, -1)` | LoRA, linear attention, Muon's Newton-Schulz, QK-clip |
| `torch.topk(t, k)` -> `(values, indices)`, `torch.topk(t, k)[0][:, -1:]`, `torch.gather(t, -1, idx)` | MoE routing, sparse attention |
| `torch.where(cond, a, b)` | AG; linear attention's `elu(x) + 1` feature map |
| `t.view(B, -1, nh, hs)`, `t.reshape(-1, V)` | latent attention, multi-token prediction |
| `t.max()` (whole tensor), `(G * G).sum().sqrt()`, `float ** 0.5` | QK-clip's max score, Muon's Frobenius norm |
| `sum(generator_of_tensors)`, `float * tensor` | MoE shared experts; `decay * S` in linear attention |
| `t.copy_(src)` under `no_grad`, `t.all()`, bool-mask indexing `g[mask]`, `~mask`, `torch.full`, `torch.equal` | tests only |

## minitorch notes (known, deliberate differences)

- **RNG**: `manual_seed` makes minitorch runs reproducible, but the random numbers differ from
  PyTorch's for the same seed (numpy PCG64 instead of torch's generator).
- **Storage/strides are simulated with numpy views**: `view`, `transpose`, slicing and `detach`
  share memory like torch, `.stride()` / `.is_contiguous()` report what torch reports for every
  op above, and `view()` raises torch's "view size is not compatible ... Use .reshape(...)" error
  when a copy would be needed. There is no separate `Storage` object.
- **In-place ops**: `+=`, `zero_()`, `add_()` ... work on tensors outside the graph (e.g. under
  `no_grad`); on a non-leaf that requires grad they fall back to an out-of-place result.
- **Floating point**: results match torch to ~1e-6 (float32 summation order differs). Adam's
  first step divides by `|g| + eps`, so gradient entries at rounding-noise level (|g| < 1e-7)
  can update differently (bounded by lr) — the parity test accounts for this.
- **Warnings**: numpy may print a `RuntimeWarning` (e.g. `inf - inf`) where torch is silent.
- Anything not listed in this file raises `NotImplementedError("minitorch does not support X —
  the lessons only use the subset in TORCH_SUBSET.md")`.

- `torch.isnan`, `torch.isinf`, `torch.isfinite`, `Tensor.any(dim=None, keepdim=False)`, `Tensor.all(...)`: bool results, no autograd (used by exercise tests).

- `torch.dot(a, b)`: 1-D dot product (differentiable; same error text as torch for non-1-D or mismatched sizes).

## Phase 5 trail file (`packs/ai/python/multimodal.py`)

Uses the subset above plus these forms, all already supported by minitorch (no new minitorch ops
were needed; `packs/ai/python/tests/test_multimodal.py` runs every claim under both real torch and
minitorch):

| Form used | Where / notes |
|---|---|
| `t.reshape(a, b, c, d, e)` and `t.permute(0, 2, 1, 3, 4)` on 5-D, `t.reshape(...)` / `t.permute(0, 2, 4, 1, 3, 5, 6)` on 7-D | image patches and spacetime patches (non-contiguous reshape copies, as in torch) |
| `t.argmin(dim=-1)`, `t.argmax()` (whole tensor), `t.argmax(dim=-1)` | nearest codebook entry, greedy decoding, frame -> token |
| `codebook[ids]` (int64 index tensor), `data[bool_mask]` with `torch.tensor(list_of_bools)` | quantization lookup; guidance's conditional subset |
| `x.view(B, 1, -1) - y.view(1, M, -1)` then `.sum(dim=-1)` | all pairwise squared distances by broadcasting (no `cdist`) |
| `torch.tensor(nested_python_floats)` built with `math.cos` / `math.sin` | the DFT tables and timestep embeddings (no `torch.cos` / `torch.sin` / FFT needed) |
| `counts[s, a, s_next] += 1`, `belief[start] = 1.0`, `frame[token] = 1.0` | in-place item assignment on tensors outside the graph |
| `torch.zeros(t.shape)`, `torch.stack(list)`, `torch.cat([a, b], dim=0)` | residual quantization, rollouts, the vision-language sequence |
| `F.relu`, `x.var(dim=-1, keepdim=True, unbiased=False)`, `nn.Embedding`, `nn.Parameter`, `copy_` under `no_grad` | DiT block (adaLN-Zero init), tiny speech-to-text and vision-language skeletons |
| `F.cross_entropy(logits.T, target)` | CLIP's caption -> image direction |
