+++
slug = "spectrogram"
tier = "core"
review = "checked"
code = ["spectrogram"]

why = "Sound is a long wiggle of numbers; a spectrogram turns it into a picture a transformer can read."
key_points = ["Cut sound into short frames over time", "Dot each frame with cosine and sine waves of each frequency", "Brightness shows how loud each pitch is at each moment"]

[pretest]
question = "What does the spectrogram of one steady whistle look like?"
answer = "One bright line at the whistle's pitch, lasting the whole time."

[mistake]
wrong = "A spectrogram is just the sound wave drawn as a picture."
right = "The wave shows air pressure over time. A spectrogram shows how loud each pitch is in each frame, like a piano roll."

[paper]
title = "Theory of communication. Part 1: The analysis of information"
authors = ["Dennis Gabor"]
venue = "Journal of the Institution of Electrical Engineers, Part III 93(26)"
year = 1946
arxiv = ""
doi = "10.1049/ji-3-2.1946.0074"
url = ""

[viz]
bespoke = "spectrogram-builder"
[viz.params]
k1 = 2
k2 = 5
showProducts = true

[[cards]]
id = "predict-spectrogram-steady-whistle-look"
type = "predict"
front = "What does the spectrogram of one steady whistle look like?"
back = "One bright line at the whistle's pitch, lasting the whole time."

[[cards]]
id = "name-spectrogram-throw-away"
type = "name"
front = "What does a spectrogram throw away?"
back = "Each wave's phase (exact timing); it keeps loudness per pitch."

[[cards]]
id = "predict-dot-product-samples-1"
type = "predict"
front = "What is the dot product of the samples [1, 0, −1, 0] with the cosine wave [1, 0, −1, 0]?"
back = "2"

[[explainers]]
title = "But what is the Fourier Transform? A visual introduction."
by = "3Blue1Brown (Grant Sanderson)"
url = "https://www.youtube.com/watch?v=spUNpyF58BY"
kind = "video"
note = "Winds a wave around a circle; the centre of mass jumps exactly when the frequency matches."

[[explainers]]
title = "Introduction to audio data"
by = "Hugging Face Audio Course"
url = "https://huggingface.co/learn/audio-course/chapter1/audio_data"
kind = "course"
note = "Waveform, spectrum, STFT spectrogram and mel spectrogram, each plotted from real audio with short code."

[[explainers]]
title = "Spectrogram"
by = "Chrome Music Lab (Google Creative Lab)"
url = "https://musiclab.chromeexperiments.com/spectrogram/"
kind = "interactive"
note = "Live spectrogram of your microphone or sample instruments: see pitch and harmonics scroll by instantly."
+++

## In one sentence
A spectrogram turns sound into a picture: time along one axis, pitch along the other, brightness showing how loud each pitch is at each moment.

## Picture it
A piano roll: which notes sound at each moment, and how loudly. Breaks down where: it drops each wave's exact timing (phase), so turning it back into sound needs a guess.

## How it works
Sound is a list of air-pressure samples, cut into frames. A cosine wave of k cycles goes up and down k times per frame: 1 cycle in 4 samples is [1, 0, −1, 0]. A sine wave is the same wave a quarter cycle later: [0, 1, 0, −1]. For each frequency (pitch) k, dot the frame with both; the sine catches waves that start later:

```python
frames = signal.view(-1, frame)          # (n_frames, frame): moments in time
re = frames @ cos.T                      # (n_frames, F): match with cosines
im = frames @ sin.T                      # (n_frames, F): match with sines
return (re * re + im * im).sqrt()        # strength of each frequency
```

Why it works: a matching wave's sample-by-sample products agree in sign and pile up; a mismatched wave's cancel. That's the discrete Fourier transform (DFT); frame by frame, the short-time Fourier transform (STFT).

## Worked example
Four samples of a wave with 1 cycle: [1, 0, −1, 0].
1-cycle cosine [1, 0, −1, 0]: products [1, 0, 1, 0] pile up to 2. 1-cycle sine [0, 1, 0, −1]: products all 0. Strength √(2² + 0²) = 2.
2-cycle cosine [1, −1, 1, −1]: products [1, 0, −1, 0] cancel to 0. Flat wave [1, 1, 1, 1]: [1, 0, −1, 0], also 0. Their sines are all 0.
Strengths for 0, 1, 2 cycles: [0, 2, 0]. All the sound is at frequency 1.

```python check
import multimodal as mm
x = torch.tensor([1.0, 0.0, -1.0, 0.0])
assert (x * torch.tensor([1.0, 0.0, -1.0, 0.0])).tolist() == [1.0, 0.0, 1.0, 0.0]
assert (x * torch.tensor([1.0, -1.0, 1.0, -1.0])).tolist() == [1.0, 0.0, -1.0, 0.0]
assert (x * torch.tensor([1.0, 0.0, -1.0, 0.0])).sum().item() == 2.0
assert (x * torch.tensor([1.0, 1.0, 1.0, 1.0])).sum().item() == 0.0
assert (x * torch.tensor([0.0, 1.0, 0.0, -1.0])).sum().item() == 0.0
assert (x * torch.tensor([1.0, -1.0, 1.0, -1.0])).sum().item() == 0.0
assert torch.allclose(mm.spectrogram(x, 4), torch.tensor([[0.0, 2.0, 0.0]]), atol=1e-6)
```

## The name
- **spectrogram**: spectrum (the mix of frequencies) plus -gram (a recording).
- **mel**: a pitch scale that matches hearing, fine at low pitches and coarse at high ones.

## Try it
```python
import multimodal as mm
signal = mm.two_tone(frame=16, n_frames=4, k1=2, k2=5)   # low note, then high note
spec = mm.spectrogram(signal, frame=16)
print(spec.shape)                                         # (4 frames, 9 frequencies)
print("loudest frequency per frame:", spec.argmax(dim=-1).tolist())
print([[round(v) for v in row] for row in spec.tolist()])
# Change: k2=7. Predict the last two numbers.
```

## Break it
- Use `frame=15`: predict the error, and why the frames must tile the signal exactly.
- Add two notes together in one signal: predict what each row of the spectrogram shows.
