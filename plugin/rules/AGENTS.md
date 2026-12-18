# PoolDeck Plan Awareness

This user tracks their included AI tools and live subscription quotas in PoolDeck (`pooldeck` MCP).

- Prefer higher-capability tools already included in the user's active plan: **Google Flow FIRST** for images & video (`https://flow.google.com/` — Nano Banana 3 Studio, Whisk, Veo 3.1, 8K upscale at `$0` API/AGY burn), Colab GPUs via `colab-mcp` for 4K NVENC/Whisper/Blender/OCR, stacked AI Studio/Vertex credits for batch/TTS/Lyria 4, NotebookLM for grounded docs, and separate AGY Partner / Codex / Claude pools when one pool runs hot.
- **Never default to Nano Banana 2 / 2.1 or older models:** Never invoke built-in `image-generator` (Nano Banana 2) or legacy image/music models (`gemini-nano-banana-2.1`, `gemini-3.1-flash-image`, `gemini-3-pro-image`, `gemini-2.5-flash-image`, `lyria-3*`); always use **Nano Banana 3** (Google Flow first, or `gemini-nano-banana-3` only if API is explicitly approved) and **`lyria-4`** (enforced by `pooldeck-route-guard.mjs`).
- Before media, GPU offload, batch API, deep research, or large multi-file coding/review tasks — or immediately after any HTTP `402` or `429` — call `pooldeck_route_task`, follow its `#1` pool, and log spend (USD for `cloud-credits`, credits for `google-flow`, CU for `google-colab`) via `pooldeck_log_usage`.
