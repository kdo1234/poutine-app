# Learning Path (generated from curriculum.toml by build_path.py — do not edit)

Numbers = learning order. Indentation = "pulled in because the line below it needs it".
```

## Phase 1 — How GPT-2 works and learns

STEP 0: The whole GPT in one picture
     1. The whole GPT in one picture  [2019]

STEP 1: Text into numbers
     2. Byte-Pair Encoding (BPE) tokenization  [2015]

STEP 2: Training examples
         3. Tensor: shape, dtype, storage  [2019]
         4. Next-token prediction (language modeling)  [1948]
     5. Training batches: (B, T) inputs and shifted targets  [2018]

STEP 3: Ids into vectors
         6. Parameters: a model is a function with knobs  [1922]
     7. Token embedding table  [2003]
     8. Learned position embeddings  [2017]

STEP 4: Normalize
         9. Reading formulas like code  [1755]
    10. Layer Normalization  [2016]

STEP 5: Attention
                    11. Dot product as similarity  [1881]
                12. Linear layer (nn.Linear)  [1958]
                13. Softmax  [1990]
            14. Attention: query, key, value  [2017]
        15. Causal mask  [2017]
    16. Multi-head causal self-attention  [2018]

STEP 6: Finish the block
        17. Residual connection (the residual stream)  [2015]
        18. MLP (feed-forward) block  [2017]
    19. Transformer block (pre-LN)  [2019]

STEP 7: Predictions
        20. Unembedding: vectors → logits  [1944]
    21. The GPT-2 model, assembled  [2019]

STEP 8: Measure how wrong
    22. Loss: cross-entropy  [1948]

STEP 9: Make it less wrong
        23. Gradient (partial derivatives)  [1847]
    24. Gradient descent and the learning rate  [1847]
        25. Chain rule  [1676]
    26. Backpropagation (reverse-mode autodiff)  [1986]
    27. Gradient of softmax + cross-entropy = p − y  [1990]

STEP 10: Train better
    28. Optimizer: Adam / AdamW  [2014]
    29. Overfitting and validation loss  [1971]

STEP 11: The training loop
    30. The training loop  [2019]


## Phase 2 — Generating text

STEP 12: Pick the next token
    31. Picking the next token  [1947]
    32. Temperature, top-k, top-p  [1868]

STEP 13: Generate text
    33. Autoregressive generation loop  [1927]
    34. Beam search: keeping several drafts  [1976]
    35. Context window  [2019]

STEP 14: Make generation efficient
    36. KV cache  [2017]
    37. Attention sinks: why the first token gets so much attention  [2023]


## Phase 3 — From GPT-2 to ChatGPT

STEP 15: The post-training map
    38. Post-training: from text-continuer to assistant  [2022]

STEP 16: Teach it to chat
    39. Chat templates and special tokens  [2023]
    40. Fine-tuning  [2018]
    41. Supervised fine-tuning (SFT)  [2021]

STEP 17: Fine-tune cheaply
        42. SVD and low rank: a matrix as a few simple pieces  [1936]
    43. LoRA: low-rank adaptation  [2021]

STEP 18: Human preferences
    44. Reward model  [2017]

STEP 19: Optimize for the reward
    45. Rejection sampling: keep the best, train on it  [2021]
    46. Policy gradient (REINFORCE)  [1992]
    47. RLHF  [2022]
    48. Constitutional AI: feedback from a model, guided by principles  [2022]

STEP 20: Skip the RL
    49. DPO (Direct Preference Optimization)  [2023]

STEP 21: Reasoning models
    50. Reasoning models: thinking before answering  [2022]
    51. GRPO and RL from verifiable rewards  [2024]

STEP 22: Small models from big ones
    52. Distillation: small models from big ones  [2015]


## Phase 4 — What changed since GPT-2 (DeepSeek, Kimi)

STEP 23: Modern building blocks
    53. Scaling laws: bigger, predictably better  [2022]
    54. Pretraining data: filtering the web  [2019]
    55. RoPE, and what else modern models changed  [2021]
    56. Long context: stretching RoPE past its training length  [2023]

STEP 24: More knowledge per compute
    57. Mixture of experts (MoE)  [2017]

STEP 25: Less memory per token
    58. Weight quantization: models in fewer bits  [2022]
    59. Multi-head latent attention (MLA)  [2024]
    60. Sparse attention  [2025]
    61. Linear attention  [2020]

STEP 26: Faster generation
    62. Multi-token prediction  [2024]
    63. Speculative decoding  [2022]
    64. Continuous batching: serving many users at once  [2022]
    65. PagedAttention: the KV cache in pages  [2023]

STEP 27: Steadier training at scale
    66. Muon optimizer  [2024]


## Phase 5 — Trail: beyond text

STEP 28: Pictures as numbers
    67. Images as patches: pictures become tokens  [2020]

STEP 29: Squeezing images
    68. Autoencoders and latent space  [2006]
    69. Image tokens: vector quantization  [2017]

STEP 30: Matching text and images
    70. CLIP: matching images and text  [2021]

STEP 31: Models that see
    71. Vision-language models: LLMs that see  [2023]

STEP 32: Making images
    72. Diffusion: making images by removing noise  [2015]
    73. Guidance: the prompt-strength knob  [2022]
    74. Latent diffusion: diffuse in the squeezed space  [2021]
    75. Diffusion transformers and flow matching  [2022]

STEP 33: Making video
    76. Video generation: spacetime patches  [2024]

STEP 34: Hearing
    77. Spectrograms: sound as frequencies over time  [1946]
    78. Cross-attention: reading another sequence  [2017]
    79. Speech-to-text: encoder reads, decoder writes  [2022]

STEP 35: Speaking and sound
    80. Neural audio codecs: sound as tokens  [2021]
    81. Text-to-speech: predicting audio tokens  [2023]
    82. Full-duplex speech: listening while talking  [2024]
    83. Audio generation: music and sound effects  [2023]

STEP 36: Simulating worlds
    84. World models: imagine before you act  [2018]
    85. Interactive worlds: playable video, frame by frame  [2024]

STEP 37: Learning without labels
    86. Masked prediction: learning by filling in blanks  [2018]
    87. Representation collapse: when every answer is the same  [2020]
    88. JEPA: predicting meaning, not pixels  [2023]

STEP 38: Scenes in 3D
    89. Camera projection: from 3D points to pixels  [1435]
    90. Alpha compositing: stacking see-through layers  [1984]
    91. Differentiable rendering: fixing a picture by gradient  [2018]
    92. Fourier features: helping networks draw sharp detail  [2020]
    93. NeRF: a scene stored in a network  [2020]
    94. Gaussian splatting: scenes as soft blobs  [2023]


## Phase 6 — Decision models

STEP 39: Fast decisions
    95. Classification heads: a fixed menu of answers  [2018]
    96. Calibration: does 80% sure mean 80% right?  [1950]
    97. Conformal prediction: answer sets you can trust  [2005]
    98. Parallel decoding: every answer in one pass  [2017]
    99. Decision models: typed answers, not text (Jev)  [2026]


## Phase 7 — Looking inside and ahead

STEP 40: Looking inside
    100. Induction heads: how attention copies patterns  [2022]
    101. Logit lens and probes: reading the middle layers  [2020]
    102. Superposition: more features than dimensions  [2022]
    103. The linear representation hypothesis: concepts as directions  [2023]
    104. Sparse autoencoders: pulling features apart  [2023]
    105. Causal tracing: which parts cause the answer  [2022]
    106. Path and attribution patching: patching at scale  [2022]
    107. Transcoders and attribution graphs: a model's wiring diagram  [2025]
    108. Steering vectors: changing behaviour by adding a direction  [2023]
    109. Evals: measuring what a model can do  [2020]

STEP 41: Where architectures are heading
    110. State-space models: a fixed-size memory (Mamba)  [2023]
    111. FlashAttention: exact attention in fast memory  [2022]
    112. Diffusion language models: text by un-masking  [2025]
    113. Test-time compute: thinking longer to answer better  [2024]


## Phase 8 — Building with models

STEP 42: Calling models
    114. Chat APIs: messages in, tokens out  [2023]
    115. API features: tools, structured output, caching, batches  [2023]

STEP 43: Retrieval and RAG
    116. Embedding search: finding text by meaning  [2020]
    117. Keyword search: BM25 and the inverted index  [1994]
    118. Vector indexes: a graph for fast nearest neighbours (HNSW)  [2016]
    119. Reranking: a second, closer look  [2019]
    120. Knowledge graphs: facts as nodes and edges  [2021]
    121. RAG pipelines: chunk, retrieve, rerank, answer  [2020]
    122. GraphRAG: retrieval over a knowledge graph  [2024]

STEP 44: Prompting and context
    123. In-context learning: zero-shot and few-shot prompts  [2020]
    124. Chain-of-thought prompting: show the working  [2022]
    125. Tree of thoughts: searching over reasoning steps  [2023]
    126. Constrained decoding: output that must fit a grammar  [2023]
    127. Agent memory and context engineering  [2023]


## Phase 9 — Training know-how

STEP 45: Starting training well
    128. Weight initialization: starting at the right scale  [2010]
    129. Vanishing and exploding gradients  [1994]
    130. Gradient clipping: capping a runaway step  [2013]
    131. Batch norm vs. layer norm: why transformers normalize per token  [2015]
    132. Learning-rate warmup and decay  [2017]

STEP 46: Memorizing vs. generalizing
    133. Dropout: training with random units switched off  [2014]
    134. Weight decay: pulling weights toward zero  [1991]
    135. Label smoothing: never 100% sure  [2016]
    136. Bias, variance and cross-validation  [1992]
    137. Double descent: past the overfitting peak, bigger gets better again  [2019]
    138. Grokking: generalizing long after memorizing  [2022]


## Phase 10 — Big ideas and background

STEP 47: Why scale wins
    139. Universal approximation: a wide enough network fits any curve  [1989]
    140. The bitter lesson: general methods plus compute win  [2019]
    141. Emergent abilities: skills that seem to switch on with scale  [2022]
    142. The lottery ticket hypothesis: a small network hidden in a big one  [2018]

STEP 48: Measuring honestly
    143. Goodhart's law and reward hacking  [1975]
    144. Benchmark contamination: when the test leaks into training  [2020]
    145. Process vs. outcome rewards: grading steps or answers  [2022]

STEP 49: Before transformers
    146. Entropy, KL divergence and perplexity  [1948]
    147. word2vec: meaning from neighbouring words  [2013]
    148. Convolutional networks (CNNs): sliding filters over images  [1989]
    149. RNNs and LSTMs: reading one token at a time  [1997]

STEP 50: Other model families
    150. BERT and encoder-only models  [2018]
    151. Variational autoencoders (VAEs)  [2013]
    152. GANs: a generator against a critic  [2014]
    153. Contrastive learning: pull matches together, push the rest apart  [2018]

STEP 51: Learning by acting
    154. Reinforcement learning basics: states, actions, rewards, values  [1957]
    155. Self-play and tree search: AlphaGo to AlphaZero  [2016]
    156. Vision-language-action models: from pixels and words to robot moves  [2023]

STEP 52: Training at scale
    157. Critical batch size: when bigger batches stop helping  [2018]
    158. μP: tune a small model, reuse the settings on a huge one  [2022]
    159. Loss spikes: why big training runs blow up  [2022]

STEP 53: Models improving models
    160. Creating vs. verifying: checking is easier than solving  [2021]
    161. Synthetic data and model collapse  [2023]
    162. Model merging: averaging weights, adding task vectors  [2022]

STEP 54: Safety and trust
    163. The alignment problem: outer, inner, and the specification  [2019]
    164. Scalable oversight: supervising models smarter than the supervisor  [2018]
    165. Weak-to-strong generalization: a small teacher, a big student  [2023]
    166. Differential privacy: training that can't reveal one person  [2006]
    167. Watermarking and detecting AI text  [2023]

STEP 55: Framings and critiques
    168. Software 2.0: programs written by data  [2017]
    169. Stochastic parrots: the critique of fluent text  [2021]
    170. Moravec's paradox: the easy things are hard  [1988]

STEP 56: Grading answers
    171. BLEU and ROUGE: scoring by word overlap, and why it faded  [2002]
    172. LLM-as-judge: a model grades the answers  [2023]
    173. Arena ratings: head-to-head votes into a leaderboard  [2024]

STEP 57: Evaluating models well
    174. Error bars for evals: bootstrap, paired tests, and noise  [2024]
    175. Agent evals: grading whole tasks, and pass@k vs pass^k  [2023]
    176. Capability and safety evals: testing for dangerous skills  [2023]
    177. The benchmark landscape: what each famous test measures  [2020]

STEP 58: The shape of training
    178. Eigenvalues and the Hessian: the curvature of the loss  [2021]
    179. Loss landscapes and flat minima  [2016]
    180. Catastrophic forgetting: learning the new erases the old  [2017]
    181. Pruning: removing most of a network's weights  [2023]

STEP 59: Tokens and positions, revisited
    182. Tokenizer design: vocabulary size, SentencePiece and byte fallback  [2018]
    183. Tokenization quirks: glitch tokens, digits and the language tax  [2023]
    184. Mixing positions: RoPE layers with position-free (NoPE) layers  [2023]
    185. Matryoshka embeddings: one vector, any length  [2022]

STEP 60: The classic toolkit
    186. The perceptron: the first learning machine  [1958]
    187. Logistic regression: a line that gives probabilities  [1958]
    188. Decision trees and gradient boosting: still best on tables  [2001]
    189. k-means: grouping points without labels  [1957]

STEP 61: High dimensions and probability
    190. PCA: the directions that vary most  [1901]
    191. The curse of dimensionality  [1957]
    192. Bayesian thinking: priors, evidence and uncertainty  [1763]


## Phase 11 — Hardware: one GPU

STEP 100: The whole GPU in one picture
    193. A GPU in one picture: thousands of small cores and fast memory  [2007]

STEP 101: Threads and kernels
    194. CUDA kernels: one function, thousands of threads  [2007]
    195. Inside a GPU: streaming multiprocessors and warps  [2008]

STEP 102: Memory is the bottleneck
    196. The memory hierarchy: registers, shared memory and HBM  [2016]
    197. The roofline: compute-bound or memory-bound?  [2009]

STEP 103: Fast matrix multiply
    198. Tiled matrix multiply: reuse what's in fast memory  [1991]
    199. Tensor cores: a small matrix multiply in one instruction  [2017]

STEP 104: Fewer bits, more speed
    200. Number formats: fp32, bf16, fp8 and fp4  [1985]
    201. Mixed-precision training: 16-bit math, 32-bit safety  [2017]

STEP 105: Writing fast kernels
    202. Kernel fusion and Triton: fewer trips to memory  [2019]


## Phase 12 — Hardware: Nvidia's line-up and many GPUs

STEP 106: Nvidia's data-center GPUs
    203. Nvidia's data-center GPUs: from V100 to Blackwell and Rubin  [2017]
    204. Wiring GPUs together: NVLink, NVSwitch and InfiniBand  [2016]

STEP 107: Talking between GPUs
    205. Collectives: all-reduce and friends  [2009]

STEP 108: Splitting the work
    206. Data parallelism and gradient accumulation  [2017]
    207. Sharded training: ZeRO and FSDP  [2019]
    208. Tensor, pipeline and expert parallelism  [2019]


## Phase 13 — Hardware: beyond Nvidia

STEP 109: Google's TPUs
    209. TPUs: Google's systolic-array chips  [2017]

STEP 110: Amazon's Trainium and Inferentia
    210. Trainium and Inferentia: Amazon's AI chips  [2019]

STEP 111: From PyTorch to the chip
    211. From PyTorch to the chip: torch.compile, XLA and Neuron  [2017]

STEP 112: Trading compute for memory
    212. Activation checkpointing: recompute instead of store  [2016]

STEP 113: On-device and inference-only hardware
    213. Apple silicon: unified memory and the Neural Engine  [2020]
    214. MLX: Apple's array framework for on-device models  [2023]
    215. Inference chips: Groq, Cerebras and why serving hardware differs  [2024]


## Phase 21 — Software: building blocks

STEP 200: The whole AI app in one picture
    216. An AI app in one picture: model, tools, data and traces  [2023]

STEP 201: Typed data
    217. Pydantic: data you can trust  [2017]
    218. Validating model output: schema, parse, retry  [2023]

STEP 202: One API for every model
    219. LiteLLM: one call for every model API  [2023]
    220. LLM gateways: keys, budgets, fallbacks and caching  [2023]


## Phase 22 — Software: agents and frameworks

STEP 203: The agent loop and MCP
    221. The agent loop: model, tools, repeat  [2022]
    222. MCP: one plug for tools and data  [2024]

STEP 204: LangChain and LangGraph
    223. LangChain: models, prompts and runnables  [2022]
    224. RAG with LangChain: loaders, splitters and retrievers  [2022]
    225. LangGraph: agents as graphs over shared state  [2024]

STEP 205: Pydantic AI
    226. Pydantic AI: typed agents  [2024]

STEP 206: Strands Agents
    227. Strands Agents: model-driven agents from AWS  [2025]


## Phase 23 — Software: watching and shipping

STEP 207: Tracing and Langfuse
    228. Tracing an AI app: traces, spans and OpenTelemetry  [2019]
    229. Langfuse: traces, prompts, scores and datasets  [2023]

STEP 208: Models on AWS
    230. Amazon Bedrock: many models behind one AWS API  [2023]
    231. Amazon SageMaker AI: train, fine-tune and host your own models  [2017]

STEP 209: Agents in production: AgentCore
    232. Amazon Bedrock AgentCore: running agents in production  [2025]

STEP 210: Serving your own model
    233. Serving your own model: vLLM, SGLang and Ollama  [2023]

STEP 211: Evaluating your app
    234. Building your own eval set: golden sets, rubrics, regressions  [1960]
    235. Evaluating RAG: retrieval quality and faithful answers  [2023]
    236. Offline vs online evals: test sets, A/B tests and live signals  [2020]
    237. Prompt test suites: promptfoo-style checks on every change  [2023]

STEP 212: Vector databases in practice
    238. Vector databases in practice: pgvector, sqlite-vec, LanceDB, Qdrant  [2023]
