import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDashboardStore } from '../store/useDashboardStore';
import { setSessionGeminiApiKey } from '../utils/geminiClient';
import { AiAdvisorView } from './AiAdvisorView';
import { SimpleMarkdown } from './SimpleMarkdown';

const store = () => useDashboardStore.getState();
const notify = vi.fn();
const keyField = () => screen.getByPlaceholderText(/Gemini API Key/);
const sse = (...events: unknown[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  store().resetAllData();
  store().updateAdvisorConfig({ engine: 'gemini_api', savedApiKey: '', rememberApiKeyLocally: false });
  setSessionGeminiApiKey('');
  notify.mockClear();
});
afterEach(() => void vi.unstubAllGlobals());

it('stores the API key only while Remember is ticked', () => {
  render(<AiAdvisorView onNotify={notify} />);
  fireEvent.change(keyField(), { target: { value: 'AIza-1' } });
  expect(store().advisorConfig.savedApiKey).toBe('');

  fireEvent.click(screen.getByLabelText('Remember'));
  expect(store().advisorConfig.savedApiKey).toBe('AIza-1');
  fireEvent.change(keyField(), { target: { value: 'AIza-2' } });
  expect(store().advisorConfig.savedApiKey).toBe('AIza-2');

  fireEvent.click(screen.getByLabelText('Remember'));
  expect(store().advisorConfig).toMatchObject({ savedApiKey: '', rememberApiKeyLocally: false });
});

it('shows an answer as it was sent, or why there is none', async () => {
  render(<AiAdvisorView onNotify={notify} />);
  fireEvent.change(keyField(), { target: { value: 'AIza-1' } });
  const ask = async (question: string) => {
    fireEvent.change(screen.getByPlaceholderText(/^Ask how/), { target: { value: question } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Ask' })));
  };

  vi.mocked(fetch).mockResolvedValue(sse({ event_type: 'step.delta', delta: { type: 'text', text: 'Use **Flow** first.' } }));
  await ask('Where do I start?');
  await waitFor(() => expect(screen.getByText('Flow').tagName).toBe('STRONG'));

  vi.mocked(fetch).mockResolvedValue(sse({ error: { message: 'model overloaded' } }));
  await ask('And then?');
  expect(await screen.findByRole('alert')).toHaveTextContent('Gemini stopped answering: model overloaded');
  expect(screen.getByText('And then?')).toBeInTheDocument();
});

describe('answers with Markdown', () => {
  const html = (content: string) => {
    const { container } = render(<SimpleMarkdown content={content} />);
    return (container.firstElementChild?.innerHTML ?? '').replace(/ class="[^"]*"/g, '');
  };

  it('keeps blank lines in code, also while the end of the code is still missing', () => {
    expect(html('Run:\n```bash\nnpm test\n\nnpm run build\n```\nDone.')).toBe('<p>Run:</p><pre>npm test\n\nnpm run build</pre><p>Done.</p>');
    expect(html('```js\nconst a = 1;')).toBe('<pre>const a = 1;</pre>');
  });

  it('separates headings, text and lists that follow each other directly', () => {
    expect(html('## Plan\nThis week:\n- one\n- **two**')).toBe('<h4>Plan</h4><p>This week:</p><ul><li>one</li><li><strong>two</strong></li></ul>');
  });

  it('keeps counting when something stands between the steps', () => {
    expect(html('1. First\n   more on it\n\n2. Second\n- detail\n3. Third')).toBe('<ol start="1"><li>First\nmore on it</li><li>Second</li></ol><ul><li>detail</li></ul><ol start="3"><li>Third</li></ol>');
  });

  it('shows markup from a model as text', () => {
    expect(html('<img src=x onerror=alert(1)> and `<b>`')).toBe('<p>&lt;img src=x onerror=alert(1)&gt; and <code>&lt;b&gt;</code></p>');
  });
});
