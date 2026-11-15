+++
slug = "text-to-speech"
tier = "core"
review = "checked"
code = ["text-to-speech"]

why = "Modern voice assistants speak by predicting sound tokens like words, copying the voice from a short sample."
key_points = ["The prompt is the text plus codec tokens of a voice sample", "The model predicts new audio tokens one at a time", "The codec's decoder turns the tokens back into sound"]

[pretest]
question = "Why does a three-second voice sample in the prompt make the output sound like that voice?"
answer = "The model continues the sequence, and a voice stays consistent within one."

[mistake]
wrong = "Text-to-speech stitches together recordings of each word."
right = "It predicts codec tokens one at a time, 75 per second. Nothing is stored per word, so it can say words that voice never recorded."

[paper]
title = "Neural Codec Language Models are Zero-Shot Text to Speech Synthesizers"
authors = ["Chengyi Wang", "Sanyuan Chen", "Yu Wu", "Ziqiang Zhang", "Long Zhou", "et al."]
venue = "arXiv preprint"
year = 2023
arxiv = "2301.02111"
doi = ""
url = ""

[viz]
primitive = "tokens"
[viz.params]
mode = "generate"
tokens = ["text: 2", "text: 1", "text: 0", "voice sample: B0", "→ B2", "→ B1", "→ B0"]

[[cards]]
id = "order-order-codec-token-text"
type = "order"
front = "In what order does codec-token text-to-speech make sound?"
items = ["text tokens, then a short voice sample's codec tokens", "predict audio tokens one at a time", "the codec's decoder turns them into sound"]
back = "Text + voice-sample tokens → new audio tokens → codec decoder → sound."

[[cards]]
id = "predict-3-second-voice-prompt"
type = "predict"
front = "A 3-second voice prompt at 75 codec frames per second: how many first-level tokens?"
back = "225."

[[cards]]
id = "name-zero-shot-mean-zero"
type = "name"
front = "What does \"zero-shot\" mean in zero-shot text-to-speech?"
back = "A new voice works from the prompt alone, without any retraining."

[[explainers]]
title = "AudioLM: a Language Modeling Approach to Audio Generation"
by = "Google Research blog"
url = "https://research.google/blog/audiolm-a-language-modeling-approach-to-audio-generation/"
kind = "article"
note = "Audio demos of prompt continuation keeping the speaker's voice; separates semantic tokens from acoustic codec tokens."

[[explainers]]
title = "Pre-trained models for text-to-speech"
by = "Hugging Face Audio Course"
url = "https://huggingface.co/learn/audio-course/chapter6/pre-trained_models"
kind = "course"
note = "Runs Bark, which predicts EnCodec codebook tokens; voice presets show a prompt choosing the voice."
+++

## In one sentence
Modern text-to-speech (TTS) predicts audio-codec tokens one at a time, like a language model, and a short voice sample in the prompt sets the voice.

## Picture it
An impressionist who hears three seconds of someone, then reads your script in their voice. Breaks down where: it copies the recording's room and microphone too, and can be misused to fake a real person.

## How it works
The prompt is the text's tokens followed by the codec tokens of a 3-second recording. The model continues the sequence autoregressively. The text fixes what is said; the sample's tokens fix how it sounds, since a voice stays the same within a recording: the voice carries over, not the sample's words. Our toy swaps the transformer for counts: which audio token most often followed this audio token and text symbol:

```python
audio = list(voice_prompt)                  # a short sample of the voice
for symbol in text:
    counts = table[audio[-1], symbol]       # what followed, in the examples
    audio.append(counts.argmax().item())    # the likeliest next audio token
```

The codec's decoder turns the tokens into sound. VALL-E, the paper above, makes the first codebook level this way, then each frame's finer levels at once.

## Worked example
A 3-second voice prompt at 75 codec frames per second: 3 × 75 = 225 frames.
With 8 codebook levels that's 225 × 8 = 1,800 tokens describing the voice.
10 seconds of new speech: 750 first-level tokens, generated one at a time.

```python check
assert 3 * 75 == 225 and 225 * 8 == 1800 and 10 * 75 == 750
import multimodal as mm
table = mm.count_tts_table(mm.toy_tts_examples())
assert mm.tts_generate(table, [2, 1, 0], [3]) == [5, 4, 3]
```

## The name
- **zero-shot**: works for a new voice with no extra training, from the prompt alone.
- **voice cloning**: the same trick, named for its ethical risk.

## Try it
```python
import multimodal as mm
table = mm.count_tts_table(mm.toy_tts_examples())   # next-token counts: (6, 3, 6)
text = [2, 1, 0]                                     # three sounds to say
print("voice A:", mm.tts_generate(table, text, voice_prompt=[0]))   # tokens 0-2 = voice A
print("voice B:", mm.tts_generate(table, text, voice_prompt=[3]))   # tokens 3-5 = voice B
# Change: text [0, 0, 2]. Predict voice B's tokens.
```

## Break it
- Pass `voice_prompt=[]`: predict the error, and why a real model with no voice sample just picks some voice.
