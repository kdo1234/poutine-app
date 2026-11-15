+++
slug = "sft"
tier = "core"
review = "checked"
code = ["sft"]

why = "This is the first post-training stage: it teaches the model the shape of a helpful answer."
key_points = ["Train on example chats with the ordinary next-token loss", "Mask the question so only the reply's tokens count", "Including the final end marker teaches the model when to stop"]

[pretest]
question = "In supervised fine-tuning, does the model also learn to predict the user's question?"
answer = "No; only the assistant's reply counts toward the loss."

[mistake]
wrong = "SFT is where the model learns most of what it knows, from the example answers."
right = "The knowledge comes from pretraining; a few thousand example chats mainly teach the reply format and when to stop."

[paper]
title = "Training language models to follow instructions with human feedback"
authors = ["Long Ouyang", "Jeff Wu", "et al."]
venue = "Advances in Neural Information Processing Systems 35 (NeurIPS 2022)"
year = 2022
arxiv = "2203.02155"
doi = "10.52202/068431-2011"
url = ""

[viz]
primitive = "matrix"
[viz.params]
data = [[0, 0, 0, 0, 0, 0, 1, 1, 1, 1]]
rowLabels = ["counts in loss"]
colLabels = ["who", "is", "juliet", "?", "<|end|>", "<|assistant|>", "a", "capulet", ".", "<|end|>"]
caption = "One column per prediction, labelled with the token it must predict. 1 = counts toward the loss; 0 = masked. Only the assistant's reply counts, including its closing <|end|>."

[[cards]]
id = "why-mask-question-s-positions"
type = "why"
front = "Why mask the question's positions out of the SFT loss?"
back = "So the model practises writing answers, not predicting what users will ask."

[[cards]]
id = "predict-chat-gives-10-predictions"
type = "predict"
front = "A chat gives 10 predictions; 4 are the assistant's reply. How many count toward the loss?"
back = "4: the reply's tokens, including its closing `<|end|>`."

[[cards]]
id = "bug-masked-loss-runs-but"
type = "bug"
front = "This masked loss runs, but short answers barely train. Fix it?"
exercise = "masked-lm-loss"
back = "Divide by the counted positions, `mask.sum()`, not by every position."

[[explainers]]
title = "Reinforcement Learning from Human Feedback: Instruction Fine-Tuning"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/04-instruction-tuning"
kind = "article"
note = "What instruction data looks like, how it is formatted, and practical best practices."

[[explainers]]
title = "SFT Trainer: Train on assistant messages only"
by = "Hugging Face TRL docs"
url = "https://huggingface.co/docs/trl/en/sft_trainer#train-on-assistant-messages-only"
kind = "docs"
note = "Figure highlights which tokens count in the loss; the real library switch for our mask."
+++

## In one sentence
Supervised fine-tuning (SFT) trains a pretrained model on example conversations, scoring only the assistant's words, so it learns to answer in chat format.

## Picture it
A fluent writer studies a company's past replies to customers: they already write well; now they learn the house format. Breaks down where: the writer knows why a reply is good; the model only imitates the examples' words.

## How it works
Each example chat is flattened with the chat template, then trained with the ordinary next-token loop, with one change: the **loss mask**. Every position still predicts its next token; only predictions of the assistant's reply, including its closing `<|end|>`, count. Targets that fall inside the prompt become −1, meaning "skip":
```
y = [-1] * (len(prompt) - 1) + reply
```
(The first token is never a target, hence the − 1.) So the model practises answers, not users' questions, and learns when to stop. The loss averages over the counted positions only.

## Worked example
`<|user|> who is juliet ? <|end|> <|assistant|> a capulet . <|end|>`: 11 tokens, so 10 predictions.
Target ids: `[-1, -1, -1, -1, -1, -1, 2, 3, 0, 19]`: the 6 predictions of `who` … `<|assistant|>` are masked; 4 count (`a`, `capulet`, `.`, `<|end|>`).
Say the four counted losses are 0.5, 1.0, 0.25, 0.25. Their sum is 2.0.
Loss = 2.0 / 4 = 0.5. Divide by the 4 counted positions, not by all 10 (which would give 0.2).
```python check
import sft
tok = sft.ChatTokenizer(sft.toy_tokenizer())
x, y = sft.build_example(tok, "who is juliet ?", "a capulet .")
assert len(x) == 10 and y == [-1, -1, -1, -1, -1, -1, 2, 3, 0, 19]
counted = [t for t in y if t != -1]
losses = [0.5, 1.0, 0.25, 0.25]
assert len(counted) == len(losses) == 4 and sum(losses) == 2.0
assert sum(losses) / len(counted) == 0.5 and sum(losses) / len(y) == 0.2
```

## The name
- **supervised**: people wrote the target answers; pretraining is "self-supervised" (text is its own target).
- **instruction tuning**: roughly SFT.
- **mask**: causal masks hide the future; the loss mask hides the question.
- **−1**: our "skip" marker; libraries write −100 (PyTorch's default `ignore_index`).

## Try it
```python
import sft
tok = sft.ChatTokenizer(sft.toy_tokenizer())
x, y = sft.build_example(tok, "who is juliet ?", "a capulet .")
print("inputs :", tok.decode(x))
print("targets:", y)                              # -1 = masked, not counted
logits = torch.zeros(1, len(x), tok.vocab_size)   # a know-nothing guess: all 20 tokens equal
loss = sft.masked_lm_loss(logits, torch.tensor([y]))
print(f"masked loss = {loss.item():.3f}")        # log(20): a 1-in-20 guess on each counted token
```

## Break it
- Drop the mask so the question counts too. What extra, unwanted skill does the model now practise?
- Mask the final `<|end|>` as well. What does the model fail to learn?

## Exercises

### masked-lm-loss
This `masked_lm_loss` has a bug: answers that are short compared with their question barely train. `logits` is `(B, T, V)`; `targets` is `(B, T)` with −1 marking positions to skip. Fix it so the loss averages only over the counted positions.

```python
def masked_lm_loss(logits, targets):
    B, T, V = logits.size()
    mask = (targets != -1).float()                 # 1 = assistant token, counts
    safe = targets.clamp(min=0)                    # -1 isn't a token id; its loss is zeroed below
    per_token = F.cross_entropy(logits.view(B * T, V), safe.view(B * T),
                                reduction="none").view(B, T)
    return (per_token * mask).sum() / (B * T)
```
```python solution
def masked_lm_loss(logits, targets):
    B, T, V = logits.size()
    mask = (targets != -1).float()
    safe = targets.clamp(min=0)
    per_token = F.cross_entropy(logits.view(B * T, V), safe.view(B * T),
                                reduction="none").view(B, T)
    return (per_token * mask).sum() / mask.sum()
```
```python test
torch.manual_seed(0)
B, T, V = 2, 3, 4
logits = torch.randn(B, T, V)
targets = torch.tensor([[2, 3, -1], [-1, 1, 0]], dtype=torch.long)

# Same as plain cross-entropy over only the counted positions.
keep = targets.view(-1) != -1
expected = F.cross_entropy(logits.view(B * T, V)[keep], targets.view(-1)[keep])
assert torch.allclose(masked_lm_loss(logits, targets), expected, atol=1e-5)

# Edge case: a whole row masked still averages over only the positions left.
targets2 = torch.tensor([[-1, -1, -1], [0, 1, 2]], dtype=torch.long)
keep2 = targets2.view(-1) != -1
expected2 = F.cross_entropy(logits.view(-1, V)[keep2], targets2.view(-1)[keep2])
assert torch.allclose(masked_lm_loss(logits, targets2), expected2, atol=1e-5)
```
