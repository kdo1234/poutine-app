+++
slug = "k-means"
tier = "core"
review = "draft"
code = ["k-means"]

why = "It is how vector indexes split a billion embeddings into searchable groups, and how codebooks are first seeded."
key_points = ["Assign to the nearest centroid; move centroids to the mean; repeat", "Inertia only falls, but stops at a local minimum", "k-means++ spreads the starts; the elbow suggests k"]

[pretest]
question = "You run k-means twice on the same points from different random starts. Do you always get the same clusters?"
answer = "No: it can stop in different local minima."

[mistake]
wrong = "k-means finds the best possible grouping of the points."
right = "It finds a local minimum that depends on the start; run several starts, seeded with k-means++, and keep the lowest inertia."

[paper]
title = "Least squares quantization in PCM"
authors = ["Stuart P. Lloyd"]
venue = "IEEE Transactions on Information Theory, 28(2), 129-137 (Bell Labs memo, 1957)"
year = 1982
arxiv = ""
doi = "10.1109/TIT.1982.1056489"
url = "https://doi.org/10.1109/TIT.1982.1056489"

[viz]
primitive = "line"
[viz.params]
axes = { x = "k, the number of clusters", y = "inertia after k-means++ and Lloyd's steps, 3 blobs of 30 points" }
series = [
  { label = "inertia: sum of squared distances to the centroids", x = [1, 2, 3, 4, 5, 6], y = [1175.6, 595.8, 66.4, 52.9, 45.3, 41.7] },
]
points = [
  { x = 3, y = 66.4, label = "the elbow: k = 3, the true number of blobs" },
]

[[cards]]
id = "predict-k-means-runs-bad"
type = "predict"
front = "k-means runs from a bad start. Can a later iteration raise the inertia?"
back = "No: each step only lowers it; it can stall in a local minimum."

[[cards]]
id = "why-ivf-vector-index-run"
type = "why"
front = "Why does an IVF vector index run k-means on its vectors first?"
back = "The centroids split vectors into clusters; a query searches only the nearest few."

[[cards]]
id = "code-write-kmeans-step-points"
type = "code"
front = "Write `kmeans_step(points, centroids)` for 1-D points: assign each to its nearest centroid, return the new means."
exercise = "kmeans-step"
back = "Group points by nearest centroid; each new centroid is its group's mean (unchanged if empty)."

[[explainers]]
title = "StatQuest: K-means clustering"
by = "StatQuest with Josh Starmer"
url = "https://www.youtube.com/watch?v=4b5d3muPQmA"
kind = "video"
note = "Assign, average, repeat, then the elbow plot for choosing k."

[[explainers]]
title = "Visualizing K-Means Clustering"
by = "Naftali Harris"
url = "https://www.naftaliharris.com/blog/visualizing-k-means-clustering/"
kind = "interactive"
note = "Step through Lloyd's algorithm yourself and find data where it stops in a bad place."
+++

## In one sentence
k-means groups unlabelled points into k clusters, each summarised by its centroid, the mean of its points.

## Picture it
k food trucks in a park: visitors walk to the nearest truck, then each truck moves to the middle of its crowd. Breaks down where: real trucks would watch rivals.

## How it works
Pick k starting centroids, then repeat: assign each point to its nearest centroid; move each centroid to its points' mean. Both steps only lower the inertia, the sum of squared distances to the centroids, so it stops, but at a local minimum that depends on the start.

k-means++ (Arthur and Vassilvitskii 2007) spreads the starts: each is a point drawn with probability proportional to its squared distance from the nearest start so far. Choose k where the inertia curve bends.

In AI today: IVF indexes cluster vectors and search only the nearest clusters; VQ codebook entries act as centroids; clustering embeddings groups documents by topic.

## Worked example
Points 1, 2, 3, 10, 11, 12; k = 2, starts 1 and 2. Assign: only 1 goes to 1. Inertia 0 + 0 + 1 + 64 + 81 + 100 = 246.
Move: centroids 1 and (2 + 3 + 10 + 11 + 12) / 5 = 7.6. Inertia 89.2.
Assign: 3 is now nearer 1 (2 away, not 4.6): 41.68. Move: centroids 2 and 11, inertia 4. Nothing moves after that.
Three 2-D blobs of 30 points, 40 starts each: 4 random starts stop near 600 inertia, two centroids sharing a blob; k-means++ reaches 66.4 every time.
Elbow, k = 1 to 4: 1176, 596, 66, 53.

```python check
import classic_ml as cm
pts = [(1,), (2,), (3,), (10,), (11,), (12,)]
cents, labels, trace = cm.kmeans(pts, [(1,), (2,)])
assert [round(t, 2) for t in trace] == [246, 89.2, 41.68, 4.0, 4.0, 4.0] and cents == [(2.0,), (11.0,)]
assert 0 + 0 + 1 + 64 + 81 + 100 == 246 and (2 + 3 + 10 + 11 + 12) / 5 == 7.6 and labels == [0, 0, 0, 1, 1, 1]
blobs = cm.blobs()
rand, plus = cm.restarts(blobs), cm.restarts(blobs, plus_plus=True)
assert len(blobs) == 90 and len(rand) == 40 and sum(r > 500 for r in rand) == 4 and all(550 < r < 650 for r in rand if r > 100)
assert all(round(p, 1) == 66.4 for p in plus) and round(min(rand), 1) == 66.4
assert [round(i, 1) for _, i in cm.elbow(blobs)] == [1175.6, 595.8, 66.4, 52.9, 45.3, 41.7]   # the chart
```

## The name
- **k-means**: k groups, each represented by its mean.
- **centroid**: centre of mass: the average position of a cluster's points.
- **inertia**: a physics word; here, the clusters' total spread.

## Try it
```python
import classic_ml as cm
points = cm.blobs()                                     # 90 points: 3 seeded blobs in 2-D
for seed in [0, 4]:
    start = cm.random_init(points, 3, seed)
    cents, labels, trace = cm.kmeans(points, start)
    print(f"random start {seed}: inertia", [round(t) for t in trace])
print("40 random starts, final inertias:", sorted(set(round(r) for r in cm.restarts(points))))
print("40 k-means++ starts:", sorted(set(round(r) for r in cm.restarts(points, plus_plus=True))))
print("elbow:", [(k, round(i)) for k, i in cm.elbow(points)])
# Change: cm.blobs(spread=2.0). Predict: does the elbow at k = 3 stay sharp?
```

## Break it
- Move each centroid to its cluster's first point instead of the mean: predict whether the inertia still only falls.

## Exercises
### kmeans-step
Write `kmeans_step(points, centroids)`: `points` and `centroids` are lists of numbers (1-D). Assign each point to its nearest centroid (the first on a tie), then return the new centroids: the mean of each one's points, or the old value if none were assigned.

```python
def kmeans_step(points, centroids):
    ...
```
```python solution
def kmeans_step(points, centroids):
    groups = [[] for _ in centroids]
    for p in points:
        j = min(range(len(centroids)), key=lambda c: (p - centroids[c]) ** 2)
        groups[j].append(p)
    return [sum(g) / len(g) if g else c for g, c in zip(groups, centroids)]
```
```python test
assert kmeans_step([1, 2, 3, 10, 11, 12], [1, 2]) == [1.0, 7.6], "the worked example's first move"
assert kmeans_step([1, 2, 3, 10, 11, 12], [1.0, 7.6]) == [2.0, 11.0], "the second move"
assert kmeans_step([1, 2, 3, 10, 11, 12], [2.0, 11.0]) == [2.0, 11.0], "converged: nothing moves"
assert kmeans_step([1, 2], [0, 100]) == [1.5, 100], "an empty cluster keeps its centroid"
assert kmeans_step([5], [4, 6]) == [5.0, 6], "a tie goes to the first centroid"
```
