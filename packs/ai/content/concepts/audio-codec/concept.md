+++
slug = "audio-codec"
tier = "core"
review = "checked"
code = ["audio-codec"]

why = "Speaking and music models predict sound as tokens; a neural codec is what turns sound into tokens."
key_points = ["An encoder turns each short slice of sound into a latent", "Quantize it, then quantize the leftover with finer codebooks", "Each moment becomes a small stack of token ids"]

[pretest]
question = "Add more quantization levels. What happens to the error of the rebuilt sound?"
answer = "It shrinks: each level corrects what the earlier ones missed."

[mistake]
wrong = "Each codebook level covers a different part of the sound, like its own pitch band."
right = "Each level quantizes the whole leftover of the level before: 0.8 becomes 1, then −0.25 fixes the −0.2 left over. Coarse to fine."

[paper]
title = "SoundStream: An End-to-End Neural Audio Codec"
authors = ["Neil Zeghidour", "Alejandro Luebs", "Ahmed Omran", "Jan Skoglund", "Marco Tagliasacchi"]
venue = "IEEE/ACM Transactions on Audio, Speech, and Language Processing 2022"
year = 2021
arxiv = "2107.03312"
doi = ""
url = ""

[viz]
bespoke = "codebook"
[viz.params]
mode = "residual"
value = 0.8

[[cards]]
id = "predict-residual-quantization-gets-more"
type = "predict"
front = "Residual quantization gets more levels. What happens to the reconstruction error?"
back = "It shrinks with each level, since each quantizes the previous leftover."

[[cards]]
id = "predict-75-frames-per-second"
type = "predict"
front = "75 frames per second, 8 levels, 1,024 entries each (10 bits). How many bits per second?"
back = "6,000 bits per second."

[[cards]]
id = "name-residual-residual-quantization"
type = "name"
front = "What is the \"residual\" in residual quantization?"
back = "The leftover that the earlier levels haven't captured yet."

[[explainers]]
title = "Neural audio codecs: how to get audio into LLMs"
by = "Václav Volhejn (Kyutai)"
url = "https://kyutai.org/codec-explainer/"
kind = "interactive"
note = "Builds VQ then RVQ with animations; lets you hear the same clip at 4, 8, 16, 32 levels."

[[explainers]]
title = "SoundStream: An End-to-End Neural Audio Codec"
by = "Google Research blog"
url = "https://research.google/blog/soundstream-an-end-to-end-neural-audio-codec/"
kind = "article"
note = "Plain-language RVQ, with arithmetic showing why stacked small codebooks beat one billion-entry codebook."
+++

## In one sentence
A neural audio codec turns sound into a few tokens per moment using residual quantization: quantize, then quantize what's left over, several times.

## Picture it
Paying an exact amount in coins: the biggest coin that fits, then the biggest for what's left, down to pennies. Breaks down where: these coins, the codebooks, are learned for sound, and a few levels still lose some detail.

## How it works
An encoder turns each short slice of sound, say 1/75 of a second, into a latent vector. Residual vector quantization (RVQ) then runs a stack of codebooks, starting with leftover = the latent and approx = 0:

```python
for codebook in codebooks:              # coarse first, then finer and finer
    level_ids, entries = quantize(leftover, codebook)
    approx = approx + entries           # add this level's correction
    leftover = leftover - entries       # what is still missing
```

Each moment becomes a small stack of token ids, one per level. The decoder sums the chosen entries and rebuilds the sound wave. Fewer levels means fewer bits and rougher sound.

## Worked example
Latent 0.8. Level 1 codebook {−1, 0, 1}: nearest 1, leftover −0.2.
Level 2 codebook {−0.25, 0, 0.25}: nearest −0.25, leftover 0.05.
Sum so far: 1 − 0.25 = 0.75. The error went 0.2 → 0.05: four times smaller.
A real codec: 75 frames per second × 8 levels × 10 bits per id (enough to name 1,024 entries) = 6,000 bits per second, or 6 kbps (kilobits per second).
Raw sound, one 16-bit number per sample at 24,000 samples per second: 384,000 bits per second, 64 times more.

```python check
import multimodal as mm
ids, approx = mm.residual_quantize(torch.tensor([[0.8]]), mm.toy_codebooks(2))
assert ids.view(-1).tolist() == [2, 0] and abs(approx.item() - 0.75) < 1e-6
_, one = mm.residual_quantize(torch.tensor([[0.8]]), mm.toy_codebooks(1))
assert abs(one.item() - 1.0) < 1e-6
assert 2 ** 10 == 1024 and 75 * 8 * 10 == 6000 and 16 * 24000 == 384000 and 384000 // 6000 == 64
```

## The name
- **codec**: coder–decoder, the word for any audio or video compression format; here both halves are neural networks.
- **residual**: the leftover still to be explained; unrelated to the residual connection.

## Try it
```python
import multimodal as mm
x = torch.tensor([[0.8]])
for levels in (1, 2, 3):
    ids, approx = mm.residual_quantize(x, mm.toy_codebooks(levels))
    print(levels, "levels: ids", ids.view(-1).tolist(), "-> approx", round(approx.item(), 4))
# Change: quantize 0.3. Predict the level-1 id.
```

## Break it
- Give every level the same coarse codebook, `[mm.toy_codebooks(1)[0]] * 3`: predict what levels 2 and 3 add.
