# pooldeck — Agent Guidelines (Single Source of Truth)

Shared instructions for all AI coding agents (`AGENTS.md` is canonical; [`CLAUDE.md`](CLAUDE.md) and [`.cursor/rules/git-hygiene.mdc`](.cursor/rules/git-hygiene.mdc) defer here).

## Repository Verification Scripts

- Typecheck: `npm run typecheck`
- Tests: `npm run test:run`
- Build: `npm run build` (plus `npm run build:extension` when touching `extension/`)

---

## Git & Multi-Session Workflow

Every agent and concurrent session MUST follow these mandatory rules:

- **Never work directly on `main`:** Every task or concurrent session MUST run on its own branch (`feat/<short-name>`, `fix/<short-name>`, or `chore/<short-name>`) inside an isolated sibling Git worktree (`../<repo-name>-<short-name>`, e.g., `../pooldeck-<short-name>`).
- **Start-of-session check:** Before editing any file, verify the current branch (`git branch --show-current`) and worktree (`git worktree list`). If on `main` or in the primary root folder, automatically create a new worktree and branch from the latest `origin/main` and switch all work to it:
  ```powershell
  git fetch origin --prune
  git worktree add --no-track -b <type>/<short-name> ../pooldeck-<short-name> origin/main
  ```
- **Frequent checkpoints:** Stage named files only (`git add <file1> <file2>`), commit logical milestones with clear, concise messages, and push the branch to `origin` (`git push -u origin <branch>`) after completing any working unit of code.
- **No destructive Git commands:** Never run `git push --force`, `git reset --hard`, `git clean -fd`, or delete branches/worktrees with unmerged commits without explicit user approval.
- **Merge over rebase:** When syncing a feature branch with `origin/main`, always use `git fetch origin` and `git merge origin/main` rather than `git rebase` to avoid history rewrites.

---

## Git Cleanup Protocol

Triggered by saying: **`"Run the Git Cleanup Protocol"`**

When triggered, execute these steps in order:

1. Run `git fetch --all --prune` and list all active worktrees (`git worktree list`) and unmerged branches (`git branch -a --no-merged origin/main`) with a 1-line summary of what each contains.
2. Check each branch for build/lint/test health using the repository's existing scripts (`npm run typecheck`, `npm run test:run`, `npm run build`, and `npm run build:extension` if extension files changed).
3. Merge `origin/main` into each ready branch (`git merge origin/main`) to surface conflicts early. If a conflict is trivial (e.g., lockfiles, imports, non-overlapping additions), resolve it and re-verify; if two branches intentionally changed the same logic, pause and ask the user which behavior to keep in plain English.
4. Squash-and-merge each approved, passing branch into `main`:
   - If `gh` is authenticated (`gh auth status`), use `gh pr create` + `gh pr merge --squash --delete-branch` (or omit `--delete-branch` if a sibling worktree currently holds the branch checked out, then delete the branch right after step 5).
   - Otherwise, from the clean primary `main` checkout, run `git merge --squash <branch>`, commit, and `git push origin main`.
5. Remove the merged worktrees (`git worktree remove <path>`), prune stale references (`git worktree prune`), and delete any remaining merged branch ref.
6. Leave `main` clean, pushed, and verified (`git pull --ff-only origin main` and `git status`), and output a short summary of what was merged and what is still in progress.
