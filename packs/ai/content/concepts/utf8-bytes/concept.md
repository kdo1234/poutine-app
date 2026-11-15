+++
slug = "utf8-bytes"
review = "draft"
name = "UTF-8 = '8-bit Unicode Transformation Format': a variable-length encoding that turns any Unicode text into a sequence of 8-bit bytes — 1 byte for plain ASCII characters (the American Standard Code for Information Interchange, the original 128-character set), up to 4 bytes for everything else (accented letters, other scripts, emoji). Every possible string becomes a plain list of small integers, with no separate 'unknown character' case."
roots = "ASCII (1963) gave every character one byte, but had room for only the 128 characters of English. Unicode (from 1991) assigned every character in every script its own number ('code point'); UTF-8 (1992) is the byte-level encoding that makes those numbers backward-compatible with plain ASCII."
code = ["utf8-bytes"]

[paper]
title = "Hello World or Καλημέρα κόσμε or こんにちは"
authors = ["Rob Pike", "Ken Thompson"]
venue = "USENIX Winter 1993 Technical Conference Proceedings"
year = 1993       # VERIFY: commonly cited year/venue for this paper describing UTF-8's design; exact page numbers not confirmed from primary sources.
arxiv = ""
doi = ""       # VERIFY: DOI not confirmed; this is a pre-DOI-era conference proceedings paper.
url = ""

[viz]
primitive = "tokens"
[viz.params]
mode = "bytes"
text = "café"

[[cards]]
type = "fact"
front = "Who designed UTF-8, and when?"
back = "Ken Thompson and Rob Pike, in September 1992, for Bell Labs' Plan 9 operating system."

[[cards]]
type = "name"
front = "Why is it called UTF-8?"
back = "'8-bit Unicode Transformation Format': it turns Unicode code points into a stream of 8-bit bytes — 1 byte for plain ASCII, up to 4 bytes for everything else."

[[cards]]
type = "predict"
front = "Predict: does the string 'café' (4 characters) encode to exactly 4 bytes in UTF-8?"
back = "No — 5 bytes. 'c', 'a', 'f' are 1 byte each (ASCII), but 'é' (code point U+00E9) needs 2 bytes. `text_to_bytes('café')` returns a 5-element list."

[[cards]]
type = "code"
front = "Complete `byte_length` so it returns how many UTF-8 bytes a string encodes to."
exercise = "utf8-byte-length"
back = "`len(text.encode('utf-8'))` — encode first, then take the length. That's exactly what `text_to_bytes` does before wrapping the result in `list(...)`."
+++

## Explain

Before a neural network can see a token, that token has to become numbers. GPT-2's tokenizer starts as far down as possible: not words, not characters, but raw bytes.

Python strings are sequences of Unicode code points — abstract identifiers like U+0041 for 'A' or U+1F40D for the snake emoji 🐍. To store or transmit text, those code points have to become concrete bytes, and UTF-8 is the rule for doing that: 1 byte for the 128 ASCII code points (0x00–0x7F), 2 bytes for the next 1,920 (covering accented Latin letters like 'é'), and up to 4 bytes for everything else, emoji included.

`text.encode("utf-8")` performs this conversion; wrapping the result in `list(...)` turns it into a plain Python list of integers, each in `0..255` — exactly what `text_to_bytes` does in the reference tokenizer. Because every Unicode string is valid UTF-8, this step never fails and never needs an "unknown character" fallback: there is no character UTF-8 cannot represent.

The reverse direction, `bytes_to_text`, joins the bytes back into a `bytes` object and calls `.decode("utf-8", errors="replace")`. The `errors="replace"` matters for a model: a network can generate any byte sequence, including ones that are not valid UTF-8 (say, the first byte of a 2-byte character with nothing following it). Rather than crash, `.decode` swaps in the placeholder character U+FFFD ('�') and keeps going.

Working in bytes rather than characters or words pays off in the next two concepts: it caps the alphabet at 256 possible symbols before any merging happens, no matter what language or script the training text uses. Byte-Pair Encoding — coming up in two concepts — builds a larger, more useful vocabulary on top of exactly this list of byte values.

## Math

UTF-8 assigns a byte-length to a Unicode code point $c$ based on which range it falls in:

$$
\mathrm{len}(c) = \begin{cases}
1 & 0 \le c \le \text{0x7F} \\
2 & \text{0x80} \le c \le \text{0x7FF} \\
3 & \text{0x800} \le c \le \text{0xFFFF} \\
4 & \text{0x10000} \le c \le \text{0x10FFFF}
\end{cases}
$$

Each range is exactly the set of code points that fit in the number of *payload* bits available: a 1-byte code point uses the 7 free bits of a single byte (`0xxxxxxx`), while an $n$-byte sequence spends its first few bits marking how many continuation bytes follow (`110xxxxx`, `10xxxxxx`, ...) — fewer payload bits per byte as $n$ grows, but more bytes to hold them.

For a string of code points $c_1, \dots, c_k$, the total byte length is

$$
\mathrm{byte\_length}(\text{text}) = \sum_{i=1}^{k} \mathrm{len}(c_i),
$$

which is exactly what `len(text.encode("utf-8"))` computes. The number of characters and the number of bytes are equal only when every character is ASCII ($\mathrm{len}(c_i) = 1$ for all $i$).

## Try it

```python
import gpt2_reference as ref

for word in ["cat", "café", "🐍"]:
    b = ref.text_to_bytes(word)
    print(f"{word!r}: {len(word)} chars -> {len(b)} bytes {b}")

# A lone continuation byte is invalid UTF-8 on its own -- errors="replace" saves us.
print(ref.bytes_to_text([0xC3]))
```

## Exercises

### utf8-byte-length
Complete `byte_length(text)` so it returns the number of bytes `text` takes up when encoded as UTF-8 — without using `text_to_bytes` itself.

```python
def byte_length(text):
    ...  # your code
```
```python solution
def byte_length(text):
    return len(text.encode("utf-8"))
```
```python test
assert byte_length("cat") == 3
assert byte_length("café") == 5  # 'é' is 2 bytes in UTF-8
assert byte_length("") == 0
assert byte_length("🐍") == 4  # an emoji outside the Basic Multilingual Plane needs 4 bytes
```
