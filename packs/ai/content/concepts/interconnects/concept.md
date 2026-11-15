+++
slug = "interconnects"
tier = "core"
review = "checked"
code = ["interconnects"]

why = "Sending GPT-2 small's 248 MB of bf16 gradients takes 0.28 ms over NVLink, 3.9 ms over PCIe."
key_points = ["Inside a server or rack, NVLink and NVSwitch join GPUs directly", "Between racks, InfiniBand or Ethernet links are about ten times slower", "Training stalls whenever GPUs wait for each other's data"]

[pretest]
question = "A network link is sold as 400 Gb/s. How many gigabytes per second is that?"
answer = "50 GB/s: 8 bits make a byte."

[mistake]
wrong = "Any GPU can talk to any other GPU at the same speed."
right = "It depends on the path: 900 GB/s each way over NVLink inside a rack, 50–100 GB/s over the network between racks."

[source]
title = "NVLink and NVLink Switch"
by = "NVIDIA"
url = "https://www.nvidia.com/en-us/data-center/nvlink/"
year = 2026

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "g0", label = "GPU 0" },
  { id = "nvs", label = "NVSwitch (in the rack)" },
  { id = "g1", label = "GPU 1 … GPU 71" },
  { id = "nic", label = "network card" },
  { id = "ib", label = "InfiniBand switch" },
  { id = "far", label = "GPU in another rack" },
]
edges = [
  { from = "g0", to = "nvs", op = "NVLink 5: 900 GB/s each way" },
  { from = "nvs", to = "g1", op = "NVLink 5: 900 GB/s" },
  { from = "g0", to = "nic", op = "PCIe" },
  { from = "nic", to = "ib", op = "800 Gb/s = 100 GB/s" },
  { from = "ib", to = "far", op = "100 GB/s" },
]

[[cards]]
id = "predict-infiniband-xdr-port-runs"
type = "predict"
front = "An InfiniBand XDR port runs at 800 Gb/s. How many GB/s is that?"
back = "100 GB/s: divide bits by 8."

[[cards]]
id = "name-nvswitch-chip"
type = "name"
front = "What does an NVSwitch chip do?"
back = "Lets every GPU reach every other GPU at full NVLink speed."

[[cards]]
id = "why-can-slow-links-between"
type = "why"
front = "Why can slow links between GPUs slow down training?"
back = "Every step swaps gradients; tensor cores sit idle until the bytes arrive."

[[explainers]]
title = "NVIDIA NVLink and NVIDIA NVSwitch Supercharge Large Language Model Inference"
by = "NVIDIA Technical Blog"
url = "https://developer.nvidia.com/blog/nvidia-nvlink-and-nvidia-nvswitch-supercharge-large-language-model-inference/"
kind = "article"
note = "Diagrams of GPUs talking through NVSwitch versus point-to-point links, and why it matters."

[[explainers]]
title = "NVIDIA GB200 NVL72 Delivers Trillion-Parameter LLM Training and Real-Time Inference"
by = "NVIDIA Technical Blog"
url = "https://developer.nvidia.com/blog/nvidia-gb200-nvl72-delivers-trillion-parameter-llm-training-and-real-time-inference/"
kind = "article"
note = "Tours the 72-GPU NVLink rack: superchips, NVLink switch trays and the 130 TB/s fabric."
+++

## In one sentence
Interconnects are the wires between GPUs: fast NVLink inside a server or rack, slower network links between racks.

## Picture it
GPUs in one rack are colleagues down the hall, trading papers in seconds; other racks are offices abroad, reached by post. Breaks down where: every GPU has its own "post office", a network card.

## How it works
Inside a server, GPUs can talk over PCIe (Peripheral Component Interconnect Express), the standard expansion slot: Gen5 gives 64 GB/s each way. NVLink is Nvidia's direct GPU-to-GPU link: 900 GB/s each way per Blackwell GPU. NVSwitch chips let every GPU reach every other at that speed; a GB200 NVL72 rack joins 72 GPUs this way.

Between racks, each GPU has a network card: InfiniBand at 400 or 800 Gb/s (gigabits: divide by 8 for GB/s), or Ethernet with RoCE (RDMA over Converged Ethernet, where RDMA, remote direct memory access, copies straight between machines' memories).

Training swaps gradients every step; while bytes crawl over the slowest link, tensor cores wait.

## Worked example
GPT-2 small's gradients in bf16: 124M × 2 bytes = 248 MB = 0.248 GB.
NVLink 5 (900 GB/s each way): 0.248 ÷ 900 ≈ 0.28 ms.
PCIe Gen5 (64 GB/s): ≈ 3.9 ms. InfiniBand 400 Gb/s = 50 GB/s: ≈ 5.0 ms.
In 5 ms an H100 could do about 1,000 of the MLP's 4.9 µs multiplies.

```python check
import gpu_speed as gs
t = gs.link_times(124e6 * 2)
assert 124e6 * 2 / 1e9 == 0.248 and round(t["NVLink 5 (Blackwell)"], 2) == 0.28
assert round(t["PCIe Gen5 x16"], 1) == 3.9 and 400 / 8 == 50 and round(t["InfiniBand NDR (400 Gb/s)"], 1) == 5.0
assert round(5 / 0.0049) == 1020 and round(gs.matmul_ms(1024, 768, 3072, 0.989) * 1e3, 1) == 4.9
```

## The name
- **NVLink**: a product name (Nvidia link), not an abbreviation.
- **Gb/s vs GB/s**: b is bits, B is bytes.

## Try it
```python
import gpu_speed as gs   # published link speeds; plain arithmetic stands in for the wires
grads = 124e6 * 2                        # GPT-2 small's gradients in bf16, in bytes
for link, ms in gs.link_times(grads).items():
    print(f"{link:>28}: {ms:6.2f} ms")
print("400 Gb/s is", 400 / 8, "GB/s")    # network speeds are sold in bits
# Change: a 7B-parameter model in bf16. Predict the InfiniBand NDR time.
```

## Break it
- Treat NVLink 5's both-ways 1.8 TB/s as one way (1,800 GB/s): predict how far off the NVLink time comes out.
