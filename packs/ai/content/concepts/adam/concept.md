+++
slug = "adam"
tier = "term"
review = "checked"
code = ["adam"]

why = "Plain steps treat every parameter the same; Adam gives each its own step size, so training goes faster."
key_points = ["It keeps running averages of each gradient and its size", "It divides the first by the root of the second", "AdamW adds weight decay as a separate small pull toward zero"]

[pretest]
question = "A parameter's gradients are tiny but steady. Does Adam take small or relatively large steps for it?"
answer = "Relatively large: it divides by the gradient's typical size."

[mistake]
wrong = "Adam is a smarter replacement for gradients and backprop."
right = "Adam still uses the gradients backprop computes; it only decides how far each parameter steps along them."

[paper]
title = "Adam: A Method for Stochastic Optimization"
authors = ["Diederik P. Kingma", "Jimmy Ba"]
venue = "International Conference on Learning Representations (ICLR), 2015"
year = 2014
arxiv = "1412.6980"
doi = ""       # VERIFY: no DOI confirmed for the arXiv preprint or the ICLR proceedings entry.
url = ""       # VERIFY: same as above.

[viz]
bespoke = "optimizer-race"
[viz.params]
start = [-4, 3]

[[cards]]
id = "name-adam-stand"
type = "name"
front = "What does \"Adam\" stand for?"
back = "Adaptive moment estimation — it isn't a person."

[[cards]]
id = "predict-parameter-s-recent-gradients"
type = "predict"
front = "A parameter's recent gradients have been tiny and steady. Does Adam's step for it grow or shrink?"
back = "Grow — small typical gradients mean a bigger effective stride."

[[cards]]
id = "why-dividing-smoothed-gradient-size"
type = "why"
front = "Why does dividing by the smoothed gradient size help?"
back = "It shrinks steps for noisy knobs, grows them for steady ones."

[[explainers]]
title = "A Visual Explanation of Gradient Descent Methods (Momentum, AdaGrad, RMSProp, Adam)"
by = "Lili Jiang"
url = "https://towardsdatascience.com/a-visual-explanation-of-gradient-descent-methods-momentum-adagrad-rmsprop-adam-f898b102325c/"
kind = "article"
note = "Animated 'horse races' on 3D surfaces show momentum's speed plus RMSProp's per-direction step sizes."

[[explainers]]
title = "An overview of gradient descent optimization algorithms"
by = "Sebastian Ruder"
url = "https://www.ruder.io/optimizing-gradient-descent/#adam"
kind = "article"
note = "The standard reference: each optimizer's update rule side by side, with Alec Radford's saddle-point animations."

[[explainers]]
title = "Adam Optimization Algorithm (C2W2L08)"
by = "Andrew Ng (DeepLearning.AI)"
url = "https://www.youtube.com/watch?v=JXQT_vxqwIs"
kind = "video"
note = "Short whiteboard build of Adam as momentum plus RMSprop, including bias correction."
+++

## In one sentence
Adam gives every parameter its own step size, using running averages of that parameter's recent gradients and their typical size.

## Picture it
Adjusting your stride to the terrain: short careful steps over rocky, noisy ground, longer strides over flat, steady ground. Adam does this per parameter. Breaks down where: you still pick a base learning rate; Adam only adjusts around it.

## How it works
Adam keeps two running averages per parameter, where recent gradients count most. The first averages the gradient itself, smoothing out zig-zags (momentum). The second averages the gradient squared: squaring drops the minus sign, so it tracks how big the gradient usually is. The step is learning rate × first ÷ square root of second; the root undoes the squaring. So big, noisy gradients get a smaller step, and small, steady ones a bigger one. AdamW adds weight decay: a separate rubber-band pull of every weight toward zero.

## Worked example
Knob A's gradient is always 0.01; knob B's is always 10. Learning rate 0.1.
Plain gradient descent: A moves 0.1 × 0.01 = 0.001, B moves 0.1 × 10 = 1: a thousand times apart.
Adam's first average keeps 0.9 of itself plus 0.1 × the new gradient. It starts at 0, so step 1 gives only 0.1 × gradient.
Bias correction divides by 1 − 0.9 = 0.1 on step 1, undoing that start at zero (later divisors grow toward 1, so the fix fades). The second average does the same with 0.999.
Corrected, the averages are just the gradient and its square; the square root gives back the gradient's size. Divide: 0.01 ÷ 0.01 = 1 and 10 ÷ 10 = 1. Both move 0.1 × 1 = 0.1.
```python check
lr, b1, b2 = 0.1, 0.9, 0.999
for g in (0.01, 10.0):
    m, v = (1 - b1) * g, (1 - b2) * g * g        # step 1, both averages started at 0
    assert abs(m - 0.1 * g) < 1e-12
    m_hat, v_hat = m / (1 - b1), v / (1 - b2)    # bias correction
    assert abs(m_hat - g) < 1e-9 and abs(v_hat - g * g) < 1e-6 * g * g
    step = lr * m_hat / (v_hat ** 0.5 + 1e-12)
    assert abs(step - 0.1) < 1e-9
assert abs(lr * 0.01 - 0.001) < 1e-12 and lr * 10 == 1.0
```

## The name
- **Adam**: adaptive moment estimation; the "moments" are its two averages. Not a person.
- **AdamW**: Adam with decoupled weight decay — the extra rubber-band step.
- **optimizer**: the update rule itself, not something that optimizes your code.

## Try it
```python
def adam_step(theta, m, v, g, t, lr=0.1, b1=0.9, b2=0.999, eps=1e-8):
    m = b1 * m + (1 - b1) * g
    v = b2 * v + (1 - b2) * g ** 2
    m_hat, v_hat = m / (1 - b1 ** t), v / (1 - b2 ** t)
    return theta - lr * m_hat / (v_hat ** 0.5 + eps), m, v

theta, m, v = 1.0, 0.0, 0.0
for t in range(1, 4):
    theta, m, v = adam_step(theta, m, v, g=0.01, t=t)
print("theta after 3 steps:", theta)
```

## Break it
- Use a huge gradient (like 100) instead of 0.01 — predict: does theta move a similarly huge amount, or get dampened?
- Set `b1` and `b2` (how much each average remembers) to 0 — predict: does Adam become plain gradient descent?
