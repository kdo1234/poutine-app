+++
slug = "alpha-compositing"
tier = "core"
review = "checked"
code = ["alpha-compositing"]

why = "Glass, smoke, hair and soft edges only look right if see-through layers blend in depth order."
key_points = ["Each layer adds opacity × color × the light still getting through", "Then the light left shrinks by (1 − opacity)", "Swap the order of the layers and the pixel changes"]

[pretest]
question = "Half-clear red glass stands in front of a solid blue wall. What color do you see?"
answer = "Purple: half red, half blue."

[mistake]
wrong = "Blending layers just averages their colors, so the order doesn't matter."
right = "Front layers hide what's behind: red glass over a blue wall gives half and half, but the wall in front gives pure blue."

[paper]
title = "Compositing Digital Images"
authors = ["Thomas Porter", "Tom Duff"]
venue = "SIGGRAPH 1984 (Computer Graphics 18(3))"
year = 1984
arxiv = ""
doi = "10.1145/800031.808606"
url = ""

[viz]
primitive = "matrix"
[viz.params]
showValues = true
colLabels = ["red pane", "green pane", "blue wall"]
data = [[0.5, 0.25, 0.25]]
rowLabels = ["share of the pixel"]
caption = "Each layer's share of the pixel: two half-clear panes (alpha 0.5) in front of a solid blue wall. Switch which pane is in front: the shares swap, so order matters."

[[viz.variants]]
label = "red pane in front"
[viz.variants.params]
data = [[0.5, 0.25, 0.25]]

[[viz.variants]]
label = "green pane in front"
[viz.variants.params]
data = [[0.25, 0.5, 0.25]]

[[cards]]
id = "predict-nearest-layer-solid-wall"
type = "predict"
front = "The nearest layer is a solid wall (alpha 1). How much do the layers behind it add?"
back = "Nothing: after a solid layer, the light left is 0."

[[cards]]
id = "name-alpha-compositing-alpha-0"
type = "name"
front = "In alpha compositing, what does alpha 0.3 mean?"
back = "The layer blocks 30% of the light and lets 70% through."

[[cards]]
id = "bug-fix-composite-lets-every"
type = "bug"
front = "Fix `composite`, which lets every layer show at full strength."
exercise = "fix-composite"
back = "Dim the light after each layer: `light = light * (1 - a)`."

[[explainers]]
title = "Alpha Compositing"
by = "Bartosz Ciechanowski"
url = "https://ciechanow.ski/alpha-compositing/"
kind = "interactive"
note = "Dozens of live demos: opacity, coverage, the 'over' operator, layer order and premultiplied alpha."
+++

## In one sentence
Alpha compositing blends see-through layers into one pixel: front to back, each layer adds a share of its color and dims everything behind it.

## Picture it
Looking through a stack of tinted glass sheets: each adds its tint and dims what's behind. Breaks down where: real tinted glass filters light (red glass blocks blue), while compositing just mixes shares of each layer's color.

## How it works
Each layer has a color (red, green and blue brightness, each 0 to 1) and an opacity, how much light it blocks, called alpha: 0 is clear, 1 is solid. Start with a black pixel and `light = 1` (all light still gets through), then walk from the nearest layer back (`zip` pairs up two lists):

```python
for color, a in zip(colors, alphas):
    pixel = pixel + light * a * color    # this layer's share
    light = light * (1 - a)              # what still gets through
```

A solid layer sets `light` to 0, so nothing behind it shows. Swap two layers and the pixel changes. Graphics tools and papers call this step the "over" operator: one layer over the ones behind.

## Worked example
Red glass (1, 0, 0), alpha 0.5, in front of a blue wall (0, 0, 1), alpha 1.
Glass adds 1 × 0.5 × red = (0.5, 0, 0); light left 1 × (1 − 0.5) = 0.5.
Wall adds 0.5 × 1 × blue = (0, 0, 0.5); light left 0.5 × (1 − 1) = 0.
Pixel (0.5, 0, 0.5): purple. With the wall in front: (0, 0, 1), pure blue.

```python check
import scenes3d as s3
pixel, light = s3.composite(torch.tensor([[1.0, 0, 0], [0, 0, 1.0]]), torch.tensor([0.5, 1.0]))
assert torch.allclose(pixel, torch.tensor([0.5, 0, 0.5])) and float(light) == 0.0
swapped, _ = s3.composite(torch.tensor([[0, 0, 1.0], [1.0, 0, 0]]), torch.tensor([1.0, 0.5]))
assert torch.allclose(swapped, torch.tensor([0, 0, 1.0]))
```

## The name
- **alpha**: the letter picked for opacity when pixels got a fourth number besides red, green and blue.
- **compositing**: a film word for layering separate pictures into one.

## Try it
```python
import scenes3d as s3
colors = torch.tensor([[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]])   # red, green, blue; nearest first
alphas = torch.tensor([0.5, 0.5, 1.0])                          # two glass panes, then a wall
pixel, light = s3.composite(colors, alphas)
print("pixel:", pixel, " light left:", float(light))
print("each layer's share:", s3.shares(alphas))
print("wall first:", s3.composite(colors[[2, 0, 1]], alphas[[2, 0, 1]])[0])
# Change: make the wall's alpha 0.5. Predict the light left.
```

## Break it
- Delete the line that dims `light`: predict the pixel for two half-clear panes and a wall, and whether any brightness can pass 1.
- Walk the layers back to front with the same loop: predict what the solid wall now does to the panes.

## Exercises
### fix-composite
`composite` should blend layers front to back, but every layer shows at full strength. Fix it.

```python
def composite(colors, alphas):
    pixel, light = torch.zeros(3), 1.0
    for color, a in zip(colors, alphas):
        pixel = pixel + light * a * color
    return pixel                           # bug: layers behind are never dimmed
```
```python solution
def composite(colors, alphas):
    pixel, light = torch.zeros(3), 1.0
    for color, a in zip(colors, alphas):
        pixel = pixel + light * a * color
        light = light * (1 - a)
    return pixel
```
```python test
rgb = torch.tensor([[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]])
out = composite(rgb[[0, 2]], torch.tensor([0.5, 1.0]))
assert torch.allclose(out, torch.tensor([0.5, 0, 0.5])), f"red glass over a blue wall is (0.5, 0, 0.5), got {out.tolist()}"
out = composite(rgb[[2, 0]], torch.tensor([1.0, 0.5]))
assert torch.allclose(out, torch.tensor([0, 0, 1.0])), "a solid wall in front hides everything behind it"
assert torch.allclose(composite(rgb, torch.tensor([0.5, 0.5, 1.0])), torch.tensor([0.5, 0.25, 0.25]))
assert torch.allclose(composite(rgb, torch.zeros(3)), torch.zeros(3)), "clear layers (alpha 0) add nothing"
```
