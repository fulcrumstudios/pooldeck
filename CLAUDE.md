# Claude Code Instructions

> **MANDATORY:** Before editing any file or running Git commands in this repository, read and strictly follow the **Git & Multi-Session Workflow** and **Git Cleanup Protocol** in [`AGENTS.md`](AGENTS.md).

- Never work directly on `main` or inside the primary root folder — always verify `git branch --show-current` and `git worktree list` first and work inside an isolated worktree (`../worktrees/pooldeck-<short-name>`).
- On `"Run the Git Cleanup Protocol"`, execute the 6-step protocol in [`AGENTS.md`](AGENTS.md#git-cleanup-protocol).