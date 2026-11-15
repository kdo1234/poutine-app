+++
slug = "langchain-rag"
tier = "core"
review = "checked"
code = ["langchain-rag"]

# Checked 2026-09-26 against docs.langchain.com: "Build a semantic search engine with LangChain"
# (knowledge-base): Document(page_content, metadata) from langchain_core.documents;
# RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=200, add_start_index=True).split_documents;
# OpenAIEmbeddings(model="text-embedding-3-large"); InMemoryVectorStore(embeddings), add_documents,
# similarity_search, as_retriever(search_kwargs={"k": 1}); retriever.invoke. "Splitting recursively" page:
# default separators ["\n\n", "\n", " ", ""]. langchain-community (the old loaders) is being sunset
# (PyPI readme, May 2026); the tutorials now build Documents with a few lines of code (pypdf).
# The toy splitter reproduces langchain-text-splitters 1.1.2's output on this page's texts
# (chunk sizes 120, 70, 40, 25, 20, 3; checked against the real library).
why = "LangChain's RAG pieces decide which text the model sees; a wrong answer usually starts in one of them."
key_points = ["The splitter cuts at paragraphs, then lines, then words, then characters", "Each chunk is embedded once and stored with its source", "The retriever returns the k closest chunks for the prompt"]

[pretest]
question = "A 100-character paragraph with one line break, and a chunk size of 70. Where does the splitter cut?"
answer = "At the line break, making two chunks; words stay whole."

[mistake]
wrong = "The splitter cuts the text every chunk_size characters, even mid-word."
right = "It cuts at the biggest boundary that works: paragraphs, then lines, then spaces. Only a word longer than chunk_size gets cut inside."

[source]
title = "Build a semantic search engine with LangChain"
by = "LangChain docs"
url = "https://docs.langchain.com/oss/python/langchain/knowledge-base"
year = 2026

[viz]
primitive = "matrix"
[viz.params]
data = [[0.97, 0.0, 0.0, 0.0], [0.24, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 0.0]]
rowLabels = ["What's the refund policy?", "How long does delivery take?", "Can sale items be refunded?"]
colLabels = ["return within 30 days…", "sale items…", "standard delivery…", "reset password…"]
caption = "Cosine similarity of each question with each stored chunk (hand-made 3-number vectors). The toy vectors know no \"sale\" or \"refunded\", so the last row is all 0 and retrieval returns the wrong chunk."

[[cards]]
id = "predict-chunk-size-70-100"
type = "predict"
front = "chunk_size is 70 and a 100-character paragraph has one line break. How many chunks does it make?"
back = "Two: it is cut at the line break, and both lines fit."

[[cards]]
id = "why-every-chunk-keep-document"
type = "why"
front = "Why does every chunk keep its document's metadata?"
back = "So the answer can cite where it came from, like [refunds.md]."

[[cards]]
id = "code-write-retrieve-items-query"
type = "code"
front = "Write `retrieve(items, query, k)`: the k documents whose vectors are closest to the query's."
exercise = "retrieve"
back = "Sort (vector, doc) pairs by −cosine with `embed_query(query)`; keep the first k docs."

[[explainers]]
title = "Build a semantic search engine with LangChain"
by = "LangChain docs"
url = "https://docs.langchain.com/oss/python/langchain/knowledge-base"
kind = "docs"
note = "The official tutorial: Documents, the recursive splitter, embeddings, an in-memory vector store and retrievers."

[[explainers]]
title = "Splitting recursively"
by = "LangChain docs"
url = "https://docs.langchain.com/oss/python/integrations/splitters/recursive_text_splitter"
kind = "docs"
note = "Exactly how the separators, chunk_size and chunk_overlap interact, with runnable examples."

[[explainers]]
title = "LangChain Chat with Your Data"
by = "DeepLearning.AI (Harrison Chase)"
url = "https://www.deeplearning.ai/courses/langchain-chat-with-your-data"
kind = "course"
note = "Loading, splitting, vector stores and retrieval, taught visually; its code predates LangChain 1.0."
+++

## In one sentence
LangChain's RAG (retrieval-augmented generation) pieces load documents, split them into chunks, embed and store them, and retrieve the closest chunks for each question.

## Picture it
Cutting a manual into index cards: at chapters first, then paragraphs, then sentences, until each card fits. Breaks down where: a card knows only its own words, so a split rule is found half at a time.

## How it works
A **loader** turns files into `Document`s: `page_content` plus `metadata`, such as the source file.

A **text splitter** cuts them into chunks. `RecursiveCharacterTextSplitter` cuts at `"\n\n"` (paragraphs), then `"\n"` (lines), then `" "` (words), then single characters, keeping each chunk under `chunk_size` characters. `chunk_overlap` repeats the end of one chunk at the start of the next. Chunks keep their document's metadata.

An **embeddings** model turns each chunk into a vector, once. A **vector store** keeps the (vector, chunk) pairs. Its **retriever**, a Runnable, returns the k chunks closest to a question. The chain pastes them into the prompt with their sources.

## Worked example
refunds.md is 144 characters: paragraphs of 100 and 42, joined by `"\n\n"`.
chunk_size=120: each paragraph fits, but together 100 + 2 (the `"\n\n"`) + 42 = 144 > 120: 2 chunks.
chunk_size=70: the 100 is cut at its line break into 61 and 38: 3 chunks. With size 40 and overlap 15, "30 days of" starts the second chunk too.
The toy vectors count 3 meanings (refund, delivery, account). "What's the refund policy?" is (1, 0, 0); chunk 1 has 4 refund words and 1 delivery word: (4, 1, 0) ÷ its length √17 = (0.97, 0.24, 0). Cosine with the question: 0.97.
The retriever (k = 1) returns chunk 1, and the chain answers "Return any item within 30 days of delivery for a full refund." [refunds.md].

```python check
import agent_frameworks as af
text = af.DOCS["refunds.md"]
assert len(text) == 144 and [len(p) for p in text.split("\n\n")] == [100, 42] and 100 + 2 + 42 > 120
assert len(af.split_text(text, 120)) == 2
three = af.split_text(text, 70)
assert [len(c) for c in three] == [61, 38, 42]
assert af.split_text(text, 40, 15)[:2] == ["Return any item within 30 days of", "30 days of delivery for a full refund."]
assert af.embed_query("What's the refund policy?") == [1.0, 0.0, 0.0]
store = af.build_store()
v = store.items[0][0]
assert [round(x, 2) for x in v] == [0.97, 0.24, 0.0] and round(4 / 17 ** 0.5, 2) == 0.97
assert store.similarity_search_with_score("What's the refund policy?", k=1)[0][1] == 0.9701
assert af.rag_chain(store).invoke("What's the refund policy?") == af.Answer("Return any item within 30 days of delivery for a full refund.", ["refunds.md"])
```

## The name
- **recursive**: a piece still too long is split again, with the next smaller separator.
- **retriever**: anything that turns a question into a list of Documents.

## Real code
LangChain 1.x, as in its semantic-search tutorial. The old loaders in langchain-community are being retired, so the Document is built by hand. The retrieved chunks go into the previous page's chain.

```python
from langchain_core.documents import Document
from langchain_core.vectorstores import InMemoryVectorStore
from langchain_openai import OpenAIEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter

docs = [Document(page_content=open("refunds.md").read(), metadata={"source": "refunds.md"})]
splitter = RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=200, add_start_index=True)
chunks = splitter.split_documents(docs)

store = InMemoryVectorStore(OpenAIEmbeddings(model="text-embedding-3-large"))
store.add_documents(chunks)
retriever = store.as_retriever(search_kwargs={"k": 4})
context = retriever.invoke("What's the refund policy?")      # a list of Documents
```

## Try it
The splitter follows LangChain's rules; the embedding model is a hand-made table of 3-number word vectors, standing in for a real one.

```python
import agent_frameworks as af
for c in af.split_documents(af.load_docs(), chunk_size=70):
    print(c.metadata["source"], repr(c.page_content))
print(af.split_text(af.DOCS["refunds.md"], 40, 15))      # the overlap repeats a few words
store = af.build_store()                                   # chunk_size=120, embedded once
for doc, score in store.similarity_search_with_score("How long does delivery take?", k=2):
    print(score, doc.page_content[:40])
print(af.rag_chain(store).invoke("What's the refund policy?"))
# Change: chunk_size=25 for refunds.md. Predict how many chunks.
```

## Break it
- Ask the chain "Can sale items be refunded?": predict the answer, and why every similarity score is 0.
- Split with `chunk_size=10`: predict what the chunks look like, and whether any can answer the refund question.

## Exercises
### retrieve
Write `retrieve(items, query, k)`. `items` is a list of `(vector, doc)` pairs, as in a vector store. Embed the query with `af.embed_query`, score each pair with `af.cosine`, and return the k docs with the highest scores, best first; on a tie keep the stored order.

```python
import agent_frameworks as af

def retrieve(items, query, k):
    ...  # your code
```
```python solution
import agent_frameworks as af

def retrieve(items, query, k):
    q = af.embed_query(query)
    ranked = sorted(items, key=lambda item: -af.cosine(q, item[0]))
    return [doc for _, doc in ranked[:k]]
```
```python test
import agent_frameworks as af
items = af.build_store().items
assert retrieve(items, "How long does delivery take?", 1)[0].metadata["source"] == "shipping.md"
assert [d.metadata["source"] for d in retrieve(items, "How long does delivery take?", 2)] == ["shipping.md", "refunds.md"]
assert retrieve(items, "What's the refund policy?", 1)[0].page_content.startswith("Return any item")

# Edge cases: k = 0, k bigger than the store, and a query with no known words (all ties).
assert retrieve(items, "refund", 0) == []
assert len(retrieve(items, "refund", 10)) == 4
assert retrieve(items, "zebra", 4) == [d for _, d in items]
```
