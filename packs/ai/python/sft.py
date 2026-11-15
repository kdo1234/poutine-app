"""
sft.py -- Phase 3: how a text-continuer is taught to CHAT, shown on hand-sized toys.

A pretrained model only continues text. Supervised fine-tuning (SFT) teaches it a
CONVERSATION FORMAT: "a user turn, then an assistant turn, then stop". Three ideas:

  1. Chat template: special tokens mark who is speaking and where a turn ends.
  2. SFT: ordinary next-token training, but on (question, answer) conversations.
  3. Loss masking: only the ASSISTANT's tokens count in the loss. The model should learn
     to write answers, not to predict the user's questions.

Nothing here loads a trained model or runs a training run. The tokenizer is a word-level
toy (17 ids, every one checkable by hand) and the model is a randomly initialised
1-layer GPT from gpt2_reference.py. One SFT step is shown; a real run repeats it
thousands of times on a real pretrained model.

    python packs/ai/python/sft.py               # real torch
    python packs/ai/python/sft.py --minitorch   # the numpy torch used in the app
"""

import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if __name__ == "__main__" and "--minitorch" in sys.argv:
    import minitorch
    minitorch.install()  # from here on, `import torch` gives minitorch

import torch  # noqa: E402
from torch.nn import functional as F  # noqa: E402

import gpt2_reference as ref  # noqa: E402


# =====================================================================================
# Part 0 -- The toys: a word-level tokenizer and a tiny random GPT
# =====================================================================================

# Four Shakespeare-flavoured question/answer pairs. Words are separated by spaces so the
# toy tokenizer can split on whitespace: "who is romeo ?" -> ["who", "is", "romeo", "?"].
QA_PAIRS = [
    ("who is romeo ?", "a montague ."),
    ("who is juliet ?", "a capulet ."),
    ("where is verona ?", "in italy ."),
    ("who wrote it ?", "shakespeare ."),
]
EOT = "<|endoftext|>"


class WordTokenizer:
    """A toy stand-in for BPE: one id per whitespace-separated word, plus <|endoftext|>
    as the last id. Same interface as gpt2_reference.Tokenizer (encode, decode,
    vocab_size, eot_id), small enough to check every id by hand."""

    def __init__(self, words):
        self.words = list(words) + [EOT]
        self.ids = {w: i for i, w in enumerate(self.words)}
        self.vocab_size = len(self.words)
        self.eot_id = self.ids[EOT]

    def encode(self, text):
        return [self.ids[w] for w in text.split()]

    def decode(self, ids):
        return " ".join(self.words[i] for i in ids)


def toy_tokenizer(pairs=QA_PAIRS):
    """Every word of the QA pairs, sorted: 16 words + <|endoftext|> = 17 ids."""
    return WordTokenizer(sorted({w for q, a in pairs for w in (q + " " + a).split()}))


def tiny_gpt(vocab_size, seed=0):
    """A randomly initialised 1-layer GPT: 8-dim vectors, 2 heads, 32-token context.
    Untrained, so its outputs are meaningless -- it is here for the shapes and data flow."""
    torch.manual_seed(seed)
    return ref.GPT(ref.GPTConfig(block_size=32, vocab_size=vocab_size, n_layer=1, n_head=2,
                                 n_embd=8, dropout=0.0))


# =====================================================================================
# Part 1 -- Chat template: special tokens for "who is speaking"
# =====================================================================================

# A chat is flattened into ONE token sequence. Special tokens mark the structure:
#
#   <|user|>who is juliet ?<|end|><|assistant|>a capulet .<|end|>
#
# They must be SINGLE tokens that ordinary text can never produce; otherwise a user
# could type "<|assistant|>" and forge a turn. So we GROW the vocabulary: the three new
# tokens get the next free ids (17, 18, 19 for the toy's 17), and the embedding
# table gets three new rows. (Real models reserve spare ids up front for this.)
# <concept:chat-template>
USER, ASSISTANT, END = "<|user|>", "<|assistant|>", "<|end|>"
# </concept:chat-template>
SPECIAL_TOKENS = [USER, ASSISTANT, END]


class ChatTokenizer:
    """A base tokenizer + chat special tokens with ids after the old vocabulary."""

    def __init__(self, base):
        self.base = base
        # <concept:chat-template>
        self.special = {s: base.vocab_size + i for i, s in enumerate(SPECIAL_TOKENS)}
        # </concept:chat-template>
        self.special_by_id = {i: s for s, i in self.special.items()}
        self.vocab_size = base.vocab_size + len(SPECIAL_TOKENS)       # 17 + 3 = 20
        self.user_id, self.assistant_id, self.end_id = (self.special[s] for s in SPECIAL_TOKENS)
        self._split = re.compile("(" + "|".join(re.escape(s) for s in SPECIAL_TOKENS) + ")")

    def encode(self, text):
        """Special-token strings become their single id; everything else goes to the base."""
        ids = []
        for part in self._split.split(text):
            if part in self.special:
                ids.append(self.special[part])
            elif part:
                ids.extend(self.base.encode(part))
        return ids

    def decode(self, ids):
        out, run = [], []
        for i in ids:
            if i in self.special_by_id:
                out.append(self.base.decode(run) + self.special_by_id[i])
                run = []
            else:
                run.append(i)
        return "".join(out) + self.base.decode(run)


def format_chat(question, answer=None):
    """One user turn and (optionally) the assistant's reply, as template text.
    Without an answer the text ends at "<|assistant|>": the cue for the model to reply."""
    # <concept:chat-template>
    text = USER + question + END + ASSISTANT
    return text if answer is None else text + answer + END
    # </concept:chat-template>


def add_token_rows(model, n_new):
    """A copy of `model` whose (V, C) embedding (= tied output layer) has n_new extra rows.
    New rows start at the MEAN of the old rows plus a little noise: an "average token",
    so the new ids begin with ordinary-sized logits instead of random ones."""
    old = model.config
    config = ref.GPTConfig(**{**old.__dict__, "vocab_size": old.vocab_size + n_new})
    bigger = ref.GPT(config)
    state = model.state_dict()
    W = state["wte.weight"]                                        # (V, C)
    # <concept:chat-template>
    new_rows = W.mean(dim=0, keepdim=True) + 0.02 * torch.randn(n_new, W.size(1))  # (n_new, C)
    W = torch.cat([W, new_rows], dim=0)                            # (V + n_new, C)
    # </concept:chat-template>
    state["wte.weight"] = W
    state["lm_head.weight"] = W       # tied: both names hold the same matrix
    bigger.load_state_dict(state)
    return bigger


# =====================================================================================
# Part 2 -- SFT data: conversations -> (input, target) pairs with a loss mask
# =====================================================================================

# <concept:loss-masking>
def build_example(tok, question, answer):
    """One conversation -> (input ids, target ids). Targets are the inputs shifted left by
    one, as in pretraining, EXCEPT that every target that is not part of the assistant's
    reply is replaced by -1, meaning "no loss here"."""
    # <concept:sft>
    prompt = tok.encode(format_chat(question))       # <|user|> q <|end|> <|assistant|>
    reply = tok.encode(answer + END)                 # answer tokens ... <|end|>
    ids = prompt + reply
    x = ids[:-1]
    # Position t predicts ids[t + 1]. The first len(prompt) - 1 targets are prompt tokens
    # (the question): masked. The rest are the reply, INCLUDING the final <|end|>, so the
    # model also learns WHEN TO STOP.
    y = [-1] * (len(prompt) - 1) + reply
    # </concept:sft>
    return x, y
# </concept:loss-masking>


def build_batch(tok, pairs, pad_id):
    """Stack examples into (B, T) tensors, padding at the END. Padding inputs use any real
    id (pad_id); their targets are -1, so padding is masked out like the prompt. Causal
    attention means real tokens never see the padding that comes after them."""
    examples = [build_example(tok, q, a) for q, a in pairs]
    T = max(len(x) for x, _ in examples)
    xs = [x + [pad_id] * (T - len(x)) for x, _ in examples]
    ys = [y + [-1] * (T - len(y)) for _, y in examples]
    return torch.tensor(xs, dtype=torch.long), torch.tensor(ys, dtype=torch.long)


# <concept:loss-masking>
def masked_lm_loss(logits, targets):
    """Cross-entropy averaged over the positions whose target is not -1.

    logits: (B, T, V), targets: (B, T) with -1 = "ignore". We compute the loss at EVERY
    position (reduction="none"), multiply by a 0/1 mask, and divide by the number of 1s.
    (PyTorch can do the same with F.cross_entropy(..., ignore_index=-1); writing the mask
    out shows exactly what that option does. Its default is ignore_index=-100, which is why
    real libraries mark skipped targets with -100: the same idea, a different number.)"""
    B, T, V = logits.size()
    mask = (targets != -1).float()                   # (B, T): 1 = assistant token, learn it
    safe = targets.clamp(min=0)                      # -1 is not a class id; 0 is a harmless
                                                     # stand-in (its loss is multiplied by 0)
    per_token = F.cross_entropy(logits.view(B * T, V), safe.view(B * T),
                                reduction="none").view(B, T)   # (B, T): -log p(target)
    return (per_token * mask).sum() / mask.sum()
# </concept:loss-masking>


def sft_step(model, optimizer, x, y):
    """ONE supervised fine-tuning step: exactly a pretraining step, with the masked loss.
    A real SFT run repeats this for thousands of steps over many conversations."""
    logits, _ = model(x)                             # (B, T, V); no targets -> no built-in loss
    # <concept:sft>
    loss = masked_lm_loss(logits, y)
    # </concept:sft>
    optimizer.zero_grad(set_to_none=True)
    loss.backward()                                  # masked positions get zero gradient
    optimizer.step()
    return loss.item()


def chat(model, tok, question, max_new_tokens=8):
    """Format the question with the template, then generate greedily until <|end|>."""
    ids = tok.encode(format_chat(question))
    idx = torch.tensor([ids], dtype=torch.long)
    out = ref.generate(model, idx, max_new_tokens, greedy=True, stop_at=tok.end_id)
    reply = out[0].tolist()[len(ids):]
    if reply and reply[-1] == tok.end_id:
        reply = reply[:-1]
    return tok.decode(reply)


def main():
    base_tok = toy_tokenizer()
    tok = ChatTokenizer(base_tok)
    model = add_token_rows(tiny_gpt(base_tok.vocab_size), len(SPECIAL_TOKENS))
    print(f"vocab {base_tok.vocab_size} -> {tok.vocab_size}: {tok.special}")
    x, y = build_example(tok, *QA_PAIRS[1])
    print("template:", repr(format_chat(*QA_PAIRS[1])))
    print("inputs :", x)
    print("targets:", y, " (-1 = masked)")
    xb, yb = build_batch(tok, QA_PAIRS, pad_id=base_tok.eot_id)
    optimizer = torch.optim.AdamW([{"params": list(model.parameters()), "weight_decay": 0.0}],
                                  lr=1e-2, betas=(0.9, 0.95), eps=1e-8)
    print("masked loss over 3 single steps:",
          [round(sft_step(model, optimizer, xb, yb), 3) for _ in range(3)])


if __name__ == "__main__":
    main()
