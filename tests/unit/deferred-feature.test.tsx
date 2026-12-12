// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LocaleProvider } from '../../src/renderer/i18n';
import { deferredFeature } from '../../src/renderer/deferred-feature';
import { featureLoader } from '../../src/renderer/feature-loader';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('retries a failed navigation locally, preserving siblings and using current props', async () => {
  const load = vi.fn(async () => ({ default: ({ label }: { label: string }) => <p>{label}</p> }))
    .mockRejectedValueOnce(new Error('module offline'));
  const Module = deferredFeature(featureLoader(load).load);
  const host = document.createElement('div');
  const root = createRoot(host, { onCaughtError: vi.fn() });
  const render = (label: string) => root.render(<LocaleProvider initialPreference="en">
    <input /><Module label={label} />
  </LocaleProvider>);
  try {
    await act(() => render('first'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Try again');
    const draft = host.querySelector('input')!;
    draft.value = 'preserved';
    await act(() => render('second'));
    await act(() => host.querySelector('button')!.click());
    expect(load).toHaveBeenCalledTimes(2);
    expect(host.querySelector('p')?.textContent).toBe('second');
    expect(host.querySelector('input')?.value).toBe('preserved');
  } finally { await act(() => root.unmount()); }
});
