+++
slug = "image-patches"
tier = "core"
review = "checked"
code = ["image-patches"]

why = "To read a picture, a transformer needs tokens; cutting the image into squares provides them."
key_points = ["Cut the image into equal squares, each one token", "Flatten each square's pixels into one row of numbers", "Add a position embedding so the model knows where each came from"]

[pretest]
question = "A 224 by 224 image in 16 by 16 squares: how many tokens?"
answer = "196: 14 squares per side, 14 × 14."

[mistake]
wrong = "Each pixel of the image becomes one token."
right = "Each square of pixels becomes one token: a 224 × 224 image in 16 × 16 squares makes 196 tokens, not 50,176."

[paper]
title = "An Image is Worth 16x16 Words: Transformers for Image Recognition at Scale"
authors = ["Alexey Dosovitskiy", "Lucas Beyer", "Alexander Kolesnikov", "Dirk Weissenborn", "Xiaohua Zhai", "et al."]
venue = "ICLR 2021"
year = 2020
arxiv = "2010.11929"
doi = ""
url = ""

[viz]
bespoke = "patch-grid"
[viz.params]
size = 8
patch = 2

[[cards]]
id = "predict-many-tokens-224-224"
type = "predict"
front = "How many tokens does a 224 × 224 image make with 16 × 16 patches?"
back = "196: 14 patches per side, 14 × 14."

[[cards]]
id = "shape-shape-patchify-give-32"
type = "shape"
front = "What shape does patchify give for a (32, 32, 3) image with 8 × 8 patches?"
back = "(16, 192)"

[[cards]]
id = "name-vision-transformer-plays-role"
type = "name"
front = "In a vision transformer, what plays the role of a word token?"
back = "A flattened square patch of pixels, plus its position."

[[explainers]]
title = "Transformers for Image Recognition at Scale"
by = "Google Research (Houlsby, Weissenborn)"
url = "https://research.google/blog/transformers-for-image-recognition-at-scale/"
kind = "article"
note = "The ViT authors' summary with an animated diagram of patches to embeddings to transformer."

[[explainers]]
title = "Vision Transformers (ViT) Explained"
by = "Pinecone (James Briggs)"
url = "https://www.pinecone.io/learn/series/image-search/vision-transformers/"
kind = "article"
note = "Beginner walk-through of patching, position embeddings and the class token, with code."
+++

## In one sentence
A vision transformer (ViT) cuts an image into small squares and treats each square as a token, so a transformer can read pictures.

## Picture it
A jigsaw laid out in rows: each piece is described by its colours, plus a note of where it sits. Breaks down where: the pieces are cut on a fixed grid, so one object, like a cat, can straddle several of them.

## How it works
A colour image is a tensor of shape (H, W, 3): height, width, and a red, green and blue brightness for every pixel. Cut it into P × P squares and flatten each square into one row of numbers (`//` divides and drops any remainder; `permute` reorders the axes):

```python
grid = image.reshape(H // P, P, W // P, P, 3)   # split both axes into (count, P)
grid = grid.permute(0, 2, 1, 3, 4)              # reorder: (rows, cols, P, P, 3)
patches = grid.reshape(-1, P * P * 3)           # (N, P*P*3): one row per patch
```

A linear layer turns each row into an embedding, a position embedding says where the square was, and ordinary transformer blocks do the rest.

## Worked example
A 224 × 224 image in 16 × 16 patches: 224 / 16 = 14 patches per side.
14 × 14 = 196 tokens.
Each token starts as 16 × 16 × 3 = 768 numbers.

```python check
import multimodal as mm
assert 224 // 16 == 14 and 14 * 14 == 196 and 16 * 16 * 3 == 768
patches = mm.patchify(torch.zeros(224, 224, 3), 16)
assert tuple(patches.shape) == (196, 768)
```

## The name
- **patch**: a square tile of pixels, nothing to do with a software patch.
- **token**: here a tile, not a piece of text; the transformer can't tell the difference.

## Try it
```python
import multimodal as mm
image = torch.arange(0, 48).float().view(4, 4, 3)   # a 4 x 4 colour image
patches = mm.patchify(image, 2)
print(patches.shape)       # 4 tokens of 2*2*3 numbers
print(patches[1])          # the top-right square
# Change: patch size 4. Predict the shape.
```

## Break it
- Use patch size 3 on the 4 × 4 image: predict the error, and why the patch size must divide the image.
- Shuffle the patch rows and drop the position embedding: predict what the transformer can no longer tell.
