+++
slug = "speech-to-text"
tier = "core"
review = "checked"
code = ["speech-to-text"]

why = "Voice typing and meeting transcripts work this way: listen to the whole clip, then write word by word."
key_points = ["Turn audio into a spectrogram and encode it once", "A decoder writes text tokens one at a time", "Each written token cross-attends to the encoded audio"]

[pretest]
question = "A transcriber writes 20 text tokens. How many times does its audio encoder run?"
answer = "Once; the decoder reuses its output at every step."

[mistake]
wrong = "Each text token lines up with its own slice of audio, one to one."
right = "No: 1,500 audio vectors may become 20 text tokens. Each token cross-attends to all of them and uses the ones it needs."

[paper]
title = "Robust Speech Recognition via Large-Scale Weak Supervision"
authors = ["Alec Radford", "Jong Wook Kim", "Tao Xu", "Greg Brockman", "Christine McLeavey", "Ilya Sutskever"]
venue = "ICML 2023"
year = 2022
arxiv = "2212.04356"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [{ id = "n0", label = "audio samples" }, { id = "n1", label = "log-mel spectrogram (3,000 × 80)" }, { id = "n2", label = "encoder: 1,500 vectors, run once" }, { id = "n3", label = "text tokens so far" }, { id = "n4", label = "decoder + cross-attention" }, { id = "n5", label = "next text token" }]
edges = [{ from = "n0", to = "n1" }, { from = "n1", to = "n2" }, { from = "n2", to = "n4", op = "keys, values" }, { from = "n3", to = "n4", op = "queries" }, { from = "n4", to = "n5" }]

[[cards]]
id = "order-order-speech-text-process"
type = "order"
front = "In what order does speech-to-text process a clip?"
items = ["audio samples", "log-mel spectrogram", "encoder, run once", "decoder writes tokens, cross-attending to the encoder"]
back = "Samples → spectrogram → encoder → decoder with cross-attention."

[[cards]]
id = "predict-speech-text-model-writes"
type = "predict"
front = "A speech-to-text model writes 20 tokens. How many times does its encoder run?"
back = "Once; the decoder reuses its output at every step."

[[cards]]
id = "name-asr-stand"
type = "name"
front = "What does ASR stand for?"
back = "Automatic speech recognition: turning speech into text."

[[explainers]]
title = "Introducing Whisper"
by = "OpenAI"
url = "https://openai.com/index/whisper/"
kind = "article"
note = "One diagram shows log-mel input, encoder, decoder and the special task tokens (language, transcribe, timestamps)."

[[explainers]]
title = "Pre-trained models for automatic speech recognition"
by = "Hugging Face Audio Course"
url = "https://huggingface.co/learn/audio-course/en/chapter5/asr_models"
kind = "course"
note = "Contrasts CTC and encoder-decoder models with a real misspelling example; runs Whisper, including long audio chunking."
+++

## In one sentence
Speech-to-text, or automatic speech recognition (ASR), reads a spectrogram with a transformer encoder; a decoder then writes text tokens that cross-attend to it.

## Picture it
A court stenographer: hears a whole sentence, then types it word by word, glancing back at what was said. Breaks down where: the typist is a language model, so in silence or noise it can "hear" plausible words nobody said.

## How it works
Whisper, OpenAI's model, takes 30 seconds of audio, makes a log-mel spectrogram (mel pitch bands, loudness on a log scale), and runs an encoder (transformer blocks, no mask) over its frames once. A GPT-like decoder starts from special tokens (language, task) and writes BPE tokens one at a time, cross-attending to the encoder at every step:

```python
memory = self.encode(spec)                 # the whole clip, read once
while len(ids) < max_len:
    logits = self.decode_logits(torch.tensor(ids), memory)
    ids.append(logits[-1].argmax().item()) # most likely next text token
```

Models that label each sound frame with a letter (CTC: connectionist temporal classification) spell what they hear, like "CHRISTMAUS". Whisper's decoder is a language model: it writes "Christmas", but can also invent words.

## Worked example
30 seconds of audio, one spectrogram frame every 10 milliseconds: 3,000 frames of 80 mel bands.
The encoder's first layers halve that: 1,500 vectors.
Every generated text token cross-attends to all 1,500.

```python check
frames = 30 * 1000 // 10
assert frames == 3000 and frames // 2 == 1500
import multimodal as mm
model = mm.TinySpeechToText(n_freq=80)
assert tuple(model.encode(torch.zeros(3000, 80)).shape) == (3000, 8)
```

## The name
- **ASR**: the field's older name for the same task.
- **weak supervision**: Whisper learned from 680,000 hours of audio with imperfect internet transcripts, not hand-checked labels.

## Try it
```python
import multimodal as mm
torch.manual_seed(0)
spec = mm.spectrogram(mm.two_tone(), frame=16)         # (4 frames, 9 frequencies)
model = mm.TinySpeechToText(n_freq=9, vocab_size=12)    # random weights: gibberish ids
print("encoder output:", model.encode(spec).shape)      # one vector per frame
print("text ids:", model.transcribe(spec, max_len=6))
# Change: max_len=10. Predict how many times the encoder runs.
```

## Break it
- Transcribe silence, `torch.zeros(4, 9)`: predict whether the decoder still writes tokens, as real models sometimes do.
