+++
slug = "mixed-precision"
tier = "core"
review = "checked"
code = ["mixed-precision"]

why = "16-bit math runs tensor cores at full speed; 32-bit copies keep GPT-2's tiny weight updates from vanishing."
key_points = ["Do the forward and backward passes in bf16 or fp16", "Keep fp32 master weights and Adam's two averages", "fp16 needs loss scaling so small gradients don't round to zero"]

[pretest]
question = "In bf16, what is 1.0 + 0.0001?"
answer = "1.0: the change is smaller than half a step, so it vanishes."

[mistake]
wrong = "Mixed precision halves training memory, because everything is stored in 16 bits."
right = "Only the working weights and gradients are 16-bit; fp32 master weights and Adam's averages keep it at 16 bytes per parameter."

[paper]
title = "Mixed Precision Training"
authors = ["Paulius Micikevicius", "Sharan Narang", "Jonah Alben", "Gregory Diamos", "Erich Elsen", "et al."]
venue = "ICLR 2018"
year = 2017
arxiv = "1710.03740"
doi = ""
url = ""

[viz]
primitive = "distribution"
[viz.params]
labels = ["16-bit weights (2 bytes)", "16-bit gradients (2)", "fp32 master weights (4)", "Adam first average, fp32 (4)", "Adam second average, fp32 (4)"]
probs = [0.125, 0.125, 0.25, 0.25, 0.25]

[[cards]]
id = "predict-bf16-weight-1-0"
type = "predict"
front = "A bf16 weight of 1.0 gets +0.0001 a hundred times. What is it afterwards?"
back = "Still 1.0: each tiny update rounds away. An fp32 copy reaches about 1.01."

[[cards]]
id = "why-fp16-training-need-loss"
type = "why"
front = "Why does fp16 training need loss scaling, but bf16 training usually doesn't?"
back = "fp16's small range rounds tiny gradients to 0; bf16 has fp32's range."

[[cards]]
id = "name-mixed-precision-training-master"
type = "name"
front = "In mixed-precision training, what are the \"master weights\"?"
back = "The fp32 copy of the weights that the optimizer actually updates."

[[explainers]]
title = "Train With Mixed Precision"
by = "NVIDIA"
url = "https://docs.nvidia.com/deeplearning/performance/mixed-precision-training/index.html"
kind = "docs"
note = "The recipe step by step, with a clear histogram of gradients falling below fp16's range."

[[explainers]]
title = "What Every User Should Know About Mixed Precision Training in PyTorch"
by = "PyTorch blog"
url = "https://pytorch.org/blog/what-every-user-should-know-about-mixed-precision-training-in-pytorch/"
kind = "article"
note = "When to use fp16 versus bf16, and measured speed-ups from autocast."
+++

## In one sentence
Mixed-precision training does the heavy math in 16 bits for speed and keeps a 32-bit copy of the weights so small updates still count.

## Picture it
A carpenter cuts with a fast, rough saw but records every measurement to the millimetre. Breaks down where: the precise records take more memory than the rough cuts save.

## How it works
The forward and backward passes run in bf16 or fp16, where tensor cores are fastest. The optimizer updates an fp32 "master" copy of the weights and keeps Adam's two averages in fp32.

Why? Near 1.0, bf16's steps are 1/128 apart, so an update of 0.0001 rounds away every time. In fp32 it adds up.

fp16 also has a small range: gradients below about 3 × 10^−8 become 0 (underflow). Loss scaling multiplies the loss by, say, 65,536, which scales every gradient into range, then divides them back in fp32. bf16 has fp32's range, so rarely needs it.

## Worked example
Per parameter: 2 bytes (16-bit weights) + 2 (16-bit gradients) + 4 (fp32 master) + 4 + 4 (Adam's averages) = 16 bytes.
GPT-2 small: 124M × 16 = 1,984 MB, about 2 GB, before activations.
bf16 near 1.0: steps of 1/128 ≈ 0.0078. 1.0 + 0.0001 rounds back to 1.0; after 100 such updates, the fp32 master is about 1.01.
fp16: a gradient of 1e−8 (0.00000001) becomes 0. Times 65,536 it is about 0.00066, which fp16 holds; divided back in fp32: about 1e−8 again.

```python check
import gpu_speed as gs
assert sum(gs.adam_bytes_per_param().values()) == 2 + 2 + 4 + 4 + 4 == 16
assert 124e6 * 16 / 1e6 == 1984 and round(gs.training_memory_gb(124e6), 2) == 1.98
assert round(1 / 128, 4) == 0.0078 and gs.round_to(1.0 + 1e-4, "bf16") == 1.0 == gs.repeated_update(1.0, 1e-4, 100, "bf16")
assert round(gs.repeated_update(1.0, 1e-4, 100, "fp32"), 2) == 1.01
plain, scaled = gs.scaled_gradient(1e-8, 65536)
assert plain == 0.0 and round(1e-8 * 65536, 5) == 0.00066 and abs(scaled - 1e-8) < 1e-11
```

## The name
- **mixed precision**: two formats in one training run, not an average of them.
- **master weights**: the fp32 copy the optimizer updates; the 16-bit copy is remade from it.

## Real code
From PyTorch's AMP (automatic mixed precision) examples, as of PyTorch 2.14. The model's own weights stay fp32 and act as the master copy. For bf16, pass `dtype=torch.bfloat16`; the scaler is then usually left out.

```python
model = Net().cuda()
optimizer = torch.optim.AdamW(model.parameters(), lr=3e-4)
scaler = torch.amp.GradScaler("cuda")              # loss scaling for fp16

for input, target in data:
    optimizer.zero_grad()
    with torch.autocast(device_type="cuda", dtype=torch.float16):
        output = model(input)                      # matrix multiplies run in fp16
        loss = loss_fn(output, target)
    scaler.scale(loss).backward()                  # scaled loss, so scaled gradients
    scaler.step(optimizer)                         # unscale; skip the step if inf or NaN
    scaler.update()                                # adjust the scale for next time
```

## Try it
```python
import gpu_speed as gs   # a plain-Python stand-in for 16-bit hardware
print(gs.adam_bytes_per_param(), "=", sum(gs.adam_bytes_per_param().values()), "bytes")
print("GPT-2 small:", gs.training_memory_gb(124e6), "GB")
for fmt in ("bf16", "fp16", "fp32"):
    print(fmt, "weight after 100 x (+0.0001):", gs.repeated_update(1.0, 1e-4, 100, fmt))
for scale in (1, 1024, 65536):
    print("scale", scale, "-> gradient 1e-8 comes back as", gs.scaled_gradient(1e-8, scale)[1])
# Change: an update of 0.01 instead of 0.0001. Predict the bf16 weight.
```

## Break it
- Use scale `2 ** 40`: predict what `gs.round_to(1e-3 * 2 ** 40, "fp16")` gives, and why the scaler then skips that step.
