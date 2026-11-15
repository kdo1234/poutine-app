# Concept markers

Regions are fenced `# <concept:ID>` ... `# </concept:ID>` (ids from `curriculum.toml`).
Markers may nest; a concept may have several regions (the Run tab shows them in file order).
Checked by `tests/test_reference.py::test_markers_well_formed`.

`gpt2_reference.py`: **88 regions covering 66 concepts.**

## Phase 1-2 concepts WITH markers

| Concept id | Regions (start line) |
|---|---|
| `utf8-bytes` | 40 |
| `vocabulary` | 124 |
| `bpe` | 91, 105, 111, 142 |
| `tensor` | 193 |
| `tensor-indexing` | 216 |
| `probability-distribution` | 744 |
| `next-token-prediction` | 219 |
| `training-batches` | 207 |
| `parameter` | 249 |
| `embedding` | 435, 496 |
| `broadcasting` | 501 |
| `position-embedding` | 439, 492 |
| `mean-variance` | 259 |
| `tensor-reduction` | 260 |
| `layernorm` | 248, 258 |
| `dot-product` | 332 |
| `matmul` | 331 |
| `linear-layer` | 278 |
| `query-key-value` | 279 |
| `exponential` | 611 |
| `softmax` | 349 |
| `scaled-dot-product-attention` | 330, 354 |
| `causal-mask` | 340 |
| `view-transpose` | 308 |
| `multi-head-attention` | 303, 358 |
| `causal-self-attention` | 307, 345, 361 |
| `residual-connection` | 420 |
| `activation-function` | 370 |
| `normal-distribution` | 458 |
| `gelu` | 369 |
| `mlp-block` | 386, 393 |
| `nn-module` | 409 |
| `transformer-block` | 410, 419 |
| `logits` | 446, 513 |
| `weight-tying` | 450 |
| `gpt2-model` | 495, 507, 512 |
| `loss-function` | 520 |
| `cross-entropy-loss` | 521 |
| `perplexity` | 607 |
| `gradient-descent` | 664 |
| `backpropagation` | 653 |
| `pytorch-autograd` | 651 |
| `minibatch-sgd` | 647 |
| `adam` | 560 |
| `weight-decay` | 552 |
| `adamw` | 548 |
| `lr-schedule` | 572, 578, 626 |
| `weight-init` | 462, 472 |
| `training-loop` | 646 |
| `validation-loss` | 585 |
| `greedy-decoding` | 695 |
| `categorical-sampling` | 743 |
| `temperature` | 702 |
| `top-k` | 709 |
| `top-p` | 722 |
| `autoregressive-generation` | 778 |
| `context-window` | 762 |
| `kv-cache` | 321, 774 |
| `random-numbers` | 212 |
| `overfitting` | 636 |
| `dropout` | 292 |
| `vector-norm` | 658 |
| `gradient-clipping` | 657 |
| `train-eval-mode` | 588, 600, 621 |
| `no-grad` | 591 |
| `state-dict` | 675, 683 |

## Phase 1-2 concepts WITHOUT markers

| Concept id | Why |
|---|---|
| `vector` | shown via embedding rows; comment in GPT.forward, no standalone code |
| `logarithm` | pure math; appears only inside F.cross_entropy |
| `log-likelihood` | pure math; appears only inside F.cross_entropy |
| `entropy` | no code in the model; its page shows `before_transformers.py` |
| `derivative` | pure math; autograd computes it |
| `gradient` | pure math; autograd computes it (see pytorch-autograd) |
| `chain-rule` | pure math; inside loss.backward() |
| `computational-graph` | built implicitly by autograd; see pytorch-autograd |
| `micrograd` | separate project, not part of the GPT file |
| `softmax-ce-gradient` | derivation; happens inside loss.backward() |
| `matmul-gradient` | derivation; happens inside loss.backward() |
| `momentum` | lives inside torch.optim.AdamW (betas); see the adam region |
| `pretraining-at-scale` | concept only |

Five of these ids were cut from the course in v8 (`view-transpose`, `normal-distribution`,
`matmul-gradient`, `vector-norm`, `gradient-clipping`; docs/learn/archive/PLAN.md §12.3); `entropy` and
`lr-schedule` were cut too and came back as pages on 2026-09-28. `gpt2_reference.py` is read-only teaching code, so their regions stay as plain commented
code that no page shows; `tests/test_reference.py` accepts them as retired ids. Many other ids
became `aliases` of a v8 page; aliases resolve too.

## Phase 3-4 concepts: markers in the later files

Same `# <concept:ID>` syntax, in four files next to `gpt2_reference.py` (they import it and
run under real torch and minitorch). Checked by `tests/test_phase34.py::test_markers_well_formed`
against every id and alias in `curriculum.toml` plus the v8 page ids. Nothing in these files loads
a model or runs a training loop: the toys are hand-sized and each demo finishes in well under a
second. **51 regions covering 30 concepts.**

| File | Concept id | Regions (start line) |
|---|---|---|
| `sft.py` | `chat-template` | 96, 107, 139, 154 |
| `sft.py` | `sft` | 173, 221 |
| `sft.py` | `loss-masking` | 168, 198 |
| `preference.py` | `sigmoid` | 57 |
| `preference.py` | `bradley-terry` | 65 |
| `preference.py` | `expectation` | 79 |
| `preference.py` | `kl-divergence` | 94 |
| `preference.py` | `reward-model` | 185, 192, 206 |
| `preference.py` | `policy-gradient` | 228 |
| `preference.py` | `ppo` | 246 |
| `preference.py` | `rlhf` | 264 |
| `preference.py` | `dpo` | 305, 315 |
| `preference.py` | `grpo` | 337, 358, 366 |
| `modern_swaps.py` | `rotation-2d` | 45 |
| `modern_swaps.py` | `rope` | 67, 73, 88 |
| `modern_swaps.py` | `rmsnorm` | 108 |
| `modern_swaps.py` | `swiglu` | 125 |
| `modern_swaps.py` | `gqa` | 192, 220 |
| `modern_llms.py` | `lora` | 67, 76 |
| `modern_llms.py` | `distillation` | 98 |
| `modern_llms.py` | `mixture-of-experts` | 127, 141 |
| `modern_llms.py` | `latent-attention` | 199, 204 |
| `modern_llms.py` | `sparse-attention` | 238 |
| `modern_llms.py` | `linear-attention` | 268 |
| `modern_llms.py` | `multi-token-prediction` | 301 |
| `modern_llms.py` | `speculative-decoding` | 324 |
| `modern_llms.py` | `muon` | 376, 389, 403 |
| `modern_llms.py` | `reasoning` | 494 |
| `modern_llms.py` | `scaling-laws` | 424, 431, 449 |
| `modern_llms.py` | `weight-quantization` | 467, 477 |

What each `modern_llms.py` region shows (all on hand-sized tensors, tested in
`tests/test_modern_llms.py` under both torch and minitorch):

| Concept id | The code |
|---|---|
| `lora` | frozen `W` + `(alpha / r) * B @ A`, `B` starting at zero; `lora_param_counts` for the savings |
| `distillation` | `T^2 * KL(softmax(teacher / T) || softmax(student / T))` |
| `mixture-of-experts` | router softmax -> top-k -> renormalised gates -> shared experts + gated sum; `expert_load`, `load_balance_loss`, DeepSeek-V3's bias rule `update_balance_bias` |
| `latent-attention` | cache only `down(x)`; rebuild every head's K and V with `up_k` / `up_v`; `kv_cache_numbers` compares full, GQA and latent |
| `sparse-attention` | each query keeps its top-k causal scores, the rest become `-inf` |
| `linear-attention` | a `(d, dv)` state `S += phi(k_t) v_t^T` (optionally decayed), read with `phi(q_t)`; equals the quadratic form |
| `multi-token-prediction` | head `d` is scored against the tokens shifted by `d`; losses summed |
| `speculative-decoding` | accept a drafted token with probability `min(1, p / q)`, else resample from `max(p - q, 0)`; `first_token_distribution` shows the result is exactly `p` |
| `muon` | Newton-Schulz orthogonalisation, one Muon update, MuonClip's QK-clip |
| `reasoning` | self-consistency: majority vote over sampled answers |
| `scaling-laws` | Chinchilla's loss fit `E + A / N^alpha + B / D^beta`, training FLOPs `6 N D`, the compute-optimal split at ~20 tokens per parameter |
| `weight-quantization` | blockwise absmax quantization to small integers plus one scale per block, and back |

`post-training` and `fine-tuning` have no marker: there is no code that says more than the page
(fine-tuning is `sft_step` / an ordinary training step on narrower data).

## Phase 5 trail (beyond text): markers in `multimodal.py`

Same syntax, one more file (PLAN §14.1, design §11.4). Checked by
`tests/test_multimodal.py::test_markers_well_formed` (and every region is at most 8 lines, by
`test_marker_regions_are_short`). Nothing is trained and no model is loaded: where a real system
learns something, the file computes the best answer directly from a handful of examples, or uses
random weights to show shapes only. **24 regions covering 19 concepts** (the 18 below, plus
`full-duplex-speech`, listed with the §21 pages).

| Concept id | Regions (start line) | What the region shows |
|---|---|---|
| `image-patches` | 82, 106 | `(H, W, 3)` -> reshape / permute -> `(N, P*P*3)`; `PatchEmbed`: linear + position vectors |
| `autoencoder` | 142 | a linear `encode` / `decode` pair (weights hand-set, or `pca_weights`: the closed-form best, by power iteration) |
| `image-tokens` | 173 | squared distance to every codebook entry, `argmin` -> token id |
| `clip` | 203 | cosine-similarity grid / temperature, cross-entropy both ways against the diagonal |
| `vision-language` | 236 | projected patch vectors concatenated before the text embeddings (random weights) |
| `diffusion` | 262, 278, 291 | `x0 + sigma * noise`; the exact optimal denoiser (softmax over minus squared distances / 2 sigma^2, then a weighted average of the data); the deterministic sampling loop |
| `guidance` | 312 | `uncond + scale * (cond - uncond)` with the exact conditional / unconditional denoisers |
| `latent-diffusion` | 338 | encode the data once, diffuse on the 2-number latents, decode once |
| `diffusion-transformer` | 377, 388 | a DiT block with adaLN-Zero (random init; gates start at 0); flow matching's straight path |
| `video-generation` | 420 | `(T, H, W, 3)` -> spacetime boxes `(N, pt*P*P*3)` |
| `spectrogram` | 448 | frames @ cos / sin tables (a hand-written DFT, no FFT library), magnitude |
| `cross-attention` | 481 | queries from `x`, keys / values from `memory`, no mask |
| `speech-to-text` | 518 | encode once, greedy decode with cross-attention (random weights: shapes only) |
| `audio-codec` | 538 | residual quantization: quantize the leftover, level after level |
| `text-to-speech` | 577 | continue the voice prompt's codec tokens from a counted next-token table |
| `audio-generation` | 605 | MusicGen's codebook delay pattern |
| `world-models` | 620, 637 | count `(state, action, next state)` into a table; imagine by pushing a belief through it |
| `interactive-worlds` | 700 | frame -> token -> predicted next token -> frame, per key press |

## PLAN.md §18: markers in `self_supervised.py`, `scenes3d.py` and `decisions.py`

Each module's tests (`tests/test_self_supervised.py`, `tests/test_scenes3d.py`, `tests/test_decisions.py`)
check the regions are well formed, and run every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `masked-prediction` | `self_supervised.py` | 49, 60 |
| `representation-collapse` | `self_supervised.py` | 122, 162, 172 |
| `jepa` | `self_supervised.py` | 201 |
| `camera-projection` | `scenes3d.py` | 52 |
| `alpha-compositing` | `scenes3d.py` | 81 |
| `differentiable-rendering` | `scenes3d.py` | 115 |
| `nerf` | `scenes3d.py` | 212 |
| `gaussian-splatting` | `scenes3d.py` | 264, 275 |
| `classification-head` | `decisions.py` | 51 |
| `calibration` | `decisions.py` | 98, 122 |
| `parallel-decoding` | `decisions.py` | 240 |
| `decision-models` | `decisions.py` | 270, 293 |

## PLAN.md §19: markers in `interpretability.py`, `frontier.py`, `apis.py` and `retrieval.py`

Each module has a test file in `tests/` that checks its regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `induction-heads` | `interpretability.py` | 86 |
| `superposition` | `interpretability.py` | 157 |
| `sparse-autoencoders` | `interpretability.py` | 225 |
| `evals` | `interpretability.py` | 283 |
| `state-space-models` | `frontier.py` | 53, 62 |
| `flash-attention` | `frontier.py` | 126 |
| `diffusion-language-models` | `frontier.py` | 173, 187 |
| `test-time-compute` | `frontier.py` | 216, 240 |
| `chat-apis` | `apis.py` | 92 |
| `api-features` | `apis.py` | 311 |
| `embedding-search` | `retrieval.py` | 103, 116 |
| `keyword-search` | `retrieval.py` | 161 |
| `vector-indexes` | `retrieval.py` | 224 |
| `reranking` | `retrieval.py` | 338, 349 |
| `knowledge-graphs` | `retrieval.py` | 378, 388, 395 |
| `rag-pipeline` | `retrieval.py` | 472 |
| `graphrag` | `retrieval.py` | 547, 578 |

## PLAN.md §21: markers for the new models pages and the hardware and software courses

Each module has a test file in `tests/` that checks its regions are well formed and runs every function under real torch and minitorch. Plain-Python modules (the hardware and software courses) behave the same under both.

| Concept id | File | Regions (start line) |
|---|---|---|
| `beam-search` | `serving.py` | 67 |
| `attention-sinks` | `serving.py` | 93, 104 |
| `long-context` | `serving.py` | 124, 133 |
| `continuous-batching` | `serving.py` | 172 |
| `paged-attention` | `serving.py` | 221 |
| `rejection-sampling` | `data_align.py` | 50, 60 |
| `constitutional-ai` | `data_align.py` | 125, 135 |
| `data-curation` | `data_align.py` | 157, 166, 188 |
| `gpu-overview` | `gpu_basics.py` | 74 |
| `cuda-kernels` | `gpu_basics.py` | 108 |
| `gpu-architecture` | `gpu_basics.py` | 130 |
| `memory-hierarchy` | `gpu_basics.py` | 165 |
| `roofline` | `gpu_basics.py` | 189 |
| `tiled-matmul` | `gpu_basics.py` | 236 |
| `tensor-cores` | `gpu_basics.py` | 255 |
| `number-formats` | `gpu_speed.py` | 91 |
| `mixed-precision` | `gpu_speed.py` | 176, 187 |
| `kernel-fusion` | `gpu_speed.py` | 210, 221 |
| `nvidia-gpus` | `gpu_speed.py` | 273, 283 |
| `interconnects` | `gpu_speed.py` | 305, 312 |
| `collectives` | `gpu_speed.py` | 354 |
| `data-parallelism` | `parallelism.py` | 61 |
| `sharded-training` | `parallelism.py` | 89 |
| `model-parallelism` | `parallelism.py` | 156 |
| `tpu` | `parallelism.py` | 212 |
| `trainium` | `parallelism.py` | 245 |
| `ai-compilers` | `parallelism.py` | 324 |
| `ai-app-overview` | `app_basics.py` | 86 |
| `pydantic` | `app_basics.py` | 179 |
| `structured-output-validation` | `app_basics.py` | 258 |
| `litellm` | `app_basics.py` | 335 |
| `llm-gateway` | `app_basics.py` | 382 |
| `self-hosted-serving` | `app_basics.py` | 415 |
| `agent-loop` | `agent_frameworks.py` | 117 |
| `mcp` | `agent_frameworks.py` | 230 |
| `langchain` | `agent_frameworks.py` | 313 |
| `langchain-rag` | `agent_frameworks.py` | 433 |
| `langgraph` | `agent_frameworks.py` | 569 |
| `pydantic-ai` | `agent_frameworks.py` | 690 |
| `strands-agents` | `aws_ops.py` | 139 |
| `tracing` | `aws_ops.py` | 197 |
| `langfuse` | `aws_ops.py` | 279 |
| `bedrock` | `aws_ops.py` | 388 |
| `sagemaker` | `aws_ops.py` | 424 |
| `agentcore` | `aws_ops.py` | 459 |
| `full-duplex-speech` | `multimodal.py` | 732 |
| `fourier-features` | `scenes3d.py` | 142 |
| `conformal-prediction` | `decisions.py` | 172, 181 |
| `logit-lens` | `interpretability.py` | 347 |
| `circuit-tracing` | `interpretability.py` | 417 |

## Step 44 (Prompting well): markers in `prompting.py`

Plain Python (a scripted offline stand-in for a model; no torch, no network). `tests/test_prompting.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `in-context-learning` | `prompting.py` | 107, 113 |
| `chain-of-thought` | `prompting.py` | 214 |
| `tree-of-thought` | `prompting.py` | 323 |

## Steps 45 and 112 (starting training well; trading compute for memory): markers in `training_start.py`

`tests/test_training_start.py` tests every function under real torch and minitorch. `weight-init` and `lr-schedule` also keep short `gpt2_reference.py` regions.

| Concept id | File | Regions (start line) |
|---|---|---|
| `weight-init` | `training_start.py` | 54 |
| `vanishing-gradients` | `training_start.py` | 88, 99 |
| `lr-schedule` | `training_start.py` | none (the page shows `gpt2_reference.py`) |
| `activation-checkpointing` | `training_start.py` | 152, 158, 163 |

## Phase 9: markers in `regularization.py`

`tests/test_regularization.py` tests every function under real torch and minitorch. `dropout` and `weight-decay` also keep a one-line `gpt2_reference.py` region each.

| Concept id | File | Regions (start line) |
|---|---|---|
| `dropout` | `regularization.py` | 47 |
| `weight-decay` | `regularization.py` | 79, 91, 107, 115 |
| `label-smoothing` | `regularization.py` | 157, 166 |

## Step 47 (why scale wins): markers in `big_ideas.py`

`tests/test_big_ideas.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `universal-approximation` | `big_ideas.py` | 70 |
| `bitter-lesson` | `big_ideas.py` | 118 |
| `emergent-abilities` | `big_ideas.py` | 158 |
| `lottery-ticket` | `big_ideas.py` | 200 |

## Phase 10: markers in `measuring.py`

`tests/test_measuring.py` checks the regions are well formed and tests every function; the module is plain Python.

| Concept id | File | Regions (start line) |
|---|---|---|
| `goodharts-law` | `measuring.py` | 46, 59 |
| `benchmark-contamination` | `measuring.py` | 107 |
| `process-vs-outcome-rewards` | `measuring.py` | 183 |

## Step 49 (before transformers): markers in `before_transformers.py`

Checked by `tests/test_before_transformers.py::test_markers_well_formed_and_short`. Nothing is trained; every weight is set by hand.

| Concept id | File | Regions (start line) |
|---|---|---|
| `entropy` | `before_transformers.py` | 50, 64, 73 |
| `word2vec` | `before_transformers.py` | 100, 110 |
| `cnn` | `before_transformers.py` | 146 |
| `rnn-lstm` | `before_transformers.py` | 188, 198 |

## Step 50 (other model families): markers in `model_families.py`

`tests/test_model_families.py` checks the regions are well formed and at most 8 lines each, and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `bert` | `model_families.py` | 51, 66 |
| `vae` | `model_families.py` | 108, 116 |
| `gan` | `model_families.py` | 150, 157 |

## Phase 10: markers in `rl_basics.py`

`tests/test_rl_basics.py` checks the regions are well formed (at most 10 lines each) and tests every function; the module is plain Python, so it runs the same under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `rl-basics` | `rl_basics.py` | 70, 134 |
| `self-play` | `rl_basics.py` | 182, 224 |

## Steps 17 and 53 (fine-tune cheaply; models improving models): markers in `low_rank.py`

`tests/test_low_rank.py` tests every function under real torch and minitorch (power iteration: minitorch has no `torch.linalg.svd`).

| Concept id | File | Regions (start line) |
|---|---|---|
| `svd` | `low_rank.py` | 69 |
| `model-merging` | `low_rank.py` | 117 |

## Step 44 (prompting and context): markers in `context_tools.py`

`tests/test_context_tools.py::test_markers_well_formed` checks the regions are well formed and runs every function under real torch and minitorch. Nothing is a real model; the stand-in's logits, summaries and notes are scripted.

| Concept id | File | Regions (start line) |
|---|---|---|
| `constrained-decoding` | `context_tools.py` | 115 |
| `agent-memory` | `context_tools.py` | 260 |

## Steps 45 and 52 (starting training well; training at scale): markers in `training_stability.py`

`tests/test_training_stability.py` tests every function under real torch and minitorch. `gradient-clipping` also keeps its one-line `gpt2_reference.py` region.

| Concept id | File | Regions (start line) |
|---|---|---|
| `gradient-clipping` | `training_stability.py` | 37 |
| `batch-norm` | `training_stability.py` | 71 |
| `loss-spikes` | `training_stability.py` | 102 |

## Step 46 (memorizing vs. generalizing): markers in `generalization.py`

`tests/test_generalization.py` checks the regions are well formed and tests every function; plain Python, so it runs the same under real torch and minitorch. The grokking curves were recorded once offline with real PyTorch (`record_grokking_run`, never called by a page).

| Concept id | File | Regions (start line) |
|---|---|---|
| `bias-variance` | `generalization.py` | 138 |
| `double-descent` | `generalization.py` | 86 |
| `grokking` | `generalization.py` | 264 |

## Steps 50–51 (other model families; learning by acting): markers in `representation.py`

`tests/test_representation.py` checks the regions are well formed and each page's regions total at most 6 code lines, and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `contrastive-learning` | `representation.py` | 60, 74 |
| `vla` | `representation.py` | 104, 112 |

## Step 52 (training at scale): markers in `scaling_training.py`

`tests/test_scaling_training.py` tests every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `critical-batch-size` | `scaling_training.py` | 52, 59, 75 |
| `mup` | `scaling_training.py` | 151, 182 |

## Step 53 (models improving models): markers in `self_improvement.py`

`tests/test_self_improvement.py` checks the regions are well formed and tests every function; plain Python with seeded `random`, so it runs the same under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `generation-verification-gap` | `self_improvement.py` | 73 |
| `synthetic-data` | `self_improvement.py` | 137 |

## Step 54 (safety and trust): markers in `trust.py`

`tests/test_trust.py` checks the regions are well formed and at most 6 code lines per id, and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `alignment-problem` | `trust.py` | 57 |
| `differential-privacy` | `trust.py` | 128 |
| `watermarking` | `trust.py` | 202, 233 |

## Step 55 (framings and critiques): markers in `framings.py`

`tests/test_framings.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `software-2` | `framings.py` | 60 |
| `stochastic-parrots` | `framings.py` | 97 |
| `moravec-paradox` | `framings.py` | 151 |

## Step 56 (grading answers): markers in `grading.py`

`tests/test_grading.py` checks the regions are well formed, at most 6 code lines per id, and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `text-metrics` | `grading.py` | 64, 89 |
| `llm-as-judge` | `grading.py` | 156, 170 |
| `arena-ratings` | `grading.py` | 220, 251 |

## Step 57 (evaluating models well): markers in `eval_stats.py`

`tests/test_eval_stats.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `eval-statistics` | `eval_stats.py` | 99 |
| `benchmark-landscape` | `eval_stats.py` | 222 |

## Step 57 (evaluating models well): markers in `agent_evals.py`

`tests/test_agent_evals.py` checks the regions are well formed and short, and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `agent-evals` | `agent_evals.py` | 41, 48, 107 |
| `capability-evals` | `agent_evals.py` | 181, 188 |

## Step 211 (evaluating your app): markers in `app_evals.py`

`tests/test_app_evals.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `eval-sets` | `app_evals.py` | 91 |
| `rag-evals` | `app_evals.py` | 176 |
| `online-evals` | `app_evals.py` | 248 |

## Step 40 (looking inside): markers in `interp_more.py`

`tests/test_interp_more.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `linear-representations` | `interp_more.py` | 60 |
| `path-patching` | `interp_more.py` | 185 |
| `attribution-graphs` | `interp_more.py` | 256 |
| `steering-vectors` | `interp_more.py` | 333 |

## Step 54 (safety and trust): markers in `oversight.py`

`tests/test_oversight.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `scalable-oversight` | `oversight.py` | 50 |
| `weak-to-strong` | `oversight.py` | 110, 121 |

## Step 58 (the shape of training): markers in `training_theory.py`

`tests/test_training_theory.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `hessian-eigenvalues` | `training_theory.py` | 82, 96 |
| `loss-landscapes` | `training_theory.py` | 184 |
| `catastrophic-forgetting` | `training_theory.py` | 237 |
| `pruning` | `training_theory.py` | 297 |

## Step 59 (tokens and positions, revisited): markers in `tokens_positions.py`

`tests/test_tokens_positions.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `tokenizer-design` | `tokens_positions.py` | 107 |
| `tokenization-quirks` | `tokens_positions.py` | 166 |
| `position-mixing` | `tokens_positions.py` | 217 |
| `matryoshka-embeddings` | `tokens_positions.py` | 317 |

## Step 60 (the classic toolkit): markers in `classic_ml.py`

`tests/test_classic_ml.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `perceptron` | `classic_ml.py` | 61 |
| `logistic-regression` | `classic_ml.py` | 137 |
| `gradient-boosted-trees` | `classic_ml.py` | 195 |
| `k-means` | `classic_ml.py` | 263 |

## Step 61 (high dimensions and probability): markers in `high_dims.py`

`tests/test_high_dims.py` checks the regions are well formed and within the 6-line excerpt cap, and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `pca` | `high_dims.py` | 79 |
| `curse-of-dimensionality` | `high_dims.py` | 147, 158 |
| `bayesian-thinking` | `high_dims.py` | 178, 193 |

## Step 113 (on-device and inference-only hardware): markers in `on_device.py`

`tests/test_on_device.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `unified-memory` | `on_device.py` | 48 |
| `mlx` | `on_device.py` | 117 |
| `inference-chips` | `on_device.py` | 158 |

## Steps 211–212 (prompt test suites, vector databases): markers in `app_infra.py`

`tests/test_app_infra.py` checks the regions are well formed and runs every function under real torch and minitorch.

| Concept id | File | Regions (start line) |
|---|---|---|
| `prompt-test-suites` | `app_infra.py` | 149 |
| `vector-databases` | `app_infra.py` | 263 |
