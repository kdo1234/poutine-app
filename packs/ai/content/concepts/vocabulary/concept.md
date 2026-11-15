+++
slug = "vocabulary"
review = "draft"
name = "A vocabulary is nothing more than a Python `dict`: a hash table mapping each token id (an integer key) to the bytes it stands for. 'Vocabulary' is the NLP (natural language processing) term for this lookup table — the model's entire universe of possible tokens."
code = ["vocabulary"]

[paper]
title = "A New Method of Recording and Searching Information"
authors = ["Hans Peter Luhn"]
venue = "American Documentation, vol. 4, no. 1"
year = 1953
arxiv = ""
doi = "10.1002/asi.5090040104"
url = ""

[viz]
primitive = "tokens"
[viz.params]
mode = "bytes"
text = "hi"

[[cards]]
type = "fact"
front = "What data structure implements a 'vocabulary' in the reference tokenizer?"
back = "A plain Python `dict`: `self.vocab` maps each integer token id to the `bytes` object it represents (`self.vocab: dict[int, bytes]`)."

[[cards]]
type = "name"
front = "Why call a dict of id -> bytes a 'vocabulary'?"
back = "It's NLP's term for the model's full set of possible tokens — its 'words'. Here each entry pairs a token id with the raw bytes it decodes to, rather than an English word."

[[cards]]
type = "predict"
front = "Right after `self.vocab = {i: bytes([i]) for i in range(256)}` runs, before any merges are added, what is `len(self.vocab)`?"
back = "256 — one dict entry per possible byte value, `0` through `255`."

[[cards]]
type = "code"
front = "Complete `decode_ids` so it looks up each id in a `vocab: dict[int, bytes]`, joins the bytes, and decodes them as text."
exercise = "vocab-lookup"
back = "`b\"\".join(vocab[i] for i in ids).decode(\"utf-8\", errors=\"replace\")` — look up each id's bytes, concatenate, then decode exactly like `bytes_to_text`."
+++

## Explain

Every token id GPT-2 ever produces has to mean something concrete, and that meaning lives in one place: the vocabulary. In the reference tokenizer it's nothing fancier than a Python `dict`, `self.vocab`, mapping each integer id to the `bytes` it stands for — `dict[int, bytes]`.

It starts as simply as possible: `{i: bytes([i]) for i in range(256)}` gives every one of the 256 possible byte values its own id, 0 through 255. Since any UTF-8 text is a sequence of bytes (previous concept), these 256 entries alone are already enough to tokenize *any* string — one id per byte. More ids get added later, one per learned merge, by gluing two existing entries' bytes together; you'll see exactly how those merges get chosen in the next concept.

After all merges, one more id is reserved on purpose: `self.eot_id = 256 + len(merges)`, mapped to the special token `<|endoftext|>`, which marks the boundary between separate training documents. It never comes from ordinary text — the tokenizer assigns it directly, at the very end of the id range — so the model can learn "a new document is starting here" as a distinct, unambiguous signal.

`self.vocab_size = len(self.vocab)` is just the size of this dict: how many distinct tokens the model can ever output. There's a second lookup table in the tokenizer too — `merges`, mapping a *pair* of ids to a new id, used for encoding — but "the vocabulary" specifically means this id-to-bytes table, used for decoding.

Using a `dict` rather than, say, a list of `(id, bytes)` pairs is deliberate: dict lookups don't get slower as the vocabulary grows (see Math), which matters once `vocab_size` reaches the tens of thousands GPT-2 actually uses.

## Math

A Python `dict` is a hash table: looking up `vocab[i]` costs $O(1)$ time on average, regardless of how many entries `vocab` holds — the hash of key `i` tells Python almost exactly where to look, instead of scanning every entry one by one, which a list of `(id, bytes)` pairs would need ($O(n)$).

The vocabulary itself is a function $f : \{0, 1, \dots, |V|-1\} \to \{0,1\}^*$ from token ids to byte strings. It starts as the identity on single bytes,

$$
f(i) = \mathrm{bytes}([i]), \qquad 0 \le i \le 255,
$$

so the first 256 ids are exactly the 256 possible byte values. Each merge (next concept) adds one new id whose bytes are the concatenation of two existing entries' bytes, and one id is reserved for `<|endoftext|>`. After $m$ merges, the vocabulary size is

$$
|V| = 256 + m + 1.
$$

$f$ is injective — two different ids never map to the same bytes — but not surjective onto all byte strings, since most byte strings never get their own id.

## Try it

```python
vocab = {i: bytes([i]) for i in range(256)}
merges = [((104, 105), 256), ((256, 33), 257)]  # pretend "h"+"i", then "hi"+"!"
for (a, b), new_id in merges:
    vocab[new_id] = vocab[a] + vocab[b]
    print(f"after merge {new_id}: vocab_size={len(vocab)}  vocab[{new_id}]={vocab[new_id]}")

print("decode [104, 105, 33]:", (vocab[104] + vocab[105] + vocab[33]).decode())
```

## Exercises

### vocab-lookup
Complete `decode_ids(vocab, ids)`: look up each id in `vocab` (a `dict[int, bytes]`), concatenate the bytes in order, and decode the result as UTF-8 text.

```python
def decode_ids(vocab, ids):
    ...  # your code
```
```python solution
def decode_ids(vocab, ids):
    return b"".join(vocab[i] for i in ids).decode("utf-8", errors="replace")
```
```python test
vocab = {i: bytes([i]) for i in range(256)}
vocab[256] = "café".encode("utf-8")  # a pretend merged token, like BPE (byte-pair encoding) would add

assert decode_ids(vocab, [104, 105]) == "hi"
assert decode_ids(vocab, [256]) == "café"
assert decode_ids(vocab, []) == ""
# 0xC3 alone is half of a 2-byte UTF-8 sequence -- invalid on its own.
assert decode_ids(vocab, [0xC3]) == "�"
```
