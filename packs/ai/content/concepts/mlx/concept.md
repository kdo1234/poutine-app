+++
slug = "mlx"
tier = "core"
review = "draft"
code = ["mlx"]

why = "Many local LLMs on Macs and iPads run through MLX; its laziness changes how you time and debug code."
key_points = ["Ops are recorded; mx.eval, print or .item() computes them", "Arrays live in unified memory: each op picks CPU or GPU", "grad, vmap and compile transform functions; mlx-lm runs LLMs"]

[pretest]
question = "In MLX you write c = a + b, but never print or use c. Is the addition ever computed?"
answer = "No: MLX records it and computes only when a value is needed."

[mistake]
wrong = "MLX computes each line as it runs, like PyTorch."
right = "It records each op and computes at mx.eval, a print or .item(); time a step without eval and you time nothing."

[source]
title = "MLX documentation: Lazy Evaluation"
by = "MLX (Apple machine learning research)"
url = "https://ml-explore.github.io/mlx/build/html/usage/lazy_evaluation.html"
year = 2026

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "x", label = "x = [1, 2, 3] (input)" }, { id = "a", label = "a = x * 2: computed" }, { id = "b", label = "b = a * a: never computed" }, { id = "c", label = "c = a + 1: computed, [3, 5, 7]" }, { id = "eval", label = "evaluate(c)" }]
edges = [{ from = "x", to = "a", op = "* 2" }, { from = "a", to = "b", op = "a * a" }, { from = "a", to = "c", op = "+ 1" }, { from = "c", to = "eval", op = "asked for" }]

[[cards]]
id = "predict-mlx-b-written-but"
type = "predict"
front = "In MLX, b = a * a is written but never printed, saved or evaluated. When does its multiply run?"
back = "Never: lazy evaluation computes only what something asks for."

[[cards]]
id = "name-mlx-s-evaluation-called"
type = "name"
front = "Why is MLX's evaluation called \"lazy\"?"
back = "Ops are recorded when written and run only when a value is needed."

[[cards]]
id = "why-mlx-need-no-device"
type = "why"
front = "Why does MLX need no .to(device) calls, unlike PyTorch on a separate GPU?"
back = "Arrays live in unified memory; each op just picks the CPU or GPU."

[[explainers]]
title = "Get started with MLX for Apple silicon"
by = "Apple (WWDC25)"
url = "https://developer.apple.com/videos/play/wwdc2025/315/"
kind = "video"
note = "Apple's MLX team tours unified memory, lazy evaluation, grad, compile, quantization and MLX Swift."

[[explainers]]
title = "MLX LM"
by = "ml-explore (Apple)"
url = "https://github.com/ml-explore/mlx-lm"
kind = "code"
note = "Load, quantize, chat with and LoRA-fine-tune LLMs on a Mac in a few commands."
+++

## In one sentence
MLX is Apple's open-source array library for Apple silicon: tensor-like arrays in unified memory, computed only when a result is needed.

## Picture it
A waiter writes down each order, but the kitchen cooks a dish only when a diner asks for it, and never cooks unrequested ones. Breaks down where: writing orders costs time too, so huge graphs add overhead.

## How it works
`c = a + b` records a node in a graph; nothing runs until `mx.eval(c)`, a `print` or `.item()`. Outputs nobody asks for never run, and a model built in float32, then loaded with 16-bit weights, never holds the float32 copy.

Arrays have no device: each op picks `stream=mx.gpu` or `mx.cpu`, with no copies. Gradients come from transforming functions: `mx.grad(f)` returns a new function, with no `.backward()`; `vmap` batches a function and `compile` fuses steps into fewer kernels.

As of October 2026: CPU and GPU only (not the Neural Engine), M5's Neural Accelerators used, and a CUDA backend on Linux. mlx-lm loads, quantizes and LoRA-fine-tunes LLMs; MLX Swift runs on iPhone and iPad.

## Worked example
`a = x * 2`, `b = a * a`, `c = a + 1`: three nodes recorded, none run yet.
Evaluating c with x = [1, 2, 3] runs 2 of them, (x*2) then ((x*2)+1), giving [3, 5, 7]; b never runs.
GPT-2 small built eagerly in float32 first holds 124M × 4 bytes = 496 MB.
Built lazily, only the loaded 16-bit weights ever exist: 124M × 2 bytes = 248 MB, half the peak.

```python check
import on_device as od
x = od.leaf("x", [1, 2, 3]); a = x * 2; b = a * a; c = a + 1
assert a.value is None and b.value is None and c.value is None
done = []
assert od.evaluate(c, done) == [3.0, 5.0, 7.0] and done == ["(x*2)", "((x*2)+1)"] and b.value is None
assert od.eager_peak_mb(124e6) == 496 and od.lazy_peak_mb(124e6) == 248 == 496 / 2
```

## The name
- **lazy evaluation**: deferred until needed; "lazy" means later, not slower.
- **eager**: PyTorch's default: each op runs the moment you call it.

## Real code
Real MLX from its quick start and lazy-evaluation docs, then mlx-lm's README (as of October 2026). It needs a Mac, so it isn't run here.

```python
import mlx.core as mx

a = mx.array([1, 2, 3, 4])
b = mx.array([1.0, 2.0, 3.0, 4.0])
c = a + b    # c not yet evaluated
mx.eval(c)  # evaluates c

dfdx = mx.grad(mx.sin)
dfdx(mx.array(mx.pi))
```

```python
from mlx_lm import load, generate

model, tokenizer = load("mlx-community/Mistral-7B-Instruct-v0.3-4bit")

prompt = "Write a story about Einstein"

messages = [{"role": "user", "content": prompt}]
prompt = tokenizer.apply_chat_template(
    messages, add_generation_prompt=True,
)

text = generate(model, tokenizer, prompt=prompt, verbose=True)
```

## Try it
```python
import on_device as od
x = od.leaf("x", [1, 2, 3])
a = x * 2
b = a * a                    # recorded, never asked for
c = a + 1
done = []
print("c =", od.evaluate(c, done), " ran:", done)
print("b computed?", b.value is not None)
print("now b =", od.evaluate(b, done), " ran:", done)
# Change: ask for b first. Predict which ops run, and whether a runs twice.
```

## Break it
- Build `d = c * c` after evaluating c: predict how many new ops evaluating d runs.
