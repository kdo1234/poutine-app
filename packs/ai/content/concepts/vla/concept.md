+++
slug = "vla"
tier = "core"
review = "draft"
code = ["vla"]

why = "This is how one model turns \"put the apple in the bowl\" and a camera frame into arm movements."
key_points = ["A vision-language model whose output tokens include robot actions", "Each action number becomes one of 256 bin tokens", "Trained mostly by copying demonstrations; newer models output action chunks"]

[pretest]
question = "A language model can only output tokens. How could it steer a robot arm?"
answer = "Split each action number's range into bins and write the bin index as a token."

[mistake]
wrong = "A robot model like this learns by trial and error, chasing rewards like a game-playing agent."
right = "Mostly it copies: cross-entropy on the action tokens of recorded demonstrations, like fine-tuning a chat model on examples."

[paper]
title = "RT-2: Vision-Language-Action Models Transfer Web Knowledge to Robotic Control"
authors = ["Anthony Brohan", "Noah Brown", "Justice Carbajal", "Yevgen Chebotar", "Xi Chen", "et al."]
venue = "CoRL 2023"
year = 2023
arxiv = "2307.15818"
doi = ""
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0.3, -0.52, 0.9], [166, 61, 243], [0.3008, -0.5195, 0.9023], [5, 1, 7], [0.375, -0.625, 0.875]]
rowLabels = ["action (−1 to 1)", "token, 256 bins", "decoded, 256 bins", "token, 8 bins", "decoded, 8 bins"]
colLabels = ["move x", "move y", "gripper"]
showValues = true
caption = "Three action numbers written as tokens and read back. With 256 bins each lands within 0.004 of the original; with 8 bins, up to half a bin (0.125) off."

[[cards]]
id = "name-action-vision-language-action"
type = "name"
front = "What does the \"action\" in a vision-language-action model add?"
back = "Some output tokens are robot moves, not words."

[[cards]]
id = "predict-action-range-1-1"
type = "predict"
front = "An action range of −1 to 1 is split into 256 bins. What's the largest rounding error?"
back = "Half a bin: 2 / 256 / 2 ≈ 0.0039."

[[cards]]
id = "code-write-decode-tokens-low"
type = "code"
front = "Write `decode(tokens, low, high, bins)`: turn bin indices back into the middle of each bin."
exercise = "decode-action"
back = "`low + (tokens.float() + 0.5) * (high - low) / bins`"

[[explainers]]
title = "RT-2: New model translates vision and language into action"
by = "Google DeepMind (Yevgen Chebotar, Tianhe Yu)"
url = "https://deepmind.google/discover/blog/rt-2-new-model-translates-vision-and-language-into-action/"
kind = "article"
note = "Shows an action written as a string of token numbers, and the web knowledge it transfers."

[[explainers]]
title = "OpenVLA: An Open-Source Vision-Language-Action Model"
by = "Moo Jin Kim, Karl Pertsch et al."
url = "https://openvla.github.io/"
kind = "docs"
note = "Project page: vision encoders, projector and Llama 2 predicting action tokens, with open weights and code."
+++

## In one sentence
A vision-language-action (VLA) model is a vision-language model whose output tokens include robot actions: camera frame and instruction in, arm movements out.

## Picture it
A chat model asked "pick up the apple" that answers with numbers the arm obeys. Breaks down where: a wrong word is harmless; a wrong move knocks the cup over.

## How it works
RT-2 (Robotics Transformer 2) splits each action number's range into 256 bins and writes the bin index as a token: 6 numbers to move and turn the gripper, 1 for how open it is, 1 for stop.

```python
scaled = (action - low) / (high - low) * bins          # 0 .. bins across the range
return scaled.clamp(min=0, max=bins - 1).long()        # which bin: an integer token
```

Training is mostly imitation, not reward: cross-entropy on the action tokens of recorded robot demonstrations, mixed with web image–text data to keep its knowledge. OpenVLA (2024) did this openly at 7 billion parameters. Newer designs like π0 (2024) add a flow-matching head that outputs a chunk of 50 continuous future actions at once. A world model predicts what happens; a VLA decides what to do.

## Worked example
Range −1 to 1 in 256 bins: each bin is 2 / 256 = 0.0078125 wide.
Action 0.3: (0.3 + 1) / 0.0078125 = 166.4, so bin 166; the model writes "166".
Back: the bin's middle, −1 + 166.5 × 0.0078125 = 0.30078. Off by 0.00078; never more than half a bin, 0.0039.
With only 8 bins, 0.25 wide: bin 5, decoded 0.375, off by 0.075.
One RT-2 step is 8 such tokens.

```python check
import representation as rep
assert 2 / 256 == 0.0078125 and round(1.3 / 0.0078125, 1) == 166.4
tok = rep.action_to_tokens(torch.tensor([0.3, -0.52, 0.9]))
assert tok.tolist() == [166, 61, 243] and rep.action_text(tok) == "166 61 243"
back = rep.tokens_to_action(tok)
assert round(back[0].item(), 5) == 0.30078 and round(back[0].item() - 0.3, 5) == 0.00078
assert round(rep.max_rounding_error(), 4) == 0.0039 and max(abs(v) for v in (back - torch.tensor([0.3, -0.52, 0.9])).tolist()) < 0.0039
t8 = rep.action_to_tokens(torch.tensor([0.3, -0.52, 0.9]), bins=8)
assert t8.tolist() == [5, 1, 7] and rep.tokens_to_action(t8, bins=8).tolist() == [0.375, -0.625, 0.875]
assert round(0.375 - 0.3, 3) == 0.075 and 6 + 1 + 1 == 8
assert [round(v, 4) for v in back.tolist()] == [0.3008, -0.5195, 0.9023]
```

## The name
- **action**: the numbers sent to the robot each step, not a word describing a move.
- **action chunk**: several future steps predicted at once, for smoother motion.

## Try it
```python
import representation as rep
action = torch.tensor([0.3, -0.52, 0.9])        # move x, move y, gripper; range -1 to 1
for bins in (8, 256):
    tokens = rep.action_to_tokens(action, bins=bins)
    back = rep.tokens_to_action(tokens, bins=bins)
    worst = (back - action).abs().max().item()
    print(f"{bins} bins: writes '{rep.action_text(tokens)}', reads back {back.tolist()}, worst error {worst:.4f}")
print("half a bin at 256:", rep.max_rounding_error())
# Change: bins=2. Predict what every action decodes to.
```

## Break it
- Feed an action of 1.5, outside the range: predict its token, and what the robot receives back.
- Decode `"166 61 243"` with `rep.parse_action_text(..., bins=8)`: predict what goes wrong when the two sides disagree on the bins.

## Exercises
### decode-action
Write `decode(tokens, low, high, bins)`: the range from `low` to `high` is split into `bins` equal bins, and `tokens` holds bin indices. Return a float tensor with the middle of each bin.

```python
def decode(tokens, low=-1.0, high=1.0, bins=256):
    ...
```
```python solution
def decode(tokens, low=-1.0, high=1.0, bins=256):
    width = (high - low) / bins
    return low + (tokens.float() + 0.5) * width
```
```python test
out = decode(torch.tensor([166, 61, 243]))
assert out is not None and abs(out[0].item() - 0.30078125) < 1e-6, "bin 166's middle is 0.30078"
assert abs(out[2].item() - 0.90234375) < 1e-6
assert decode(torch.tensor([5, 1, 7]), bins=8).tolist() == [0.375, -0.625, 0.875]
# Edge cases: the first and last bins decode inside the range, half a bin from each end.
assert decode(torch.tensor([0, 255])).tolist() == [-1 + 1 / 256, 1 - 1 / 256]
assert decode(torch.tensor([0, 9]), low=0.0, high=10.0, bins=10).tolist() == [0.5, 9.5]
```
