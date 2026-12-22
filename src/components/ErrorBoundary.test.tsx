import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDashboardStore } from '../store/useDashboardStore';
import { ErrorBoundary } from './ErrorBoundary';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('replaces a broken part of the page with a way to reload and to save the data, without the API key', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const files: string[] = [];
  vi.stubGlobal('Blob', class { constructor(parts: string[]) { files.push(parts.join('')); } });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:backup', revokeObjectURL: () => {} }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  useDashboardStore.getState().updateAdvisorConfig({ savedApiKey: 'AIza-MINE', rememberApiKeyLocally: true });
  const Broken = (): never => {
    throw new Error('Failed to fetch dynamically imported module');
  };

  render(
    <>
      <p>Menu</p>
      <ErrorBoundary><Broken /></ErrorBoundary>
    </>
  );
  expect(screen.getByText('Menu')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Failed to fetch dynamically imported module');
  expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Save My Data' }));
  expect(JSON.parse(files[0])).toHaveProperty('pools');
  expect(files[0]).not.toContain('AIza-MINE');
});
