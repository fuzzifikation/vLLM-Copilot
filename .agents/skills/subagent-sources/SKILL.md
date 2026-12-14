---
name: subagent-sources
description: 'Load when auditing a claim in the subagent delegation law (SA handles), re-checking a provider rate, or re-measuring a figure quoted in a rule. Holds the numbered source list that SA citations resolve against.'
---

<!-- vendored from fuzzifikation/agents @ acc9f08, synced 2026-12-14. Do not edit here: edit upstream and re-run bin/sync.ps1 -->

# Sources for the subagent delegation law

The SA rules cite these entries by number. Load this skill to check one, and re-check any dated figure before repeating it.

## Prices and measurements

GitHub moved premium requests to token-priced AI credits, one credit at USD 0.01, with four per-token lines: input, cache read, cache write, output. Rates move; a number copied from a rate table is stale the next quarter. Concurrency behaviour depends on the serving configuration and the GPU, so re-measure before quoting a capacity figure.

## Reference list
1. Anthropic, *How we built our multi-agent research system*: https://www.anthropic.com/research/multi-agent-research-system
2. Anthropic, *Effective context engineering for AI agents*: https://www.anthropic.com/research/effective-context-engineering-for-ai-agents
3. Anthropic, *Building effective agents*: https://www.anthropic.com/research/building-effective-agents
4. Cognition, *Don't Build Multi-Agents*: https://cognition.com/blog/dont-build-multi-agents
5. Claude Code docs, *Create custom subagents*: https://code.claude.com/docs/en/sub-agents
6. Claude Code docs, *Best practices*: https://code.claude.com/docs/en/best-practices.md
7. GitHub Docs, *Models and pricing for GitHub Copilot* (per-token rates and cache lines, 2026-12-14): https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing
8. GitHub Docs, *Optimize AI usage*, on running subagents on cheaper models (2026-12-14): https://docs.github.com/en/copilot/tutorials/optimize-ai-usage
9. vLLM, *Automatic Prefix Caching* and *Optimization* (leading-block reuse; preemption by recompute): https://docs.vllm.ai/en/latest/features/automatic_prefix_caching.html
10. Chroma, *Context Rot* (input length against accuracy, 18 models, 194,480 calls): https://research.trychroma.com/context-rot
11. Panickssery, Bowman & Feng, *LLM Evaluators Recognize and Favor Their Own Generations*: https://arxiv.org/abs/2404.13076
12. Huang et al., *Large Language Models Cannot Self-Correct Reasoning Yet* (ICLR 2024): https://arxiv.org/abs/2310.01798
13. Cemri et al., *Why Do Multi-Agent LLM Systems Fail?*: https://arxiv.org/abs/2503.13657
14. Aider, *Leaderboards* (effort against score and cost) and *Architect* (strong planner, cheap editor): https://aider.chat/docs/leaderboards/
15. Timeout escalation across 36 open-weight coding agents, arXiv:2611.24324: https://arxiv.org/abs/2611.24324
16. *SuperScout*, small-model handoff on SWE-bench Pro, with the ablation where always choosing the cheapest fixer matched the routed system, arXiv:2608.04804: https://arxiv.org/abs/2608.04804
17. *Who&When*, failure attribution in multi-agent traces, arXiv:2505.00212: https://arxiv.org/abs/2505.00212
18. *Large Language Monkeys: Scaling Inference Compute with Repeated Sampling*, arXiv:2407.21787: https://arxiv.org/abs/2407.21787
19. *Are More LLM Calls All You Need?* (accuracy non-monotone in call count), arXiv:2403.02419: https://arxiv.org/abs/2403.02419
20. Multi-agent debate against chain-of-thought and self-consistency, with model heterogeneity as the effective ingredient, arXiv:2502.08788: https://arxiv.org/abs/2502.08788
21. Overthinking: chain-of-thought length impairing reasoning, with a domain-dependent optimum, arXiv:2502.18080: https://arxiv.org/abs/2502.18080
22. *FrugalGPT*, cascades, arXiv:2305.05176: https://arxiv.org/abs/2305.05176; *RouteLLM*, pre-call routers, near-random off-distribution without in-domain labels, arXiv:2406.18665: https://arxiv.org/abs/2406.18665
23. `dsh-tool-subagent` and `dsh-subagent` in the installed runtime, read 2026-12-14: route inheritance, the reasoning-effort default on an explicit route, and the model-selection policy gate.
