import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useInputModality } from './use-input-modality';

it('指针与键盘切换立即更新动效模式，卸载移除监听器', () => {
  const root = document.documentElement;
  const { unmount } = renderHook(useInputModality);
  expect(root.dataset.inputModality).toBe('keyboard');
  act(() => document.dispatchEvent(new Event('pointerdown', { bubbles: true })));
  expect(root.dataset.inputModality).toBe('pointer');
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })));
  expect(root.dataset.inputModality).toBe('keyboard');
  unmount();
  expect(root.dataset.inputModality).toBeUndefined();
  document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(root.dataset.inputModality).toBeUndefined();
});
