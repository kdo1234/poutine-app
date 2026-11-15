+++
slug = "sagemaker"
tier = "core"
review = "checked"
code = ["sagemaker"]

why = "When per-token models aren't enough, SageMaker AI trains and hosts your own model on machines rented by the hour."
key_points = ["Training jobs rent instances for the run, then release them", "An endpoint hosts a model and bills every hour it runs", "Per-token wins at low traffic; an endpoint can win at high traffic"]

[pretest]
question = "A hosted model's endpoint costs $1.50 an hour. What does a day with zero requests cost?"
answer = "$36: it bills for every hour it runs."

[mistake]
wrong = "Hosting my own fine-tuned model is always cheaper than paying per token."
right = "An endpoint bills every hour, busy or idle. Per-token is cheaper at low traffic; hosting wins only above the break-even point."

[source]
title = "What is Amazon SageMaker AI?"
by = "Amazon Web Services"
url = "https://docs.aws.amazon.com/sagemaker/latest/dg/whatis.html"
year = 2026

# Cost per day for the support bot (1,000 tokens in, 200 out per request), with example prices.
[viz]
primitive = "line"
[viz.params]
axes = { x = "requests per day", y = "dollars per day" }
points = [{ x = 25000, y = 36, label = "break-even: 25,000 a day" }]
[[viz.params.series]]
label = "Bedrock, per token"
x = [0, 10000, 20000, 30000, 40000, 50000]
y = [0, 14.4, 28.8, 43.2, 57.6, 72]
[[viz.params.series]]
label = "SageMaker AI endpoint, always on"
x = [0, 10000, 20000, 30000, 40000, 50000]
y = [36, 36, 36, 36, 36, 36]

[[cards]]
id = "name-sagemaker-ai-bedrock-runs"
type = "name"
front = "SageMaker AI or Bedrock: which one runs a model you trained yourself on machines you choose?"
back = "SageMaker AI; Bedrock serves ready-made models per token."

[[cards]]
id = "predict-requests-per-day-double"
type = "predict"
front = "Your requests per day double, from well below the break-even. What happens to the endpoint's daily cost?"
back = "Nothing: it bills per hour, not per request."

[[cards]]
id = "code-write-cheaper-option-requests"
type = "code"
front = "Write cheaper_option(requests, price_per_hour, tokens_in, tokens_out, prices): \"endpoint\" or \"per-token\"."
back = "Compare price_per_hour × 24 with requests × per-request token cost; pick the smaller."
exercise = "cheaper-option"

[[explainers]]
title = "Introduction to SageMaker AI | Amazon Web Services"
by = "Amazon Web Services"
url = "https://www.youtube.com/watch?v=1bt11sLo5Pw"
kind = "video"
note = "AWS's own tour of building, training and deploying models in SageMaker AI."

[[explainers]]
title = "Bring your own model with Amazon SageMaker AI: Script mode in SDK v3"
by = "AWS Machine Learning Blog (Bobby Lindsey, Hazim Qudah)"
url = "https://aws.amazon.com/blogs/machine-learning/bring-your-own-model-with-amazon-sagemaker-ai-script-mode-in-sdk-v3/"
kind = "article"
note = "Two worked training jobs with the v3 ModelTrainer: a scikit-learn model and a multi-GPU LoRA fine-tune."
+++

## In one sentence
Amazon SageMaker AI trains, fine-tunes and hosts your own models on machines you choose, billed for the time they run, not per token.

## Picture it
Renting a kitchen by the hour instead of ordering takeaway by the dish. Breaks down where: the kitchen bills while empty, so it pays only when you cook a lot.

## How it works
A training job runs your script or container on machines (instances) you pick, with GPUs or AWS Trainium chips; then it saves the model and releases them. HyperPod keeps large training clusters running despite failed machines. JumpStart offers open models ready to fine-tune and deploy.

To serve a model you deploy it: to a real-time endpoint (always on; inference components share one endpoint among several models), serverless (scales to zero), asynchronous (queued), or as a batch job.

Renamed SageMaker AI in December 2024, it is now one part of the wider Amazon SageMaker, whose Unified Studio adds data and analytics tools.

## Worked example
Fine-tune: 1 instance × 3 hours × $1.50 = $4.50 (example prices).
Host it all day: 24 hours × $1.50 = $36.
Per token instead: (1,000 × $0.80 + 200 × $3.20) / 1,000,000 = $0.00144 a request.
Break-even: $36 ÷ $0.00144 = 25,000 requests a day.

```python check
import aws_ops as ops
assert ops.instance_cost(1.50, 1, 3) == 4.5 and ops.instance_cost(1.50, 1, 24) == 36
assert abs(ops.per_token_cost(1, 1000, 200) - 0.00144) < 1e-12
assert abs(ops.breakeven_requests_per_day(1.50, 1000, 200) - 25000) < 1e-6
```

## The name
- **SageMaker AI**: the model service; plain "SageMaker" now also names the wider data-and-AI platform.
- **endpoint**: a hosted model you call; it bills while it exists.

## Real code
SageMaker Python SDK version 3, current in September 2026 (version 2's `Estimator` isn't supported in v3). Not run here: it starts a paid job.

```python
from sagemaker.train import ModelTrainer
from sagemaker.train.configs import SourceCode, Compute, InputData

trainer = ModelTrainer(
    training_image="my-training-image",
    source_code=SourceCode(source_dir="./source", entry_script="train.py"),
    compute=Compute(instance_type="ml.g5.2xlarge", instance_count=1),
    role="arn:aws:iam::123456789012:role/SageMakerRole",
)
train_data = InputData(channel_name="training", data_source="s3://my-bucket/train")
trainer.train(input_data_config=[train_data])
```

## Try it
```python
import aws_ops as ops
print("fine-tune, 1 instance x 3 h: $", ops.instance_cost(1.50, 1, 3))
print("break-even requests/day:", round(ops.breakeven_requests_per_day(1.50, 1000, 200)))
for r, per_token, endpoint in ops.cost_curves([1000, 10000, 25000, 100000]):
    print(f"{r:>7} requests/day: per-token ${per_token:>6}, endpoint ${endpoint}")
# Change: tokens_in=5000 (longer prompts). Predict: does the break-even rise or fall?
```

## Break it
- Run the endpoint only 12 hours a day: predict the new break-even with `ops.instance_cost(1.50, 1, 12) / ops.per_token_cost(1, 1000, 200)`.

## Exercises
### cheaper-option
Write `cheaper_option(requests, price_per_hour, tokens_in, tokens_out, prices)`. An always-on endpoint costs `price_per_hour × 24` a day; per-token calls cost `requests × (tokens_in × prices[0] + tokens_out × prices[1]) / 1,000,000`. Return `"endpoint"` if it is strictly cheaper, else `"per-token"`.

```python
def cheaper_option(requests, price_per_hour, tokens_in, tokens_out, prices):
    ...
```
```python solution
def cheaper_option(requests, price_per_hour, tokens_in, tokens_out, prices):
    endpoint = price_per_hour * 24
    per_token = requests * (tokens_in * prices[0] + tokens_out * prices[1]) / 1_000_000
    return "endpoint" if endpoint < per_token else "per-token"
```
```python test
p = (0.80, 3.20)
got = cheaper_option(1000, 1.50, 1000, 200, p)
assert got is not None, 'return "endpoint" or "per-token"'
assert got == "per-token", "1,000 requests a day cost $1.44 per token, less than $36"
assert cheaper_option(30000, 1.50, 1000, 200, p) == "endpoint", "30,000 a day cost $43.20 per token"
assert cheaper_option(0, 1.50, 1000, 200, p) == "per-token", "an idle endpoint still costs $36"
assert cheaper_option(10000, 1.50, 5000, 200, p) == "endpoint", "longer prompts lower the break-even"
```
