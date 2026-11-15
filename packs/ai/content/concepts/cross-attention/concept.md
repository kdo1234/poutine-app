+++
slug = "cross-attention"
tier = "core"
review = "checked"
code = ["cross-attention"]

why = "It lets a text writer look back at a different sequence, like the audio being transcribed."
key_points = ["Queries come from one sequence, keys and values from another", "Each decoder position blends the encoder's values by match", "No causal mask is needed: the encoder's input is complete"]

[pretest]
question = "In cross-attention, which side supplies the queries?"
answer = "The decoder; the encoder supplies keys and values."

[mistake]
wrong = "Cross-attention lets the two sequences read each other both ways."
right = "It's one-way: text tokens ask, sound vectors answer. The output has one row per text token, however long the sound is."

[paper]
title = "Attention Is All You Need"
authors = ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar", "Jakob Uszkoreit", "Llion Jones", "Aidan N. Gomez", "Łukasz Kaiser", "Illia Polosukhin"]
venue = "NeurIPS 2017"
year = 2017
arxiv = "1706.03762"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.7, 0.2, 0.05, 0.05], [0.1, 0.6, 0.2, 0.1], [0.05, 0.1, 0.25, 0.6]]
rowLabels = ["<start>", "hello", "world"]
colLabels = ["sound 1", "sound 2", "sound 3", "sound 4"]
caption = "Hand-made cross-attention weights: each text position (row) reads the encoder's sound vectors (columns). Rows sum to 1; no causal mask."

[[cards]]
id = "shape-cross-attention-3-decoder"
type = "shape"
front = "Cross-attention with 3 decoder tokens and 50 encoder vectors, width 8. What is the output shape?"
back = "(3, 8)"

[[cards]]
id = "name-cross-attention-side-supplies"
type = "name"
front = "In cross-attention, which side supplies the queries?"
back = "The decoder; the encoder supplies the keys and values."

[[cards]]
id = "predict-cross-attention-need-causal"
type = "predict"
front = "Does cross-attention need a causal mask?"
back = "No: the encoder's output is complete before decoding starts."

[[explainers]]
title = "Visualizing A Neural Machine Translation Model (Mechanics of Seq2seq Models With Attention)"
by = "Jay Alammar"
url = "https://jalammar.github.io/visualizing-neural-machine-translation-mechanics-of-seq2seq-models-with-attention/"
kind = "article"
note = "Animations show the decoder scoring every encoder state at each step, plus a translation attention heatmap."

[[explainers]]
title = "The Illustrated Transformer (section: The Decoder Side)"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-transformer/"
kind = "article"
note = "Animated GIFs: encoder output becomes K and V, reused by every decoder step's encoder-decoder attention."

[[explainers]]
title = "Seq2Seq architectures"
by = "Hugging Face Audio Course"
url = "https://huggingface.co/learn/audio-course/chapter3/seq2seq"
kind = "course"
note = "Whisper diagram: decoder's cross-attention reads the audio encoder while its self-attention stays causal."
+++

## In one sentence
Cross-attention is attention where the queries come from one sequence and the keys and values from another, so a decoder can read an encoder's output.

## Picture it
A translator writing a sentence, glancing back at the original for each word they write. Breaks down where: the glance is soft, so every word of the original gets some weight at once.

## How it works
In self-attention one sequence makes its own queries, keys and values. In cross-attention the decoder's tokens make the queries and the encoder's outputs make the keys and values:

```python
q = self.q(x)                              # questions: from the decoder
k, v = self.k(memory), self.v(memory)      # labels and contents: from the encoder
return attention(q, k, v)                  # one answer per decoder token
```

Each decoder position scores every encoder position, softmaxes the scores, and takes that weighted average of their values. No causal mask is needed here: the whole input exists before writing starts. The decoder's own self-attention keeps its mask. An encoder–decoder transformer puts a cross-attention layer in every decoder block. The encoder's keys and values are computed once and reused at every decoder step, like a KV cache.

## Worked example
One query (1, 0). Two encoder keys, (1, 0) and (0, 1), with values 10 and 20.
Scores 1 and 0, divided by √2 (width 2): 0.71 and 0.
Softmax: 0.67 and 0.33.
Output: 0.67 × 10 + 0.33 × 20 = 13.3, mostly the first value.

```python check
import math, multimodal as mm
w = torch.softmax(torch.tensor([1.0, 0.0]) / math.sqrt(2), dim=-1)
assert [round(v, 2) for v in w.tolist()] == [0.67, 0.33]
out = mm.attention(torch.tensor([[1.0, 0.0]]), torch.tensor([[1.0, 0.0], [0.0, 1.0]]), torch.tensor([[10.0], [20.0]]))
assert round(out.item(), 1) == 13.3
```

## The name
- **cross**: across two sequences, versus self-attention within one.
- **encoder / decoder**: the encoder reads the whole input at once; the decoder writes output token by token.

## Try it
```python
import multimodal as mm
torch.manual_seed(0)
cross = mm.CrossAttention(8)
text = torch.randn(3, 8)           # 3 decoder tokens: the queries
sound = torch.randn(5, 8)          # 5 encoder vectors: keys and values
print(cross(text, sound).shape)    # one answer per text token
print(torch.allclose(cross(text, sound), cross(text, sound + 1)))   # does it read the sound?
# Change: 50 encoder vectors. Predict the output shape.
```

## Break it
- Swap the arguments, `cross(sound, text)`: predict the output shape, and who is asking the questions now.
