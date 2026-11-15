+++
slug = "chat-template"
tier = "core"
review = "checked"
code = ["chat-template"]

why = "The model only continues text, so a conversation must be flattened into one sequence with clear turn markers."
key_points = ["A chat is flattened into one token sequence with marker tokens", "Marker tokens get new ids that ordinary text can never produce", "Stopping the text after the assistant marker prompts a reply"]

[pretest]
question = "If a user types '<|assistant|>' in a message, does it become the special marker token?"
answer = "No; typed text is never turned into special token ids."

[mistake]
wrong = "The model has a built-in chat mode that knows which messages are mine and which are its own."
right = "It sees one flat token stream; it only learned from examples that text after `<|assistant|>` is its turn to write."

[paper]
title = "ChatML (Chat Markup Language)"
authors = ["OpenAI"]
venue = "OpenAI API / Cookbook documentation"    # VERIFY: exact canonical document and URL not independently confirmed from a primary source here; ChatML has no peer-reviewed paper.
year = 2023
arxiv = ""
doi = ""
url = ""       # VERIFY: leaving blank rather than guessing a specific doc URL.

[viz]
primitive = "tokens"
[viz.params]
mode = "bpe"
tokens = ["<|user|>", "who", " is", " juliet", " ?", "<|end|>", "<|assistant|>", "a", " capulet", " .", "<|end|>"]

[[cards]]
id = "why-must-assistant-reserved-token"
type = "why"
front = "Why must `<|assistant|>` be one reserved token id, not the typed text \"assistant:\"?"
back = "Otherwise a user could type it and forge a fake assistant turn."

[[cards]]
id = "predict-prompt-ends-right-after"
type = "predict"
front = "A prompt ends right after `<|assistant|>`. What does the model generate, and when does it stop?"
back = "The reply, then `<|end|>`, which the generation loop treats as stop."

[[cards]]
id = "order-put-pieces-flattened-training"
type = "order"
front = "Put the pieces of one flattened training chat in order?"
items = ["<|user|>", "the question", "<|end|> (closes the question)", "<|assistant|>", "the answer", "<|end|> (closes the answer)"]
back = "<|user|>, question, <|end|>, <|assistant|>, answer, <|end|>."

[[explainers]]
title = "Chat templates"
by = "Hugging Face Transformers docs"
url = "https://huggingface.co/docs/transformers/en/chat_templating"
kind = "docs"
note = "Same chat rendered in two models' formats; shows add_generation_prompt ending on the assistant marker."

[[explainers]]
title = "Chat Templates: An End to the Silent Performance Killer"
by = "Matthew Carrigan (Hugging Face)"
url = "https://huggingface.co/blog/chat-templates"
kind = "article"
note = "Why a mismatched template quietly degrades answers with no error message."

[[explainers]]
title = "Reinforcement Learning from Human Feedback: Instruction Fine-Tuning"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/04-instruction-tuning#chat-templates-and-the-structure-of-instructions"
kind = "article"
note = "Shows how real chat templates lay out system, user and assistant turns."
+++

## In one sentence
A chat template flattens a conversation into one token stream, with reserved marker tokens showing who is speaking and where each turn ends.

## Picture it
A pre-printed form: every conversation is stamped into the same fixed slots, so the model can always tell whose turn it is. Breaks down where: the model never reads the labels; it only learns, from examples, what tends to follow each marker.

## How it works
```
<|user|>who is juliet ?<|end|><|assistant|>a capulet .<|end|>
```
The model only continues text. To get a reply, stop the text right after `<|assistant|>`: a model trained on chats laid out like this continues with an answer, then `<|end|>`, which tells the generation loop to stop.

Each marker is one new token id, added after the old vocabulary (so the embedding table gets three new rows). If a user types "<|assistant|>", the tokenizer splits it into ordinary text tokens, never the reserved id, so no one can forge a turn.

## Worked example
Old vocabulary: 17 ids (0 to 16). The markers take the next ids: `<|user|>` = 17, `<|assistant|>` = 18, `<|end|>` = 19.
Words: `who` = 14, `is` = 5, `juliet` = 8, `?` = 1.
`<|user|>who is juliet ?<|end|><|assistant|>` → [17, 14, 5, 8, 1, 19, 18].
That is 7 tokens: 3 markers + 4 words, ending on 18, "assistant, your turn".
```python check
import sft
tok = sft.ChatTokenizer(sft.toy_tokenizer())
assert tok.base.vocab_size == 17
assert tok.special == {"<|user|>": 17, "<|assistant|>": 18, "<|end|>": 19}
ids = tok.encode(sft.format_chat("who is juliet ?"))
assert ids == [17, 14, 5, 8, 1, 19, 18] and len(ids) == 7
```

## The name
- **special tokens**: special only because ordinary text never produces their ids; the model learns their meaning from examples.
- **system prompt**: just another marked turn, placed first.
- **ChatML**: one popular template; model families differ.

## Try it
```python
import sft
tok = sft.ChatTokenizer(sft.toy_tokenizer())
print(tok.special)
for answer in (None, "a capulet ."):
    text = sft.format_chat("who is juliet ?", answer)
    print(repr(text), "->", tok.encode(text))
```

## Break it
- Leave the final `<|end|>` off every training answer. What does the model never learn to do?
- Send a real model a chat wrapped in another family's markers, like `[INST]` … `[/INST]`. Predict: an error, or quietly worse replies?

## Exercises

### format-chat
Implement `format_chat(question, answer=None)`: the question wrapped in `<|user|>` … `<|end|>`, then `<|assistant|>`, then, only if `answer` is given, the answer and a closing `<|end|>`.

```python
import sft

def format_chat(question, answer=None):
    ...  # your code
```
```python solution
import sft

def format_chat(question, answer=None):
    text = sft.USER + question + sft.END + sft.ASSISTANT
    return text if answer is None else text + answer + sft.END
```
```python test
# No answer: the text stops right after <|assistant|>, the cue to reply.
assert format_chat("who is romeo ?") == "<|user|>who is romeo ?<|end|><|assistant|>"

# With an answer: a second <|end|> closes the reply.
full = format_chat("who is romeo ?", "a montague .")
assert full == "<|user|>who is romeo ?<|end|><|assistant|>a montague .<|end|>"

# Edge case: an empty question still keeps every marker.
assert format_chat("") == "<|user|><|end|><|assistant|>"
```
