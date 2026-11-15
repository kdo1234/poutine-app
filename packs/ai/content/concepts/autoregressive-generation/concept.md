+++
slug = "autoregressive-generation"
tier = "core"
review = "checked"
code = ["autoregressive-generation"]

why = "A model predicts one token; writing 'mat .' after 'the cat sat on the' means looping that prediction."
key_points = ["Run the model and keep only the last position's scores", "Pick one token, append it, and repeat", "Stop at the end-of-text token or a length limit"]

[pretest]
question = "After a token is picked, where does it go?"
answer = "It is appended to the input for the next prediction."

[mistake]
wrong = "The model plans the whole reply first, then types it out word by word."
right = "Each token is a separate run that sees only the text so far. Once 'mat' is picked, nothing goes back to change it."

[paper]
title = "On a Method of Investigating Periodicities in Disturbed Series, with Special Reference to Wolfer's Sunspot Numbers"
authors = ["G. Udny Yule"]
venue = "Philosophical Transactions of the Royal Society of London, Series A"
year = 1927
arxiv = ""
doi = "10.1098/rsta.1927.0007"
url = "https://doi.org/10.1098/rsta.1927.0007"

[viz]
primitive = "tokens"
[viz.params]
mode = "generate"
text = "ROMEO:\nArt thou art nothing: but now, I am about\nTo whom help with my swords and his wife,"

[[cards]]
id = "order-s-correct-order-generation"
type = "order"
front = "What's the correct order of one generation step's four actions?"
items = ["run the model on the sequence so far", "take the last position's logits", "pick a token from the last row", "append the chosen id"]
back = "Run the model, slice the last row, pick, append, repeat."

[[cards]]
id = "name-break-down-autoregressive-auto"
type = "name"
front = "Break down \"autoregressive\": what do \"auto\" and \"regress\" mean here?"
back = "Auto = self; regress = predict from other values — predicting from its own past output."

[[cards]]
id = "predict-predict-happens-if-loop"
type = "predict"
front = "Predict: what happens if the loop never checks for the end-of-text token?"
back = "It keeps generating past the natural end, sampling whatever tends to follow a document boundary."

[[explainers]]
title = "The Illustrated GPT-2 (Visualizing Transformer Language Models)"
by = "Jay Alammar"
url = "https://jalammar.github.io/illustrated-gpt2/"
kind = "article"
note = "Animated GIFs show each output token appended to the input and fed back in."

[[explainers]]
title = "nanoGPT model.py, generate()"
by = "Andrej Karpathy"
url = "https://github.com/karpathy/nanoGPT/blob/master/model.py#L306"
kind = "code"
note = "About 20 lines: crop, forward, last row, temperature, top-k, multinomial, append, repeat."
+++

## In one sentence
Generation loops: run the model on the text so far, take the next-token probabilities, pick one, append it, repeat.

## Picture it
Like finishing your own sentence, then treating that finished bit as the start of the next one, over and over. Breaks down where: a person can plan ahead; the model commits to one token at a time and never goes back.

## How it works
```python
for _ in range(max_new_tokens):
    logits, _ = model(idx)                  # scores for the whole sequence so far
    logits = logits[:, -1, :]               # keep only the next-token row
    idx_next = sample_next(logits)          # pick one token
    idx = torch.cat([idx, idx_next], dim=1) # glue it onto the sequence
    if idx_next.item() == stop_at: break    # stop at end-of-text
```
`sample_next` is greedy or sampling, from the previous two pages. The new token becomes part of the input for the *next* prediction. The loop ends after `max_new_tokens` or at the end-of-text token, a special token that marks where a document ends. Each step reruns the model on the whole sequence, though only the last row is used; a cache (three pages on) removes that waste.

## Worked example
Prompt: "the cat sat on the". Vocabulary: mat, rug, moon, "." (end of text).
Step 1: logits mat 2, rug 1, moon 0.1, "." −1 → greedy picks mat.
Step 2, input now "the cat sat on the mat": mat 0.5, rug 0.2, moon −1, "." 3 → picks ".", so stop.
Output: "the cat sat on the mat ."
```python check
vocab = ["mat", "rug", "moon", "."]
step1 = [2, 1, 0.1, -1]
step2 = [0.5, 0.2, -1, 3]
text = "the cat sat on the".split()
for logits in (step1, step2):
    text.append(vocab[logits.index(max(logits))])
assert " ".join(text) == "the cat sat on the mat ."
```

## The name
- **autoregressive**: predicts the next value in a sequence from that same sequence's own past values — a 1920s statistics term, not new to deep learning.
- **inference**: running a trained model to get outputs; no reasoning implied.

## Try it
```python
import lab
samples = lab.snapshot("samples")
print("untrained:", repr(samples["untrained"][:70]))
trained = next(s for s in samples["trained"] if s["temperature"] == 1.0)
print("trained:  ", repr(trained["text"][:70]))
```

## Break it
- Append the chosen token twice instead of once each step — what happens to the sequence length and the output?
- Feed the model a fixed prompt but never append anything — what does every step predict?
