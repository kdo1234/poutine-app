+++
slug = "video-generation"
tier = "core"
review = "checked"
code = ["video-generation"]

why = "Video is images plus time; cutting clips into small boxes across frames keeps objects consistent."
key_points = ["A spacetime patch spans a small square across a few frames", "All patches are denoised together by a diffusion transformer", "Attention across frames keeps the same object consistent"]

[pretest]
question = "Double a video's length. What happens to the number of tokens?"
answer = "It doubles, and attention's cost roughly quadruples."

[mistake]
wrong = "A video model draws frame 1, then frame 2, then frame 3, like a flip-book artist."
right = "A diffusion video model denoises every frame's patches together, so frame 1 and frame 16 take shape at once and agree."

[paper]
title = "Video generation models as world simulators"
authors = ["Tim Brooks", "Bill Peebles", "Connor Holmes", "Will DePue", "Yufei Guo", "et al."]
venue = "OpenAI technical report"
year = 2024
arxiv = ""
doi = ""
url = "https://openai.com/index/video-generation-models-as-world-simulators/"   # checked 2026-09-25: resolves; OpenAI, February 15, 2024

[viz]
bespoke = "spacetime-patches"
[viz.params]
framesPerBox = 2
patch = 4

[[cards]]
id = "predict-double-video-s-length"
type = "predict"
front = "Double a video's length. What happens to the number of spacetime tokens?"
back = "It doubles, and full attention's cost roughly quadruples."

[[cards]]
id = "shape-16-64-64-3"
type = "shape"
front = "A (16, 64, 64, 3) video is cut into boxes of 2 frames × 8 × 8 pixels. How many tokens?"
back = "512"

[[cards]]
id = "name-spacetime-patch"
type = "name"
front = "What is a spacetime patch?"
back = "A small box of pixels spanning several frames: one video token."

[[explainers]]
title = "Diffusion Models for Video Generation"
by = "Lilian Weng"
url = "https://lilianweng.github.io/posts/2024-04-12-diffusion-video/"
kind = "article"
note = "Surveys video diffusion: spacetime patches in Sora's DiT, temporal attention for frame consistency, adapting image models."
+++

## In one sentence
Video models cut a clip into spacetime patches, small boxes spanning a few frames, and denoise them all together so the frames stay consistent.

## Picture it
A flip-book cut into little cubes: a square of the page, a few pages deep. Breaks down where: the model only imitates its training videos, so objects can merge, vanish or float.

## How it works
A video is a (T, H, W, 3) tensor: T frames, each H × W pixels with 3 colours. Usually an autoencoder first squeezes it in space and time. Then cut boxes P × P pixels wide and pt frames deep; each box is a token:

```python
boxes = video.reshape(T // pt, pt, H // P, P, W // P, P, 3)   # split time, rows, cols
boxes = boxes.permute(0, 2, 4, 1, 3, 5, 6)                     # (time, row, col, pt, P, P, 3)
tokens = boxes.reshape(-1, pt * P * P * 3)                     # one row per box
```

A diffusion transformer denoises every token at once. Attention links tokens across frames, so a face stays the same in frame 60. Every pair of tokens is compared, so twice the tokens means four times the work. Many models save work by splitting attention: within each frame, then across frames at the same spot.

## Worked example
16 frames of 64 × 64 pixels, boxes of 2 frames × 8 × 8.
Tokens: (16 / 2) × (64 / 8) × (64 / 8) = 8 × 8 × 8 = 512.
Each token: 2 × 8 × 8 × 3 = 384 numbers.

```python check
import multimodal as mm
assert (16 // 2) * (64 // 8) * (64 // 8) == 512 and 2 * 8 * 8 * 3 == 384
assert tuple(mm.patchify_video(torch.zeros(16, 64, 64, 3), 2, 8).shape) == (512, 384)
```

## The name
- **spacetime patch**: an image patch with depth in time; also called a "tubelet".
- **world simulator**: the report's hope that video models learn physics. They imitate it.

## Try it
```python
import multimodal as mm
video = torch.randn(4, 4, 4, 3)            # 4 frames of 4 x 4 colour pixels
for frames_per_box in (1, 2, 4):
    tokens = mm.patchify_video(video, frames_per_box, 2)
    print(frames_per_box, "frames per box ->", tuple(tokens.shape))
# Change: an 8-frame video. Predict each token count.
```

## Break it
- Use 3 frames per box on the 4-frame video: predict the error.
- Generate each frame on its own, with no attention across frames: predict what flickers between frames.
