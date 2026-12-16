import type { AttachedProjectLink, DashboardState, GitHubRepoSummary, ProjectSignal, ProjectSignalBundle } from '../types/dashboard';

export function extractUrlsFromText(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? [];
  return Array.from(new Set(matches.map((u) => u.replace(/[.,;:!?]+$/, ''))));
}

export function parseGitHubRepoUrl(url: string): { owner: string; repo: string } | null {
  try {
    const u = new URL(url);
    if (!/^(www\.)?github\.com$/i.test(u.hostname)) return null;
    const [owner, rawRepo] = u.pathname.split('/').filter(Boolean);
    if (!owner || !rawRepo) return null;
    return { owner, repo: rawRepo.replace(/\.git$/i, '') };
  } catch {
    return null;
  }
}

export async function fetchGitHubRepos(options: { username?: string; personalAccessToken?: string }): Promise<GitHubRepoSummary[]> {
  const token = options.personalAccessToken?.trim();
  const user = (options.username ?? '').trim().replace(/^@/, '');
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const endpoint = token && !user
    ? 'https://api.github.com/user/repos?sort=pushed&per_page=15&affiliation=owner'
    : `https://api.github.com/users/${encodeURIComponent(user)}/repos?sort=pushed&per_page=15`;
  const resp = await fetch(endpoint, { headers });
  if (!resp.ok) throw new Error(`GitHub API error (${resp.status}). Check username or token.`);
  const raw = (await resp.json()) as Array<Record<string, unknown>>;
  return raw.slice(0, 12).map((r) => ({
    id: Number(r.id),
    name: String(r.name ?? ''),
    fullName: String(r.full_name ?? ''),
    description: typeof r.description === 'string' ? r.description : null,
    language: typeof r.language === 'string' ? r.language : null,
    topics: Array.isArray(r.topics) ? r.topics.map(String).slice(0, 6) : [],
    stars: Number(r.stargazers_count ?? 0),
    pushedAt: String(r.pushed_at ?? new Date().toISOString()),
    htmlUrl: String(r.html_url ?? ''),
    homepage: typeof r.homepage === 'string' && r.homepage ? r.homepage : null,
    isPrivate: Boolean(r.private),
    includedInContext: true,
  }));
}

export async function resolveProjectLink(rawUrl: string, token?: string): Promise<AttachedProjectLink> {
  const url = rawUrl.trim();
  const gh = parseGitHubRepoUrl(url);
  if (gh) {
    try {
      const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const resp = await fetch(`https://api.github.com/repos/${gh.owner}/${gh.repo}`, { headers });
      if (resp.ok) {
        const r = (await resp.json()) as Record<string, unknown>;
        const repoContext: GitHubRepoSummary = {
          id: Number(r.id), name: String(r.name ?? gh.repo), fullName: String(r.full_name ?? `${gh.owner}/${gh.repo}`),
          description: typeof r.description === 'string' ? r.description : null, language: typeof r.language === 'string' ? r.language : null,
          topics: Array.isArray(r.topics) ? r.topics.map(String).slice(0, 6) : [], stars: Number(r.stargazers_count ?? 0),
          pushedAt: String(r.pushed_at ?? new Date().toISOString()), htmlUrl: String(r.html_url ?? url),
          homepage: typeof r.homepage === 'string' && r.homepage ? r.homepage : null, isPrivate: Boolean(r.private), includedInContext: true,
        };
        return { id: `link-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, url, kind: 'github_repo', title: repoContext.fullName, summary: repoContext.description ?? undefined, repoContext };
      }
    } catch { /* fallback to generic web link */ }
  }
  const u = new URL(url);
  return { id: `link-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, url, kind: gh ? 'github_repo' : 'web_url', title: gh ? `${gh.owner}/${gh.repo}` : `${u.hostname}${u.pathname === '/' ? '' : u.pathname}` };
}

export function buildProjectLinksContextBlock(links: AttachedProjectLink[]): string {
  if (!links.length) return '';
  return `\n### Attached Project Links\n${links.map((l) => `- ${l.title}: ${l.url}${l.summary ? ` — ${l.summary}` : ''}`).join('\n')}`;
}

export function buildDemoProjectSignalBundles(now: Date = new Date()): ProjectSignalBundle[] {
  const iso = now.toISOString();
  const ago = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();
  return [
    {
      projectId: 'demo_pooldeck', name: 'PoolDeck', source: 'demo', language: 'TypeScript / React', isPublicFacing: true,
      lastCommitAt: ago(3), recentCommitCount7d: 8, scannedAt: iso,
      signals: [
        { kind: 'subsystem_concentration', summary: 'Recent work concentrated in src/utils (4 files) — high value for fresh-perspective audit.', confidence: 'high', files: ['src/utils/nextMovesEngine.ts', 'src/utils/localBridge.ts'] },
        { kind: 'visual_flow_opportunity', summary: 'UI updated without refreshed demo clips — strong Google Flow match.', confidence: 'high', files: ['src/App.tsx', 'src/components/PoolCard.tsx'] },
      ],
      handoffBrief: {
        whereLeftOff: 'On branch "main" — last commit 3h ago: optimize multi-provider sync.',
        activeBranch: 'main', recentCommits: [{ subject: 'optimize multi-provider sync', ageLabel: '3h ago' }], dirtyFilesPreview: [],
        keyPoints: ['Primary stack: TypeScript / React (tests configured).'],
        openDecisions: [{ id: 'dec-demo-1', question: 'Cut a 45s Veo showcase clip before launch?', optionsHint: 'Flow clip / Ship directly' }],
      },
    },
    {
      projectId: 'demo_worker_api', name: 'Edge Billing Worker', source: 'demo', language: 'TypeScript', isPublicFacing: false,
      lastCommitAt: ago(18), recentCommitCount7d: 4, scannedAt: iso,
      signals: [{ kind: 'code_without_tests', summary: '3 source files changed with 0 test files updated alongside them.', confidence: 'high', files: ['src/billing.ts', 'src/webhook.ts'] }],
      handoffBrief: {
        whereLeftOff: 'Last commit 18h ago: webhook idempotency guard.',
        activeBranch: 'main', recentCommits: [{ subject: 'webhook idempotency guard', ageLabel: '18h ago' }], dirtyFilesPreview: [],
        keyPoints: ['Cloudflare Worker + Stripe webhooks'],
        openDecisions: [{ id: 'dec-demo-2', question: 'Lock down webhook regression tests first?', optionsHint: 'Add tests (Codex) / Defer' }],
      },
    },
    {
      projectId: 'demo_game_proto', name: 'Tactics Arena', source: 'demo', language: 'TypeScript / Canvas', isPublicFacing: true,
      lastCommitAt: ago(140), recentCommitCount7d: 1, scannedAt: iso,
      signals: [{ kind: 'stale_wip_branch', summary: 'Branch "feat/boss-ai" idle for 14d — finish or clean up.', confidence: 'medium', branch: 'feat/boss-ai', daysSinceChange: 14 }],
      handoffBrief: {
        whereLeftOff: 'Quiet 6d — idle branch feat/boss-ai awaiting review.',
        activeBranch: 'main', recentCommits: [{ subject: 'tune unit pathfinding', ageLabel: '6d ago' }], dirtyFilesPreview: [],
        keyPoints: ['Browser game prototype'],
        openDecisions: [{ id: 'dec-demo-3', question: 'Merge or archive feat/boss-ai?', optionsHint: 'Cherry-pick / Archive' }],
      },
    },
  ];
}

export function buildMergedProjectSignalBundles(state: DashboardState, now: Date = new Date()): ProjectSignalBundle[] {
  const local = state.localProjectSignals ?? [];
  const ghRepos = (state.githubContext?.repos ?? []).filter((r) => r.includedInContext);
  const byName = new Map<string, ProjectSignalBundle>();
  for (const p of local) byName.set(p.name.toLowerCase(), p);

  for (const r of ghRepos) {
    if (byName.has(r.name.toLowerCase())) continue;
    const days = Math.max(0, Math.floor((now.getTime() - Date.parse(r.pushedAt)) / 86400_000));
    const signals: ProjectSignal[] = [
      days <= 7
        ? { kind: 'recent_release_polish', summary: `Pushed ${days}d ago — good candidate for tests or Flow showcase.`, confidence: 'medium' }
        : { kind: 'interface_docs_drift', summary: `Quiet for ${days}d — revisit README & next milestone.`, confidence: 'low' },
    ];
    byName.set(r.name.toLowerCase(), {
      projectId: `gh_${r.id}`, name: r.name, source: 'github', language: r.language, homepage: r.homepage, htmlUrl: r.htmlUrl,
      isPublicFacing: !r.isPrivate, lastCommitAt: r.pushedAt, recentCommitCount7d: days <= 7 ? 2 : 0, signals, scannedAt: now.toISOString(),
    });
  }
  const merged = Array.from(byName.values());
  return merged.length > 0 ? merged : buildDemoProjectSignalBundles(now);
}
