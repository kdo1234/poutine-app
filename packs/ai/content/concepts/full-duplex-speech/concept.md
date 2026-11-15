+++
slug = "full-duplex-speech"
tier = "core"
review = "checked"
code = ["full-duplex-speech"]

why = "Voice assistants you can interrupt mid-sentence work like this: they listen and speak at the same time."
key_points = ["Your audio and the model's audio are separate token streams", "Each 80 ms frame it predicts its text, then its audio", "It reads your stream while talking, so it can stop"]

[pretest]
question = "A turn-based voice assistant is talking and you interrupt it. Why does it keep talking?"
answer = "It doesn't listen while it speaks; it waits for its turn."

[mistake]
wrong = "A full-duplex model is speech-to-text, a chatbot and text-to-speech, chained very fast."
right = "It's one model predicting all streams every 80 ms frame. Your audio keeps coming in while it talks, so nobody takes turns."

[paper]
title = "Moshi: a speech-text foundation model for real-time dialogue"
authors = ["Alexandre Défossez", "Laurent Mazaré", "Manu Orsini", "Amélie Royer", "Patrick Pérez", "Hervé Jégou", "Edouard Grave", "Neil Zeghidour"]
venue = "arXiv preprint (Kyutai technical report)"
year = 2024
arxiv = "2410.00037"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0, 0, 1, 2, 3, 0, 0, 4, 5, 0], [0, 0, 11, 12, 13, 0, 0, 14, 15, 0], [7, 7, 0, 0, 0, 7, 7, 0, 0, 0]]
rowLabels = ["its text", "its audio", "your audio"]
colLabels = ["0", "80", "160", "240", "320", "400", "480", "560", "640", "720"]
caption = "The toy's three streams, one column per 80 ms frame (start time in ms); 0 = silence or no new word. You talk, it answers, you cut in at 400 ms, it goes quiet, then finishes."

[[cards]]
id = "predict-mid-reply-start-talking"
type = "predict"
front = "Mid-reply, you start talking. What does a turn-based assistant do, and what does a full-duplex one do?"
back = "Turn-based talks over you; full-duplex hears you and goes quiet."

[[cards]]
id = "shape-duplex-generate-hears-10"
type = "shape"
front = "`duplex_generate` hears 10 frames of your audio. What shape does it return?"
back = "(3, 10): its text, its audio and your audio, one column per frame."

[[cards]]
id = "name-moshi-s-inner-monologue"
type = "name"
front = "What is Moshi's \"inner monologue\"?"
back = "Its own words as text tokens, predicted just before the audio that says them."

[[explainers]]
title = "Moshi: a speech-text foundation model for real-time dialogue (README)"
by = "Kyutai"
url = "https://github.com/kyutai-labs/moshi"
kind = "code"
note = "Official code; the README's diagram shows both audio streams, the text stream and the two transformers."

[[explainers]]
title = "Neural audio codecs: how to get audio into LLMs (Conclusion)"
by = "Václav Volhejn (Kyutai)"
url = "https://kyutai.org/codec-explainer/#conclusion"
kind = "article"
note = "Ends on Moshi: two audio streams plus a text stream that plans what to say."
+++

## In one sentence
A full-duplex speech model listens while it talks: every 80 milliseconds it reads your audio tokens and predicts its own words and sound.

## Picture it
A phone call instead of a walkie-talkie: both people can speak at once, so you can cut in. Breaks down where: the model hears only codec tokens, one frame at a time, and learned when to stop from recordings.

## How it works
Older assistants chain speech-to-text, a chatbot and text-to-speech: they wait for your turn to end, go deaf while speaking, and take seconds. Moshi is one transformer reading three token streams, one step per 80 ms (millisecond) codec frame: its own text, its own audio, and yours. Each frame it predicts its next word as text, then the audio tokens that say it. Your stream keeps arriving as it talks, so it hears interruptions and goes quiet. Our toy hand-writes what a real model learns (PAD: no new word):

```python
for heard in user_audio:                            # one 80 ms frame at a time
    talk = heard == SILENCE and said < len(reply)   # user quiet, words left: speak
    word = reply[said] if talk else PAD             # the text comes first
    text.append(word)
    audio.append(10 + word if talk else SILENCE)    # then the sound of that word
```

## Worked example
One frame is 80 ms, so a second holds 1,000 / 80 = 12.5 frames.
Each frame: 1 text token + 8 audio tokens (one per codec level) for Moshi + 8 for you = 17 tokens.
Two seconds of conversation: 25 frames × 17 = 425 tokens.
Fastest response: one frame to hear you, plus one because its finer audio tokens lag a frame: 80 + 80 = 160 ms.
Toy (frames counted from 0): you talk in 0–1 and 5–6; it speaks in 2–4, stops, and finishes in 7–8.

```python check
import multimodal as mm
assert 1000 / 80 == 12.5 and 1 + 8 + 8 == 17 and 2 * 12.5 * 17 == 425 and 80 + 80 == 160
s = mm.duplex_generate([1, 2, 3, 4, 5], [7, 7, 0, 0, 0, 7, 7, 0, 0, 0])
assert s[1].tolist() == [0, 0, 11, 12, 13, 0, 0, 14, 15, 0] and mm.talk_over(s) == 0
```

## The name
- **full duplex**: both ways at once; half duplex is one way at a time.
- **inner monologue**: Moshi's name for its text stream; writing each word first keeps the speech sensible.

## Try it
```python
import multimodal as mm
user = [7, 7, 0, 0, 0, 7, 7, 0, 0, 0]       # your audio per 80 ms frame: 7 = speech, 0 = quiet
reply = [1, 2, 3, 4, 5]                     # the words the model means to say
duplex = mm.duplex_generate(reply, user)
print(duplex)                               # rows: its text, its audio, your audio
turns = mm.turn_based_generate(reply, user)
print("turn-based audio:", turns[1].tolist())
print("frames talked over you:", mm.talk_over(duplex), "vs", mm.talk_over(turns))
# Change: user = [7, 0, 7, 0, 7, 0]. Predict the full-duplex audio row.
```

## Break it
- Pass `wait=0` to `turn_based_generate`: predict when it starts speaking, and how often it talks over you.
- Make `user` all 7s: predict what the full-duplex toy says, and why a real model must sometimes speak anyway.
