+++
slug = "bedrock"
tier = "core"
review = "checked"
code = ["bedrock"]

why = "Bedrock lets the support bot call Claude, Llama or Nova through one AWS API, billed per token, with no servers."
key_points = ["Many providers' models behind one AWS API, billed per token", "Converse: one shape of messages, tools and usage for every model", "On demand, provisioned throughput by the hour, or batch at half price"]

[pretest]
question = "The support bot switches from Claude to Amazon Nova on Bedrock's Converse API. What changes in the call?"
answer = "Mostly just the modelId string."

[mistake]
wrong = "Bedrock is Amazon's own AI model, the way ChatGPT is OpenAI's."
right = "Bedrock is a service hosting many companies' models behind one API: Anthropic, Meta, Mistral, OpenAI and more. Nova is Amazon's own model family."

[source]
title = "Amazon Bedrock User Guide: Inference using Converse API"
by = "Amazon Web Services"
url = "https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html"
year = 2026

# One request shape, many providers: only the modelId changes.
[viz]
primitive = "graph"
[[viz.params.nodes]]
id = "app"
label = "support bot"
[[viz.params.nodes]]
id = "api"
label = "Converse API"
[[viz.params.nodes]]
id = "claude"
label = "Anthropic Claude"
[[viz.params.nodes]]
id = "llama"
label = "Meta Llama"
[[viz.params.nodes]]
id = "nova"
label = "Amazon Nova"
[[viz.params.nodes]]
id = "mistral"
label = "Mistral AI"
[[viz.params.edges]]
from = "app"
to = "api"
op = "messages, tools"
[[viz.params.edges]]
from = "api"
to = "claude"
op = "modelId"
[[viz.params.edges]]
from = "api"
to = "llama"
op = "modelId"
[[viz.params.edges]]
from = "api"
to = "nova"
op = "modelId"
[[viz.params.edges]]
from = "api"
to = "mistral"
op = "modelId"

[[cards]]
id = "name-bedrock-s-converse-api"
type = "name"
front = "What does Bedrock's Converse API give you?"
back = "One request and response shape for every Bedrock model that chats."

[[cards]]
id = "predict-converse-reply-has-stopreason"
type = "predict"
front = "A Converse reply has stopReason \"tool_use\". What finish_reason does the OpenAI-style shape show?"
back = "\"tool_calls\"."

[[cards]]
id = "code-write-tool-calls-converse"
type = "code"
front = "Write tool_calls_from_converse(blocks): turn Converse toolUse blocks into OpenAI-style tool_calls."
back = "Keep toolUse blocks; id, name, and arguments = json.dumps(input)."
exercise = "converse-tool-calls"

[[explainers]]
title = "What is Amazon Bedrock?"
by = "Amazon Web Services"
url = "https://docs.aws.amazon.com/bedrock/latest/userguide/what-is-bedrock.html"
kind = "docs"
note = "The official overview: model choice, pricing modes, Knowledge Bases, Guardrails and agents in one page."

[[explainers]]
title = "Introducing Amazon Bedrock | Amazon Web Services"
by = "Amazon Web Services"
url = "https://www.youtube.com/watch?v=_vdK5PgcNvc"
kind = "video"
note = "AWS's short launch video: one managed API over many foundation models."
+++

## In one sentence
Amazon Bedrock is an AWS service that serves many companies' models behind one API, so you pay per token and run no servers.

## Picture it
A travel agent who books any airline through one form: you fill in the same fields and just pick the carrier. Breaks down where: models differ in extras, so a few settings stay model-specific.

## How it works
As of September 2026 Bedrock hosts models from about 20 providers, including Anthropic, Meta, Mistral AI, OpenAI, DeepSeek and Amazon's own Nova.

The Converse API gives them one shape. You send a `modelId`, a `system` prompt and `messages` whose content is a list of blocks (`text`, `toolUse`, `toolResult`), plus `inferenceConfig` and `toolConfig`. The reply holds a message, a `stopReason` (`end_turn`, `tool_use`, `max_tokens` …) and token `usage`. LiteLLM translates this to and from its OpenAI-style shape.

You pay per token on demand, rent reserved capacity (provisioned throughput) by the hour, or batch at half price. An id starting `us.` or `global.` is an inference profile: it spreads requests across regions.

## Worked example
The model replies with a text block and a `toolUse` block; `stopReason` is "tool_use".
OpenAI shape: `finish_reason` "tool_calls"; the input `{"query": "refund policy"}` becomes a JSON string.
Usage: `inputTokens` 412 → `prompt_tokens`, `outputTokens` 38 → `completion_tokens`, total 412 + 38 = 450.

```python check
import json, aws_ops as ops
out = ops.converse_response_to_openai(ops.example_converse_response(), "example-model")
call = out["choices"][0]["message"]["tool_calls"][0]
assert out["choices"][0]["finish_reason"] == "tool_calls" and call["function"]["arguments"] == json.dumps({"query": "refund policy"})
assert out["usage"] == {"prompt_tokens": 412, "completion_tokens": 38, "total_tokens": 450} and 412 + 38 == 450
```

## The name
- **Bedrock**: the service's name, not a model's.
- **Converse**: the chat-shaped call; the older `InvokeModel` takes each model's own format.
- **foundation model**: AWS's word for a large pretrained model.

## Real code
boto3, AWS's Python SDK, as documented in September 2026 (not run here: it needs AWS credentials). Knowledge Bases (managed retrieval) and Guardrails (content filters) plug into the same call.

```python
import boto3

client = boto3.client("bedrock-runtime", region_name="us-east-1")
response = client.converse(
    modelId="global.anthropic.claude-sonnet-4-6",
    system=[{"text": "You are a support bot."}],
    messages=[{"role": "user", "content": [{"text": "What's the refund policy?"}]}],
    inferenceConfig={"maxTokens": 512, "temperature": 0.5},
    toolConfig={"tools": [{"toolSpec": {
        "name": "search_docs",
        "description": "Search the company docs.",
        "inputSchema": {"json": {"type": "object",
                                 "properties": {"query": {"type": "string"}},
                                 "required": ["query"]}},
    }}]},
)
print(response["stopReason"], response["usage"])
print(response["output"]["message"]["content"])
```

## Try it
```python
import aws_ops as ops
resp = ops.example_converse_response()           # a canned reply in the documented shape
out = ops.converse_response_to_openai(resp, "example-model")
print(out["choices"][0]["finish_reason"], out["usage"])
print(out["choices"][0]["message"]["tool_calls"][0]["function"])
req = {"modelId": "example-model", "system": [{"text": "You are a support bot."}],
       "messages": [{"role": "user", "content": [{"text": "What's the refund policy?"}]}]}
print(ops.converse_request_to_openai(req))
# Change: resp["stopReason"] = "max_tokens". Predict the finish_reason.
```

## Break it
- Set `resp["stopReason"] = "guardrail_intervened"`: predict what the toy's `finish_reason` shows, and why a real translator needs a rule for it.

## Exercises
### converse-tool-calls
Write `tool_calls_from_converse(blocks)`. Each Converse content block is a dict with a `text` or a `toolUse` key; a `toolUse` has `toolUseId`, `name` and `input` (a dict). Return OpenAI-style calls: `{"id", "type": "function", "function": {"name", "arguments"}}`, where `arguments` is a JSON string.

```python
import json

def tool_calls_from_converse(blocks):
    ...
```
```python solution
import json

def tool_calls_from_converse(blocks):
    return [{"id": b["toolUse"]["toolUseId"], "type": "function",
             "function": {"name": b["toolUse"]["name"], "arguments": json.dumps(b["toolUse"]["input"])}}
            for b in blocks if "toolUse" in b]
```
```python test
import aws_ops as ops
blocks = ops.example_converse_response()["output"]["message"]["content"]
got = tool_calls_from_converse(blocks)
assert got is not None, "return a list of tool calls"
assert len(got) == 1, "skip text blocks"
assert got[0]["id"] == "tooluse_1" and got[0]["type"] == "function"
assert got[0]["function"]["name"] == "search_docs"
assert isinstance(got[0]["function"]["arguments"], str), "arguments must be a JSON string, not a dict"
assert json.loads(got[0]["function"]["arguments"]) == {"query": "refund policy"}
assert tool_calls_from_converse([{"text": "30 days."}]) == [], "no toolUse blocks: no calls"
```
