+++
slug = "interactive-worlds"
tier = "core"
review = "checked"
code = ["interactive-worlds"]

why = "Models that generate a playable game frame by frame show how far next-frame prediction can go."
key_points = ["Turn frames into tokens and predict the next frame's tokens", "Each prediction uses recent frames plus the player's action", "There is no game code; the world lives only in recent frames"]

[pretest]
question = "You look away from a tree for longer than the model's memory. What might you see when you look back?"
answer = "A changed or missing tree: nothing stores it off-screen."

[mistake]
wrong = "Like a video model, it makes the whole clip ahead of time and plays it back."
right = "It makes one frame, then waits for your key. From pixel 2, \"right\" gives token 3; another key gives a different next frame."

[paper]
title = "Genie: Generative Interactive Environments"
authors = ["Jake Bruce", "Michael Dennis", "Ashley Edwards", "Jack Parker-Holder", "Yuge Shi", "et al."]
venue = "ICML 2024"
year = 2024
arxiv = "2402.15391"
doi = ""
url = ""

[viz]
bespoke = "gridworld"
[viz.params]
mode = "frames"

[[cards]]
id = "name-goes-make-each-new"
type = "name"
front = "What goes in to make each new frame of an interactive world model?"
back = "Recent frames' tokens plus the player's action."

[[cards]]
id = "predict-turn-away-tree-longer"
type = "predict"
front = "You turn away from a tree for longer than the model's memory, then turn back. What might you see?"
back = "A changed or missing tree: nothing stores it off-screen."

[[cards]]
id = "name-latent-action-genie"
type = "name"
front = "What is a latent action in Genie?"
back = "An action id inferred from how video frames change, not from labelled keys."

[[explainers]]
title = "Diffusion Models Are Real-Time Game Engines (GameNGen)"
by = "Valevski, Leviathan, Arar, Fruchter (Google)"
url = "https://gamengen.github.io/"
kind = "article"
note = "Videos of DOOM played entirely inside a diffusion model conditioned on past frames and key presses."

[[explainers]]
title = "Genie: Generative Interactive Environments"
by = "Google DeepMind"
url = "https://sites.google.com/view/genie-2024/home"
kind = "article"
note = "Shows the same latent action ids producing the same movement across very different worlds."

[[explainers]]
title = "Genie 3: A new frontier for world models"
by = "Google DeepMind"
url = "https://deepmind.google/blog/genie-3-a-new-frontier-for-world-models/"
kind = "article"
note = "Real-time 720p worlds; honest about limits: about one minute of visual memory, a few minutes of play."
+++

## In one sentence
An interactive world model generates a playable game frame by frame, predicting each next frame from recent frames plus the player's action.

## Picture it
A dungeon master describing the scene anew after each move you make. Breaks down where: there's no game code underneath; the world lives only in recent frames, so things off-screen can change.

## How it works
A world model predicts the next frame's image tokens from the last few frames' tokens and the action, then decodes them to pixels. Loop it on the player's keys: a game with no engine. Each frame's small errors feed the next, so the picture drifts; GameNGen trains with noise added to past frames, so it learns to repair them. Our toy makes each frame one token and counts a table P, as for world models:

```python
for a in actions:                                  # the player's key press
    token = frame_to_token(frames[-1])             # current frame -> token
    next_token = P[token, a].argmax().item()       # predicted next token
    frames.append(token_to_frame(next_token))      # -> pixels
```

Genie learned from unlabelled internet videos: it invents a few latent actions from how frames change, ids that often come to mean "left" or "jump".

## Worked example
A screen of 5 pixels, numbered 0 to 4, with the player at pixel 2: the frame's token is 2.
The player presses right: the model predicts token 3, drawn as [0, 0, 0, 1, 0].
Right twice more: token 4, then 4 again, because the recordings showed a wall there.

```python check
import multimodal as mm
dyn = mm.learn_dynamics(mm.record_gameplay())
frames = mm.play(dyn, mm.token_to_frame(2), [1, 1, 1])
assert frames[1].tolist() == [0.0, 0.0, 0.0, 1.0, 0.0]
assert [mm.frame_to_token(f) for f in frames] == [2, 3, 4, 4]
```

## The name
- **latent action**: an action inferred from video; it gets an id but no human name.
- **interactive**: the next frame waits for your input, unlike a video.

## Try it
```python
import multimodal as mm
dynamics = mm.learn_dynamics(mm.record_gameplay())    # counted from recorded play
frames = mm.play(dynamics, mm.token_to_frame(2), actions=[1, 1, 1, 0])
print(frames)                                         # one row per frame
print([mm.frame_to_token(f) for f in frames])         # the player's position
# Change: actions [0, 0, 0]. Predict the positions.
```

## Break it
- Learn from only the first four recordings, `mm.record_gameplay()[:4]`: predict what happens when the player walks into cells never recorded.
