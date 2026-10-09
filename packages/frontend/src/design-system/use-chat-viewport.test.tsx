import { act, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useChatViewport } from './use-chat-viewport';

let viewport: EventTarget & { height: number; width: number; offsetTop: number; scale: number };
let media: EventTarget & { matches: boolean };
function Harness({ enabled = true }: { enabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useChatViewport(ref, enabled);
  return <div ref={ref} data-testid="shell"><div className="assistant-conversation-body" data-testid="messages" /><form className="assistant-composer"><textarea /></form></div>;
}
beforeEach(() => {
  vi.useFakeTimers();
  viewport = Object.assign(new EventTarget(), { height: 800, width: 390, offsetTop: 0, scale: 1 });
  media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('visualViewport', viewport);
  vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('matchMedia', () => media);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const flush = () => act(() => vi.advanceTimersByTime(16));
const resize = (height: number, offsetTop = 0) => {
  viewport.height = height; viewport.offsetTop = offsetTop;
  act(() => { viewport.dispatchEvent(new Event('resize')); viewport.dispatchEvent(new Event('scroll')); });
  flush();
};

it('follows keyboard opening, changing height and closing, without accumulating an offset', () => {
  const view = render(<Harness />);
  const shell = view.getByTestId('shell');
  act(() => view.container.querySelector('textarea')!.focus());
  resize(480, 24);
  expect(shell.style.getPropertyValue('--chat-viewport-height')).toBe('480px');
  expect(shell.style.getPropertyValue('--chat-viewport-top')).toBe('24px');
  expect(shell.dataset.chatKeyboard).toBe('true');
  resize(430, 0);
  expect(shell.style.getPropertyValue('--chat-viewport-height')).toBe('430px');
  resize(800);
  expect(shell.dataset.chatKeyboard).toBe('false');
  expect(shell.style.getPropertyValue('--chat-viewport-top')).toBe('0px');
});

it('keeps the newest message with the composer, but preserves a reader in history', () => {
  const view = render(<Harness />);
  const messages = view.getByTestId('messages');
  Object.defineProperties(messages, { scrollHeight: { value: 1200 }, clientHeight: { value: 600 } });
  messages.scrollTop = 600;
  resize(500);
  expect(messages.scrollTop).toBe(1200);
  messages.scrollTop = 170;
  fireEvent.scroll(messages);
  resize(450);
  expect(messages.scrollTop).toBe(170);
});

it('does not fight pinch zoom, and resumes correct geometry when zoom resets', () => {
  const view = render(<Harness />);
  viewport.scale = 2;
  resize(250, 90);
  expect(view.getByTestId('shell').style.getPropertyValue('--chat-viewport-height')).toBe('800px');
  viewport.scale = 1;
  resize(800);
  expect(view.getByTestId('shell').style.getPropertyValue('--chat-viewport-top')).toBe('0px');
});

it('tracks a touch phone rotating to landscape and back while the keyboard changes', () => {
  const view = render(<Harness />);
  const shell = view.getByTestId('shell');
  expect(window.matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 500px)').matches).toBe(true);
  viewport.width = 844;
  act(() => view.container.querySelector('textarea')!.focus());
  resize(500);
  vi.stubGlobal('innerHeight', 390);
  resize(210);
  expect(shell.style.getPropertyValue('--chat-viewport-height')).toBe('210px');
  expect(shell.dataset.chatKeyboard).toBe('true');
  resize(390);
  expect(shell.dataset.chatKeyboard).toBe('false');
  viewport.width = 390;
  vi.stubGlobal('innerHeight', 844);
  resize(844);
  expect(shell.dataset.chatKeyboard).toBe('false');
  resize(544);
  expect(shell.dataset.chatKeyboard).toBe('true');
});

it('clears geometry outside mobile chat and cancels pending callbacks on unmount', () => {
  const view = render(<Harness />);
  const shell = view.getByTestId('shell');
  media.matches = false;
  act(() => media.dispatchEvent(new Event('change')));
  flush();
  expect(shell.dataset.chatViewport).toBeUndefined();
  media.matches = true;
  resize(800);
  view.rerender(<Harness enabled={false} />);
  expect(shell.style.getPropertyValue('--chat-viewport-height')).toBe('');
  view.rerender(<Harness />);
  act(() => viewport.dispatchEvent(new Event('resize')));
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
  expect(shell.dataset.chatViewport).toBeUndefined();
});

it('falls back to existing CSS when VisualViewport is unavailable', () => {
  vi.stubGlobal('visualViewport', undefined);
  const view = render(<Harness />);
  expect(view.getByTestId('shell').dataset.chatViewport).toBeUndefined();
});
