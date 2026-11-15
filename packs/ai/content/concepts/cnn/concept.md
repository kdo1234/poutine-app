+++
slug = "cnn"
tier = "core"
review = "draft"
code = ["cnn"]

why = "For twenty years CNNs were how computers saw; vision transformers still start with a convolution."
key_points = ["A small filter slides over the image: one dot product per position", "The same weights at every position, so a pattern is found anywhere", "Stacked layers see wider areas: the receptive field grows"]

[pretest]
question = "A 3 × 3 filter slides over a 1,000 × 1,000 image. How many weights does the filter have?"
answer = "9, reused at every position."

[mistake]
wrong = "Each position in the image gets its own filter weights."
right = "One filter's weights are shared by every position; that's why a cat is found wherever it sits, with few weights."

[paper]
title = "Backpropagation Applied to Handwritten Zip Code Recognition"
authors = ["Yann LeCun", "Bernhard Boser", "John S. Denker", "Donnie Henderson", "Richard E. Howard", "Wayne Hubbard", "Lawrence D. Jackel"]
venue = "Neural Computation, vol. 1, no. 4, pp. 541-551"
year = 1989
arxiv = ""
doi = "10.1162/neco.1989.1.4.541"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0, 2, 0], [0, 2, 0], [0, 2, 0]]
rowLabels = ["row 1", "row 2", "row 3"]
colLabels = ["left", "over the edge", "right"]
showValues = true
caption = "The edge filter [[−1, 1], [−1, 1]] slid over a 4 × 4 image, dark left and bright right: 2 exactly on the edge."

[[cards]]
id = "shape-3-3-filter-slides"
type = "shape"
front = "A 3 × 3 filter slides over a 6 × 6 image, stride 1. What's the output's shape?"
back = "4 × 4: 6 − 3 + 1 positions per side."

[[cards]]
id = "predict-stack-three-3-3"
type = "predict"
front = "Stack three 3 × 3 convolutions, stride 1. How many pixels across does one output number see?"
back = "7: each layer adds 2."

[[cards]]
id = "why-convolution-need-far-fewer"
type = "why"
front = "Why does a convolution need far fewer weights than a linear layer over the same image?"
back = "One small filter is reused at every position."

[[explainers]]
title = "CNN Explainer"
by = "Polo Club of Data Science, Georgia Tech"
url = "https://poloclub.github.io/cnn-explainer/"
kind = "interactive"
note = "Click any neuron of a small trained CNN to watch its filter slide and sum."

[[explainers]]
title = "CS231n: Convolutional Neural Networks"
by = "Stanford CS231n (Andrej Karpathy et al.)"
url = "https://cs231n.github.io/convolutional-networks/"
kind = "course"
note = "The standard notes: channels, stride, padding and pooling, with an animated demo."

[[explainers]]
title = "But what is a convolution?"
by = "3Blue1Brown"
url = "https://www.youtube.com/watch?v=KuXjwB4LzSA"
kind = "video"
note = "Animates a kernel sliding over an image to blur it and find edges."
+++

## In one sentence
A convolutional neural network (CNN) slides small weight grids, filters, across an image: one dot product per position.

## Picture it
A magnifying glass checking one small square at a time for a pattern, like an edge. Breaks down where: a layer holds many glasses, each seeking a learned pattern, and later layers read earlier layers' findings.

## How it works
A filter is a k × k grid of weights. Lay it on the image, multiply matching numbers, add: one output number. Slide by the stride, often 1 pixel, and repeat. Shared weights find a pattern wherever it sits.

A colour image has 3 channels (red, green, blue); a filter spans all three. A layer runs many filters, each making its own map. Pooling keeps each 2 × 2 square's biggest number. Two stacked 3 × 3 layers see 5 × 5: their receptive field.

LeNet (1989) read zip codes; AlexNet won ImageNet in 2012. A ViT's patch step is a convolution whose stride equals its size.

## Worked example
A 4 × 4 image, every row [0, 0, 1, 1]: dark left, bright right. Filter [[−1, 1], [−1, 1]]: "brighter on the right?"
Left square: −0 + 0 − 0 + 0 = 0. Over the edge: −0 + 1 − 0 + 1 = 2. Right: −1 + 1 − 1 + 1 = 0.
Output 3 × 3 (4 − 2 + 1 per side), every row [0, 2, 0]: the edge, found with 4 weights.
A linear layer from 16 pixels to 9 outputs needs 16 × 9 = 144.
```python check
import before_transformers as bt
out = bt.conv2d(bt.EDGE_IMAGE, bt.EDGE_KERNEL)
assert tuple(out.shape) == (3, 3) and 4 - 2 + 1 == 3
assert out.tolist() == [[0.0, 2.0, 0.0]] * 3
assert (-0 + 0 - 0 + 0, -0 + 1 - 0 + 1, -1 + 1 - 1 + 1) == (0, 2, 0)
assert bt.conv_weights(1, 1, 2) == 4 and 16 * 9 == 144
assert bt.receptive_field(2, 3) == 5
```

## The name
- **convolution**: the maths version flips the filter; networks skip the flip.
- **filter / kernel**: two names, one grid.
- **feature map**: one filter's output grid.

## Try it
```python
import before_transformers as bt
image = torch.tensor(bt.EDGE_IMAGE)
edge = torch.tensor(bt.EDGE_KERNEL)
print(bt.conv2d(image, edge))
print("stride 2:", bt.conv2d(image, edge, stride=2).tolist())
print("pooled:", bt.max_pool(torch.tensor([[1.0, 3.0], [2.0, 0.0]])).tolist())
for layers in (1, 2, 5):
    print(layers, "3x3 layers see", bt.receptive_field(layers), "pixels across")
# Change: flip the filter to [[1, -1], [1, -1]]. Predict the output.
```

## Break it
- With stride 2 the edge vanishes from the output: predict why, from where the filter lands.
