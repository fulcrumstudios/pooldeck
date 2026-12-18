# PoolDeck Plan Awareness

This user tracks their included AI tools and live subscription quotas in PoolDeck (`pooldeck` MCP).

- Prefer higher-capability tools already included in the user's active plan: **Google Flow FIRST** for images & video (Nano Banana 3 Studio, Whisk, Veo 3.1, 8K upscale — `$0` API/AGY burn), Colab GPUs via `colab-mcp` for 4K NVENC/Whisper/Blender/OCR, stacked AI Studio/Vertex credits for batch/TTS/Lyria 4, NotebookLM for grounded docs, and separate AGY Partner / Codex / Claude pools when one pool runs hot.
- **Never silently bypass Google Flow** to paid `gemini-api image`/`video` billing or Antigravity's older Nano Banana 2 `image-generator` subagent when monthly Flow credits are open; drive `https://labs.google/fx/tools/flow` in Chrome (`:9333`) if signed in, or offer a 1-time sign-in / Flow prompt pack / explicit API override.
- Before media, GPU offload, batch API, deep research, or large multi-file coding/review tasks — or immediately after any HTTP `402` or `429` — call `pooldeck_route_task`, follow its `#1` pool, and log spend (USD for `cloud-credits`, credits for `google-flow`, CU for `google-colab`) via `pooldeck_log_usage`.
