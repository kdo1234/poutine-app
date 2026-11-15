+++
slug = "keyword-search"
tier = "core"
review = "checked"
code = ["keyword-search"]

why = "Names, codes and rare words like \"Miso\" or \"RX7\" need exact matches, which meaning vectors blur."
key_points = ["An inverted index maps each word to the documents containing it", "BM25 adds rarity weight times a count that levels off", "Long documents are discounted; exact names and codes are its strength"]

[pretest]
question = "A word appears 10 times in one document and once in another. Should the first score 10 times higher?"
answer = "No: repeats help less and less; 10 matches score about twice one."

[mistake]
wrong = "Keyword search is outdated: embedding search beats it on every question."
right = "BM25 still wins on exact names, codes and rare words like \"Miso\" or \"RX7\". Real systems run both."

[paper]
title = "The Probabilistic Relevance Framework: BM25 and Beyond"
authors = ["Stephen Robertson", "Hugo Zaragoza"]
venue = "Foundations and Trends in Information Retrieval 3(4)"
year = 2009
arxiv = ""
doi = "10.1561/1500000019"
url = ""

[viz]
primitive = "line"
[viz.params]
xRange = [0, 10]
[[viz.params.series]]
label = "counting every repeat: 10 matches score 10"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
y = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
[[viz.params.series]]
label = "BM25's count part, average-length document (never above 2.2)"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
y = [0.0, 1.0, 1.375, 1.571, 1.692, 1.774, 1.833, 1.878, 1.913, 1.941, 1.964]
[[viz.params.series]]
label = "BM25's count part, document twice the average length"
x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
y = [0.0, 0.71, 1.073, 1.294, 1.443, 1.549, 1.63, 1.692, 1.743, 1.784, 1.818]

[[cards]]
id = "predict-query-word-appears-every"
type = "predict"
front = "A query word appears in every document. About how much does it add to any BM25 score?"
back = "Almost nothing: its IDF is near 0, so common words barely count."

[[cards]]
id = "name-inverted-index-map-each"
type = "name"
front = "What does an inverted index map each word to?"
back = "Its posting list: the documents containing it, with how often."

[[cards]]
id = "code-write-inverted-index-docs"
type = "code"
front = "Write `inverted_index(docs)`: each word to its posting list `{doc id: count}`."
exercise = "posting-lists"
back = "Loop over documents and their words: `index.setdefault(w, {})`, then add 1 to that document's count."

[[explainers]]
title = "Practical BM25 — Part 2: The BM25 Algorithm and its Variables"
by = "Shane Connelly, Elastic"
url = "https://www.elastic.co/blog/practical-bm25-part-2-the-bm25-algorithm-and-its-variables"
kind = "article"
note = "Walks through IDF, k1 saturation and b length normalisation with graphs and search examples."

[[explainers]]
title = "A first take at building an inverted index"
by = "Manning, Raghavan, Schütze (Introduction to Information Retrieval)"
url = "https://nlp.stanford.edu/IR-book/html/htmledition/a-first-take-at-building-an-inverted-index-1.html"
kind = "course"
note = "Classic textbook figure: a dictionary of terms pointing to sorted posting lists."
+++

## In one sentence
Keyword search finds documents containing the query's words: an inverted index skips the others, and BM25 scores the matches.

## Picture it
A book's back index: look up "RX7", get its pages without reading the book. Breaks down where: BM25 also weighs the word's rarity, repeats and page length.

## How it works
An inverted index maps each word to its posting list: the documents containing it, with counts. A query reads only its words' lists. BM25 (Best Match 25) adds, per query word in a document:

$$\text{IDF} \times \frac{\text{tf} \times (\text{k1} + 1)}{\text{tf} + \text{k1} \times (1 - b + b \times L)}$$

In words: tf (term frequency) counts the word in that document. IDF (inverse document frequency) is high for rare words, near 0 for common ones. With k1 = 1.2, repeats help less and less, never past 2.2. L is its length ÷ the average; b = 0.75 discounts long documents. It wins on exact names and codes. Our toy even misses "rugs" for "rug"; real engines stem words first (rugs → rug, owned → own), but still miss synonyms like "carpet".

## Worked example
Our 9 documents. IDF = log(1 + (documents without the word + 0.5) ÷ (documents with it + 0.5)).
"the" is in 6: log(1 + 3.5 ÷ 6.5) = 0.43. "cat" is in 3: log(1 + 6.5 ÷ 3.5) = 1.05. "miso" is in 1: log(1 + 8.5 ÷ 1.5) = 1.90.
The fraction, the count part, at average length (L = 1): 1 match: 1 × 2.2 ÷ (1 + 1.2) = 1.0; 2 matches: 4.4 ÷ 3.2 = 1.38; 10: 22 ÷ 11.2 = 1.96.
"who owns Miso": "who" and "owns" have no posting list, and "miso" has one document, "Miso is a cat owned by Ana".
It has 7 words, longer than the average 5.6, so its count part is 0.90: score 1.90 × 0.90 = 1.71. No other document is touched.

```python check
import math
import retrieval as rt
assert [round(math.log(1 + a / b), 2) for a, b in [(3.5, 6.5), (6.5, 3.5), (8.5, 1.5)]] == [0.43, 1.05, 1.9]
assert [round(rt.idf(9, n), 2) for n in (6, 3, 1)] == [0.43, 1.05, 1.9]
assert round(2.2 / 2.2, 2) == 1.0 and round(4.4 / 3.2, 2) == 1.38 and round(22 / 11.2, 2) == 1.96
assert [round(rt.tf_part(t), 2) for t in (1, 2, 10)] == [1.0, 1.38, 1.96]
index = rt.inverted_index(rt.DOCS)
assert "who" not in index and "owns" not in index and dict(index["miso"]) == {3: 1}
assert len(rt.words(rt.DOCS[3])) == 7 and round(50 / 9, 1) == 5.6 and round(rt.tf_part(1, rel_length=7 / (50 / 9)), 2) == 0.9
s = rt.bm25_scores("who owns Miso").tolist()
assert round(s[3], 2) == 1.71 and sum(x > 0 for x in s) == 1
```

## The name
- **inverted index**: a document lists its words; the index lists each word's documents.
- **BM25**: Best Match scheme 25 of the Okapi search system (1994).

## Try it
```python
import retrieval as rt
index = rt.inverted_index(rt.DOCS)
print(dict(index["the"]), dict(index["cat"]), dict(index["miso"]))   # posting lists
for query in ["who owns Miso", "RX7 vacuum", "rug", "what circles our planet"]:
    scores = rt.bm25_scores(query)
    print(query, "->", [(rt.DOCS[d], round(scores[d].item(), 2)) for d in rt.keyword_search(query, 2)])
print([round(rt.tf_part(t), 2) for t in range(1, 11)])                # repeats saturate
# "rug" misses "cleans rugs"; the planet query finds nothing. Change: k1=0.1
# in tf_part. Predict how much a second match adds.
```

## Break it
- Score "RX7 vacuum" with `rt.bm25_scores("RX7 vacuum", b=0)`: predict whether the shorter "the RX7 vacuum cleans rugs" still wins, and why.

## Exercises
### posting-lists
Write `inverted_index(docs)`: for a list of documents, each already a list of words, return a dict mapping each word to its posting list, a dict `{document number: how many times the word appears there}`.

```python
def inverted_index(docs):
    ...
```
```python solution
def inverted_index(docs):
    index = {}
    for d, ws in enumerate(docs):
        for w in ws:
            index.setdefault(w, {})
            index[w][d] = index[w].get(d, 0) + 1
    return index
```
```python test
docs = [["the", "cat", "sat", "on", "the", "mat"], ["the", "dog", "chased", "the", "cat"], ["moon"]]
index = inverted_index(docs)
assert index is not None, "return the dict"
assert index["cat"] == {0: 1, 1: 1}, f"cat is in documents 0 and 1, once each: got {index['cat']}"
assert index["the"] == {0: 2, 1: 2}, "count repeats within a document"
assert index["moon"] == {2: 1} and "rug" not in index, "only words that appear get a posting list"
assert inverted_index([]) == {}
```
