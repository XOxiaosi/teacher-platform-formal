import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useScrollVisibility } from './use-scroll-visibility';

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

it('tracks independent native page and portal scrolling, then hides each thumb after inactivity', () => {
  vi.useFakeTimers();
  const page = document.createElement('main');
  page.className = 'studio-main';
  const dialog = document.createElement('div');
  dialog.dataset.slot = 'dialog-content';
  const unrelated = document.createElement('textarea');
  document.body.append(page, dialog, unrelated);
  const { unmount } = renderHook(useScrollVisibility);
  const scroll = (target: HTMLElement) => act(() => { target.dispatchEvent(new Event('scroll')); });
  scroll(page);
  act(() => vi.advanceTimersByTime(600));
  scroll(dialog);
  scroll(page);
  scroll(unrelated);
  expect(page).toHaveAttribute('data-scroll-active', 'true');
  expect(dialog).toHaveAttribute('data-scroll-active', 'true');
  expect(unrelated).not.toHaveAttribute('data-scroll-active');
  act(() => vi.advanceTimersByTime(600));
  scroll(dialog);
  act(() => vi.advanceTimersByTime(300));
  expect(page).not.toHaveAttribute('data-scroll-active');
  expect(dialog).toHaveAttribute('data-scroll-active', 'true');
  act(() => vi.advanceTimersByTime(600));
  expect(dialog).not.toHaveAttribute('data-scroll-active');
  scroll(page);
  unmount();
  expect(page).not.toHaveAttribute('data-scroll-active');
  expect(vi.getTimerCount()).toBe(0);
  scroll(page);
  expect(page).not.toHaveAttribute('data-scroll-active');
});
