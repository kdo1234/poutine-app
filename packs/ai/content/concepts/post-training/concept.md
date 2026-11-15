+++
slug = "post-training"
tier = "term"
review = "checked"

why = "A pretrained model continues text; post-training is what turns it into an assistant that answers."
key_points = ["Pretraining makes a text-continuer, not an assistant", "Post-training reruns the same loop on small, chosen data", "Stages: copy example chats, learn preferences, then reinforcement learning"]

[pretest]
question = "Ask a pretrained base model 'What is the capital of France?'. What might it write?"
answer = "More quiz questions: it continues the text instead of answering."

[mistake]
wrong = "The assistant keeps learning from my chats while I talk to it."
right = "Post-training happens once, before release; chatting changes no weights. It 'remembers' earlier messages only because they are still in its context window."

[paper]
title = "Training language models to follow instructions with human feedback"
authors = ["Long Ouyang", "Jeff Wu", "Xu Jiang", "Diogo Almeida", "Carroll L. Wainwright", "Pamela Mishkin", "Chong Zhang", "Sandhini Agarwal", "Katarina Slama", "Alex Ray", "John Schulman", "Jacob Hilton", "Fraser Kelton", "Luke Miller", "Maddie Simens", "Amanda Askell", "Peter Welinder", "Paul Christiano", "Jan Leike", "Ryan Lowe"]
venue = "NeurIPS 2022"
year = 2022
arxiv = "2203.02155"
doi = ""
url = ""

[viz]
primitive = "graph"
[viz.params]
nodes = [
  { id = "n0", label = "base model: continues text" },
  { id = "n1", label = "SFT: copy example chats" },
  { id = "n2", label = "preferences: which reply is better?" },
  { id = "n3", label = "RL: practise, get scored" },
  { id = "n4", label = "assistant" },
  { id = "n5", label = "distillation: smaller copy" },
]
edges = [
  { from = "n0", to = "n1" },
  { from = "n1", to = "n2" },
  { from = "n2", to = "n3" },
  { from = "n3", to = "n4" },
  { from = "n4", to = "n5" },
]

[[cards]]
id = "order-put-stages-turn-text"
type = "order"
front = "Put the stages that turn a text-continuer into an assistant in order?"
items = ["pretraining", "supervised fine-tuning", "preference data", "reinforcement learning", "distillation"]
back = "Pretraining, SFT, preferences, RL, then distillation into smaller models."

[[cards]]
id = "predict-type-capital-france-base"
type = "predict"
front = "You type \"What is the capital of France?\" into a base model. What might it write?"
back = "More quiz questions: it continues the text rather than answering it."

[[cards]]
id = "why-post-training-need-far"
type = "why"
front = "Why does post-training need far less data than pretraining?"
back = "The knowledge is already there; post-training mostly teaches format and taste."

[[explainers]]
title = "Deep Dive into LLMs like ChatGPT"
by = "Andrej Karpathy"
url = "https://www.youtube.com/watch?v=7xTGNNLPyMI"
kind = "video"
note = "General-audience tour from base model to SFT to RL, with live base-model versus assistant demos."

[[explainers]]
title = "Reinforcement Learning from Human Feedback: Training Overview"
by = "Nathan Lambert (rlhfbook.com)"
url = "https://rlhfbook.com/c/03-training-overview#canonical-training-recipes"
kind = "article"
note = "Real recipes (InstructGPT, DeepSeek-R1) laid out stage by stage."

[[explainers]]
title = "New LLM Pre-training and Post-training Paradigms"
by = "Sebastian Raschka"
url = "https://magazine.sebastianraschka.com/p/new-llm-pre-training-and-post-training"
kind = "article"
note = "Diagrams of actual post-training pipelines for Qwen 2, Llama 3.1, Gemma 2 and Apple's models."
+++

## In one sentence
Pretraining makes a model that continues text; post-training is the later stages that turn it into an assistant that answers.

## Picture it
A textbook, in Karpathy's picture: pretraining is reading the chapters; copying example chats is studying the worked examples; reinforcement learning is doing the practice problems yourself, checking the answers. Breaks down where: no part of the book matches the preference stage, and every stage edits the same weights.

## How it works
Ask a base model "What is the capital of France?" and it may continue with more quiz questions. Post-training fixes this in stages, each the same training loop on different data:

1. **SFT (supervised fine-tuning)**: copy example conversations.
2. **Preferences**: people pick the better of two replies, training a judge of replies.
3. **RL (reinforcement learning)**: the model writes replies, the judge scores them, and it does more of what scored well.

Then **distillation** often copies the result into a smaller, cheaper model.

## Worked example
Prompt: "What is the capital of France?"
Base model: "What is the capital of Spain? What is…": it continues a quiz.
After SFT: "Paris.": it answers like an assistant.
After preferences and RL: still "Paris." here; the gain shows on harder prompts, where it now favours replies people rated better.
```python check
stages = ["pretraining", "SFT", "preferences", "RL"]
assert stages.index("SFT") < stages.index("preferences") < stages.index("RL")
```

## The name
- **post-training**: not a new kind of training; the same loop, run after pretraining, on small, chosen data.
- **base model vs assistant**: same network shape, different weights.

## Try it
```python
stages = [("pretraining", "hundreds of billions of tokens", "a text-continuer"),
          ("supervised fine-tuning", "thousands of example chats", "follows the chat format"),
          ("preferences", "pairs: which reply is better?", "a judge of replies"),
          ("reinforcement learning", "its own replies, scored", "prefers well-judged replies")]
for n, (name, data, result) in enumerate(stages, 1):
    print(f"{n}. {name:24} on {data:31} -> {result}")
```

## Break it
- Skip SFT and go straight to RL. Why would good scores be rare at first, leaving little to reinforce?
- Skip pretraining and run only SFT on a few thousand chats. What does the model lack?
