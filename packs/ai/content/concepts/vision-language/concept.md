+++
slug = "vision-language"
tier = "core"
review = "checked"
code = ["vision-language"]

why = "This is how chat models see a photo: the picture becomes word-like vectors in front of the text."
key_points = ["A vision encoder turns each image patch into a vector", "A projector resizes those vectors to the language model's width", "They are placed before the text tokens and attended like words"]

[pretest]
question = "Does the language model need new attention code to read images?"
answer = "No: image vectors are just more positions in the sequence."

[mistake]
wrong = "The model first describes the image in words, then reads that description."
right = "No caption is written: 576 patch vectors go straight into the sequence, and attention reads them like word embeddings."

[paper]
title = "Visual Instruction Tuning"
authors = ["Haotian Liu", "Chunyuan Li", "Qingyang Wu", "Yong Jae Lee"]
venue = "NeurIPS 2023"
year = 2023
arxiv = "2304.08485"
doi = ""
url = ""

[viz]
primitive = "shape"
[viz.params]
tensors = [{ name = "image patch vectors", shape = [576, 1024], dims = ["N", "vision width"] }, { name = "after the projector", shape = [576, 4096], dims = ["N", "C"] }, { name = "prompt embeddings", shape = [20, 4096], dims = ["T", "C"] }, { name = "sequence the model reads", shape = [596, 4096], dims = ["N + T", "C"] }]

[[cards]]
id = "predict-language-model-inside-vision"
type = "predict"
front = "Does the language model inside a vision-language model need new attention code for images?"
back = "No: image vectors are just more positions in the sequence."

[[cards]]
id = "predict-image-gives-576-tokens"
type = "predict"
front = "An image gives 576 tokens and the prompt 20. How many positions does the language model read?"
back = "596."

[[cards]]
id = "name-projector-vision-language-model"
type = "name"
front = "What is the projector in a vision-language model?"
back = "A linear layer mapping vision vectors to the language model's embedding width."

[[explainers]]
title = "Understanding Multimodal LLMs"
by = "Sebastian Raschka"
url = "https://magazine.sebastianraschka.com/p/understanding-multimodal-llms"
kind = "article"
note = "Diagrams contrast image tokens in the sequence (LLaVA) with cross-attention (Flamingo, Llama 3.2)."

[[explainers]]
title = "Vision Language Models Explained"
by = "Hugging Face (Merve Noyan, Edward Beeching)"
url = "https://huggingface.co/blog/vlms"
kind = "article"
note = "Practical overview: projector designs, training stages, and choosing and running open VLMs."

[[explainers]]
title = "LLaVA: Large Language and Vision Assistant"
by = "Haotian Liu et al."
url = "https://llava-vl.github.io/"
kind = "docs"
note = "Official project page with the vision encoder → projector → LLM diagram and demos."
+++

## In one sentence
A vision-language model turns an image's patches into vectors and places them before the text, so a language model reads the picture like words.

## Picture it
Handing a translator a photo already described in their own language, one phrase per region. Breaks down where: the "phrases" are vectors no human could read, and small details can be lost.

## How it works
A vision encoder, often CLIP's, turns each patch into a vector. A projector, one or two linear layers, maps those vectors to the width of the language model's embeddings. They go in front of the prompt's token embeddings:

```python
image_tokens = self.projector(self.vision(image))   # (N, C): patches as "words"
text_tokens = self.wte(text_ids)                    # (T, C): ordinary words
return torch.cat([image_tokens, text_tokens], dim=0)  # (N + T, C): image first
```

The model then generates the answer autoregressively as usual, attending to image tokens like earlier words. LLaVA (Large Language and Vision Assistant) first trained only the projector, then fine-tuned on image conversations. Flamingo and others keep the image out of the sequence and let the text look it up through extra attention layers (cross-attention, a later page): a shorter sequence, more layers.

## Worked example
A 336 × 336 image in 14 × 14 patches: 336 / 14 = 24 per side, 24 × 24 = 576 image tokens.
The prompt: 20 text tokens.
The language model reads 576 + 20 = 596 positions: the picture fills most of them.

```python check
import multimodal as mm
assert 336 // 14 == 24 and 24 * 24 == 576 and 576 + 20 == 596
vlm = mm.TinyVLM(P=14, n_patches=576, d_vision=4, n_embd=4, vocab_size=10)
assert tuple(vlm(torch.zeros(336, 336, 3), torch.zeros(20, dtype=torch.long)).shape) == (596, 4)
```

## The name
- **projector**: just a linear layer that changes vector width; nothing optical.
- **multimodal**: handling more than one kind of input, such as text plus images.

## Try it
```python
import multimodal as mm
torch.manual_seed(0)
vlm = mm.TinyVLM()                       # random weights: shapes only
image = torch.randn(4, 4, 3)             # 4 patches of 2 x 2
text = torch.tensor([5, 6, 7])           # 3 text token ids
print(vlm(image, text).shape)            # (4 + 3, 8)
# Change: mm.TinyVLM(n_patches=9) with a (6, 6, 3) image. Predict the shape.
```

## Break it
- Feed a (6, 6, 3) image to the default `TinyVLM`: predict the error, given its position table has only 4 rows.
