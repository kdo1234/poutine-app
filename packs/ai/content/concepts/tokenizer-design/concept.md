+++
slug = "tokenizer-design"
tier = "core"
review = "draft"
code = ["tokenizer-design"]

why = "The vocabulary size sets how long every sequence is and how big the model's first and last layers are."
key_points = ["Bigger vocabulary: fewer tokens, but more weights and rarer tokens", "SentencePiece keeps spaces as ▁ and trains BPE or unigram", "Byte fallback spells any unknown character as UTF-8 bytes"]

[pretest]
question = "You quadruple a model's vocabulary. Besides the token list, what else grows?"
answer = "The embedding table and the output layer: one row each per entry."

[mistake]
wrong = "A bigger vocabulary is always better: fewer tokens per text, so a cheaper model."
right = "Each entry adds an embedding row and an output column, and rarer entries get too few training updates to learn well."

[paper]
title = "SentencePiece: A simple and language independent subword tokenizer and detokenizer for Neural Text Processing"
authors = ["Taku Kudo", "John Richardson"]
venue = "EMNLP 2018 (system demonstrations)"
year = 2018
arxiv = "1808.06226"
doi = ""
url = ""

[viz]
primitive = "line"
[viz.params]
axes = { x = "BPE merges learned (toy tokenizer)", y = "tokens for the whole training text" }
[[viz.params.series]]
label = "tokens for 1,461 bytes of cat sentences"
x = [0, 32, 64, 128, 256]
y = [1461, 746, 605, 413, 343]
points = [
  { x = 32, y = 746, label = "each token used 12.9 times" },
  { x = 256, y = 343, label = "4 times shorter, but each token used only 6.4 times" },
]

[[cards]]
id = "predict-4-096-numbers-per"
type = "predict"
front = "With 4,096 numbers per row, a vocabulary grows from 50,000 to 200,000. How many more embedding numbers?"
back = "About 614 million: 150,000 more rows × 4,096; double that if the output layer isn't shared."

[[cards]]
id = "why-tokenizer-byte-fallback-never"
type = "why"
front = "Why does a tokenizer with byte fallback never need an \"unknown\" token?"
back = "Every character is 1–4 UTF-8 bytes, and all 256 byte values are pieces."

[[cards]]
id = "code-write-byte-fallback-text"
type = "code"
front = "Write `byte_fallback(text, vocab)`: known characters stay one piece; others become `<0xC3>`-style byte pieces."
exercise = "byte-fallback"
back = "For each character: `[ch]` if it's in `vocab`, else `f\"<0x{b:02X}>\"` for each byte of `ch.encode(\"utf-8\")`."

[[explainers]]
title = "Unigram tokenization"
by = "Hugging Face LLM Course"
url = "https://huggingface.co/learn/llm-course/chapter6/7"
kind = "course"
note = "Unigram training by hand: start big, drop the pieces that hurt the loss least, then code it."

[[explainers]]
title = "SentencePiece"
by = "Google (Taku Kudo)"
url = "https://github.com/google/sentencepiece"
kind = "code"
note = "The library itself: the ▁ space symbol, BPE and unigram training, and options like byte fallback."
+++

## In one sentence
Tokenizer design picks the vocabulary size and the cutting rules: bigger vocabularies mean shorter sequences, but bigger weight tables and rarer tokens.

## Picture it
A shorthand book: more squiggles, fewer strokes per page, but a thicker book whose rare squiggles barely get practised. Breaks down where: the book is two weight tables; practice is training updates.

## How it works
Each vocabulary entry costs an embedding row and an output-layer column. More entries cover more text per token: attention compares fewer tokens; the context holds more text. But extra entries are rarer, so they train less. Today: GPT-2 50,257; Llama 3 128,256; Gemma 256,000; GPT-4o about 200,000.

SentencePiece (2018) reads raw text, writing spaces as a visible `▁`. It trains BPE or unigram: start with many pieces, drop those missed least, encode with the likeliest split. Byte fallback writes a missing character as its UTF-8 bytes. Pre-split rules, like cutting between digits, are levers too.

## Worked example
At 4,096 numbers per row, 50,257 rows hold 205,852,672 numbers; 200,000 rows hold 819,200,000. An unshared output layer doubles it: 1,638,400,000.
Toy BPE on 1,461 bytes of cat sentences: with 32 merges, "the cat sat on the mat" is 7 tokens and the text 746; each token is used 12.9 times.
With 256 merges: 6 and 343 tokens, but each token is used only 6.4 times.
For real: Llama 3's 128K vocabulary gives up to 15% fewer tokens than Llama 2's 32,000 (Meta, 2024).
Byte fallback with pieces c, a, f: "café" → c · a · f · <0xC3> · <0xA9>.
```python check
import tokens_positions as tp
assert tp.embedding_params(50_257, 4096) == 205_852_672 and tp.embedding_params(200_000, 4096) == 819_200_000
assert tp.embedding_params(200_000, 4096, tied=False) == 1_638_400_000 and len(tp.CORPUS.encode()) == 1461
rows = tp.vocab_sweep((32, 256))
assert rows == [(32, 7, 746, 12.9), (256, 6, 343, 6.4)]
assert tp.VOCAB_SIZES["Llama 3"] == 128_256 and tp.VOCAB_SIZES["Llama 2"] == 32_000
assert tp.byte_fallback("café", set("caf")) == ["c", "a", "f", "<0xC3>", "<0xA9>"]
```

## The name
- **SentencePiece**: a library, not a method; it trains BPE or unigram on raw text.
- **unigram**: each piece scored alone, ignoring neighbours.
- **byte fallback**: a missing character falls back to its bytes.

## Try it
```python
import tokens_positions as tp
for merges, sent, text, uses in tp.vocab_sweep((0, 32, 128, 256)):
    print(f"{merges:3} merges: sentence {sent} tokens, text {text}, each token used {uses}x")
for vocab in (50_257, 128_256, 256_000):
    print(f"{vocab:,} rows x 4,096 = {tp.embedding_params(vocab, 4096):,} numbers")
print(tp.sp_text("the cat sat"))
print(tp.byte_fallback("café 🐱", set("caf ")))
logp = {"c": -4.0, "a": -4.0, "t": -4.0, "s": -3.0, "cat": -5.0, "at": -4.5}
print("unigram:", tp.unigram_split("cats", logp))
# Change: make "cat" cost -9.0. Predict the unigram split of "cats" now.
```

## Break it
- Drop byte fallback: with only the pieces c, a, f, what can a tokenizer do with "café"? Old tokenizers emitted an "unknown" token.
- Run `tp.vocab_sweep((512,))`: why can't more merges shorten the text further once every word is one token?

## Exercises

### byte-fallback
Write `byte_fallback(text, vocab)`: `vocab` is a set of known characters. Each known character is its own piece; any other character becomes one piece per UTF-8 byte, written like `<0xC3>` (two capital hex digits). Return the list of pieces.

```python
def byte_fallback(text, vocab):
    ...
```
```python solution
def byte_fallback(text, vocab):
    out = []
    for ch in text:
        if ch in vocab:
            out.append(ch)
        else:
            out += [f"<0x{b:02X}>" for b in ch.encode("utf-8")]
    return out
```
```python test
got = byte_fallback("café", set("caf"))
assert got is not None, "return a list of pieces"
assert got == ["c", "a", "f", "<0xC3>", "<0xA9>"], f"é is 2 bytes: got {got}"
assert byte_fallback("cat", set("cat")) == ["c", "a", "t"]
assert byte_fallback("", set("abc")) == [], "empty text, no pieces"
assert byte_fallback("🐱", set()) == ["<0xF0>", "<0x9F>", "<0x90>", "<0xB1>"], "an emoji is 4 bytes"
assert byte_fallback("\n", set()) == ["<0x0A>"], "two hex digits, with a leading zero"
```
