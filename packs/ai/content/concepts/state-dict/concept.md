+++
slug = "state-dict"
review = "draft"
name = "A module's complete numerical state as one ordered dictionary: `{\"dotted.name\": tensor}` for every parameter, nothing about the code that built it. `model.state_dict()` reads it out; `model.load_state_dict(...)` copies values back in, as long as the receiving model was built with the SAME architecture."
code = ["state-dict"]

[paper]
title = "Automatic Differentiation in PyTorch"
authors = ["Adam Paszke", "et al."]
venue = "NIPS 2017 Autodiff Workshop"
year = 2017
arxiv = ""     # NIPS 2017 Autodiff Workshop paper; no arXiv listing found (confirmed via arXiv API search)
doi = ""       # workshop paper, not indexed on Crossref
url = ""

[viz]
primitive = "shape"
[viz.params]
[[viz.params.tensors]]
name = "wte.weight"
shape = ["V", "C"]
dims = ["V", "C"]
[[viz.params.tensors]]
name = "lm_head.weight"
shape = ["V", "C"]
dims = ["V", "C"]
[[viz.params.tensors]]
name = "h.0.ln_1.weight"
shape = ["C"]
dims = ["C"]
[[viz.params.tensors]]
name = "h.0.attn.q_proj.weight"
shape = ["C", "C"]
dims = ["C", "C"]

[[cards]]
type = "fact"
front = "`state_dict()`/`load_state_dict()` are part of PyTorch's `nn.Module`. Which paper describes the system they belong to, and when?"
back = "Paszke and colleagues' 2017 NIPS Autodiff Workshop paper on PyTorch's autograd and `nn.Module`."

[[cards]]
type = "name"
front = "Why call it a \"state\" dict, rather than just \"the weights\"?"
back = "Because it's meant to capture everything a module needs to reproduce its exact numerical behavior—for this model, that's every learnable parameter, named by its dotted path. It says nothing about architecture (layer count, widths)—loading only works into a module already built with the matching shapes."

[[cards]]
type = "predict"
front = "GPT ties `wte.weight` and `lm_head.weight` to the same underlying tensor (weight-tying). `model.parameters()` lists this tensor once. How many entries does `model.state_dict()` have for it?"
back = "Two—`\"wte.weight\"` and `\"lm_head.weight\"`, both pointing at the identical storage. Unlike `.parameters()`, which deduplicates, `.state_dict()` is a name-to-tensor mapping and lists every name that refers to a given tensor, tied or not."

[[cards]]
type = "code"
front = "Build a GPT with the bundled model's config, and load its saved weights from `tiny-gpt2.npz`."
exercise = "load-bundled-model"
back = "`ref.load_weights(model, path)` reads the `.npz` archive and calls `model.load_state_dict(...)`—it only works because the model was constructed with the exact same `GPTConfig` the weights were saved from."
+++

## Explain

Every parameter in a `GPT` model lives somewhere specific: `model.wte.weight`, `model.h[0].attn.q_proj.weight`, and so on—exactly the dotted paths `.named_parameters()` reports, from nn-module. `state_dict()` collects every one of those into a single ordered dictionary, `{name: tensor}`, with nothing else in it: no architecture, no `n_layer` or `n_embd`, just the numbers. It's the entire *learned* content of a model, separated from the *code* that computes with it.

That separation is exactly what makes saving and loading work. `save_weights` (in the reference file) reads `model.state_dict()`, converts every tensor to a plain float32 numpy array, and writes them to a `.npz` archive—deliberately *not* using `torch.save`, since the same file needs to be readable in the browser's numpy-based runtime, with no torch involved at all. `load_weights` does the reverse: read the arrays back, wrap each as a tensor, and call `model.load_state_dict(state)`. This only works if `model` was already constructed with a `GPTConfig` matching the one the weights came from—`load_state_dict` copies values into existing parameter tensors by name and shape; it can't build a bigger or smaller model to fit, and a shape mismatch on any key fails loudly.

One detail is easy to miss: weight tying (from step 7) means `model.wte.weight` and `model.lm_head.weight` are the *same* tensor in memory, assigned to two attributes. `.parameters()` already knows to deduplicate this and counts it once—that's how `num_params()` gets the right total. `.state_dict()` does *not* deduplicate: it's a plain name-to-tensor mapping, so both `"wte.weight"` and `"lm_head.weight"` show up as separate keys, both pointing at identical values. Loading such a state dict back still preserves the tying automatically, since `load_state_dict` copies values *into* the existing tensors rather than replacing them—the two attributes stay pointed at the same storage they always were.

## Math

**What it contains.** For a module with named parameters $p_1, \dots, p_n$ at dotted paths $\text{name}_1, \dots, \text{name}_n$ (some names possibly aliasing the same underlying tensor, as with tied weights):

$$\texttt{state\_dict()} = \{\, \text{name}_i \mapsto p_i \;:\; i = 1, \dots, n \,\}$$

**Round-trip.** For a model $M$ built from config $c$, and a second model $M'$ built from the *same* config $c$:

$$M'.\texttt{load\_state\_dict}(M.\texttt{state\_dict}()) \implies M'(x) = M(x) \text{ for every input } x$$

Two independently constructed models, loaded from the same saved weights, compute the identical function—unlike two freshly *initialized* models, whose random weights (and therefore outputs) differ every time.

**Shapes.** The bundled model's config (`block_size=128, vocab_size=512, n_layer=4, n_head=4, n_embd=128`) fixes every entry's shape: `wte.weight` and `lm_head.weight` are both $(V, C) = (512, 128)$—identical shapes, since they're the identical tensor—`h.0.ln_1.weight` is $(C,) = (128,)$, and `h.0.attn.q_proj.weight` is $(C, C) = (128, 128)$, exactly as pictured above.

## Try it

```python
import gpt2_reference as ref
config = ref.GPTConfig(block_size=8, vocab_size=16, n_layer=1, n_head=1, n_embd=8)
m1, m2 = ref.GPT(config), ref.GPT(config)
sd1, sd2 = m1.state_dict(), m2.state_dict()
print("independently initialized, same weights?", torch.equal(sd1["wte.weight"], sd2["wte.weight"]))
print("tied within one model?", torch.equal(sd1["wte.weight"], sd1["lm_head.weight"]))
m2.load_state_dict(sd1)
print("after load_state_dict, same weights?", torch.equal(m1.state_dict()["wte.weight"], m2.state_dict()["wte.weight"]))
```

## Exercises

### load-bundled-model
Build a `GPT` with the bundled model's config, and load its saved weights from `tiny-gpt2.npz` using the reference file's loader.

```python
import gpt2_reference as ref

# NOTE: the app mounts the bundled model directory at /learn/model.

def load_bundled_model():
    ...  # your code
```
```python solution
import gpt2_reference as ref


def load_bundled_model():
    config = ref.GPTConfig(block_size=128, vocab_size=512, n_layer=4, n_head=4, n_embd=128, dropout=0.1)
    model = ref.GPT(config)
    ref.load_weights(model, MODEL_DIR + "/tiny-gpt2.npz")
    return model
```
```python test
import gpt2_reference as ref

model = load_bundled_model()

# Matches the bundled model's real parameter count from config.json.
assert model.num_params() == 875264

# Tied weights: state_dict has two separate keys pointing at the SAME tensor.
sd = model.state_dict()
assert torch.equal(sd["wte.weight"], sd["lm_head.weight"])

# The loaded model runs on real input and produces the right output shape.
x = torch.zeros(1, 4, dtype=torch.long)
logits, _ = model(x)
assert logits.shape == (1, 4, 512)

# Edge case: loading is deterministic, unlike random init—a second, independently
# built model loaded from the same file ends up with IDENTICAL weights.
model2 = ref.GPT(ref.GPTConfig(block_size=128, vocab_size=512, n_layer=4, n_head=4, n_embd=128, dropout=0.1))
ref.load_weights(model2, MODEL_DIR + "/tiny-gpt2.npz")
assert torch.equal(model.state_dict()["wte.weight"], model2.state_dict()["wte.weight"])
```
