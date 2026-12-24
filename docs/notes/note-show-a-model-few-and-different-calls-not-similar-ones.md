# Show a model few and different calls, not similar ones

Written from a fence. A note has no authority.

## 2026-12-23 20:53 Show a model few and different calls, not similar ones

Question: how should the 6 next calls of the rollout be chosen? Read on the open web, abstracts, and part of the ToolRet paper:

- https://arxiv.org/abs/2405.16089 (COLT, 2024): matching a request to tool descriptions often returns redundant, similar tools, so the set is not complete.
- https://arxiv.org/abs/2406.17465 (2024): the tool finder and the model that uses the tools can disagree; the model's own feedback, over several rounds, improves the finder.
- https://arxiv.org/html/2503.01763v1 (ToolRet, 2025): 7,600 tasks over 43,000 tools; every retriever tested stays under 52% recall@10, and some strong general ones do worse than plain word matching (BM25).
- https://huggingface.co/papers/2310.07554 (LLM Embedder, 2023): general retrievers are not tuned for helping a language model.

What it means here [mine]: our 6 rows show the same fault. For a search task, 4 of the 6 were search calls. Next test, on new tasks: at most one row per family of like calls, before trying an embedder, which the ToolRet numbers give little reason to expect more from. Serves G-514.
