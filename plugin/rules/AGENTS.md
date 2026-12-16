# PoolDeck Plan Awareness

This user tracks their included AI tools and live subscription quotas in PoolDeck (`pooldeck` MCP).

- Prefer higher-capability tools already included in the user's active plan (Google Flow for Veo/Nano Banana 3 media, Colab GPUs via `colab-mcp` for 4K video/Whisper/Blender/OCR, stacked AI Studio/Vertex credits for batch/TTS/Lyria, NotebookLM for grounded docs, and separate AGY Partner / Codex / Claude pools when one pool runs hot) rather than settling for generic fallbacks.
- Before heavy media, GPU offload, batch API, deep research, or large multi-file coding/review tasks — or immediately after any HTTP `402` or `429` — call `pooldeck_route_task` (and log spend or `402`/`429` depletion via `pooldeck_log_usage`).
