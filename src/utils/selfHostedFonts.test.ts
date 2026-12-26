import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

describe('PD-20 self-hosted Latin variable fonts & tightened CSP', () => {
  it('removes third-party Google Fonts links and preconnects from index.html', () => {
    const html = readRepoFile('index.html');
    expect(html).not.toMatch(/fonts\.googleapis\.com/i);
    expect(html).not.toMatch(/fonts\.gstatic\.com/i);
  });

  it('tightens public/_headers CSP to remove Google Fonts origins and keep immutable /assets/* caching', () => {
    const headers = readRepoFile('public/_headers');
    expect(headers).not.toMatch(/fonts\.googleapis\.com/i);
    expect(headers).not.toMatch(/fonts\.gstatic\.com/i);

    const cspMatch = headers.match(/Content-Security-Policy:\s*(.+)/);
    expect(cspMatch).not.toBeNull();
    const csp = cspMatch![1];

    expect(csp).toMatch(/style-src\s+[^;]*'self'/);
    expect(csp).toMatch(/font-src\s+'self'\s+data:;/);
    expect(headers).toMatch(/\/assets\/\*\r?\n\s+Cache-Control:\s*public, max-age=31536000, immutable/);
  });

  it('declares Latin-only self-hosted variable WOFF2 @font-face rules with font-display: swap', () => {
    const css = readRepoFile('src/index.css');
    const faceBlocks = [...css.matchAll(/@font-face\s*\{[^}]+\}/g)].map((m) => m[0]);

    expect(faceBlocks).toHaveLength(2);
    expect(css).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/i);
    expect(css).not.toMatch(/cyrillic|greek|vietnamese|latin-ext|italic\.woff2/i);

    const expected = [
      {
        family: 'Plus Jakarta Sans',
        weight: '200 800',
        asset: '@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2',
      },
      {
        family: 'JetBrains Mono',
        weight: '100 800',
        asset: '@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2',
      },
    ];

    for (const item of expected) {
      const block = faceBlocks.find((b) => b.includes(`font-family: '${item.family}'`));
      expect(block, `missing @font-face for ${item.family}`).toBeDefined();
      expect(block).toContain('font-display: swap');
      expect(block).toContain(`font-weight: ${item.weight}`);
      expect(block).toContain(`url('${item.asset}') format('woff2')`);
      expect(existsSync(path.join(REPO_ROOT, 'node_modules', item.asset)), item.asset).toBe(true);
    }
  });
});
