import { act, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePageMotion } from './use-page-motion';

let reduced: EventTarget & { matches: boolean };
let mobile: EventTarget & { matches: boolean };
let animations: Array<{ playState: string; cancel: ReturnType<typeof vi.fn> }>;
let animate: ReturnType<typeof vi.fn>;
const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
function Harness({ page = 'today' }: { page?: string }) {
  const ref = useRef<HTMLElement>(null);
  usePageMotion(ref, page);
  return <main ref={ref}><input aria-label="草稿" defaultValue="原草稿" /></main>;
}
beforeEach(() => {
  reduced = Object.assign(new EventTarget(), { matches: false });
  mobile = Object.assign(new EventTarget(), { matches: false });
  animations = [];
  animate = vi.fn(() => {
    const animation = { playState: 'running', cancel: vi.fn() };
    animation.cancel.mockImplementation(() => { animation.playState = 'idle'; });
    animations.push(animation);
    return animation;
  });
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  vi.stubGlobal('matchMedia', (query: string) => query.includes('reduced-motion') ? reduced : mobile);
  document.documentElement.dataset.inputModality = 'pointer';
});
afterEach(() => {
  if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
  else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  delete document.documentElement.dataset.inputModality;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('切页反馈不重挂载内容，不清草稿、焦点或滚动，也不因数据刷新重播', () => {
  const view = render(<Harness />);
  const main = view.getByRole('main');
  const input = view.getByLabelText('草稿');
  fireEvent.change(input, { target: { value: '未保存草稿' } });
  input.focus();
  main.scrollTop = 160;
  expect(animate).not.toHaveBeenCalled();
  view.rerender(<Harness page="students" />);
  expect(view.getByRole('main')).toBe(main);
  expect(view.getByLabelText('草稿')).toBe(input);
  expect(input).toHaveValue('未保存草稿');
  expect(input).toHaveFocus();
  expect(main.scrollTop).toBe(160);
  expect(animate).toHaveBeenCalledOnce();
  view.rerender(<Harness page="students" />);
  expect(animate).toHaveBeenCalledOnce();
});

it('连续切页从当前画面接续，取消旧动画，卸载后无残留', () => {
  const view = render(<Harness />);
  view.rerender(<Harness page="students" />);
  view.getByRole('main').style.opacity = '.94';
  view.getByRole('main').style.transform = 'translateY(2px)';
  view.rerender(<Harness page="finance" />);
  expect(animations[0].cancel).toHaveBeenCalledOnce();
  expect(animate.mock.calls[1][0][0]).toEqual({ opacity: '0.94', transform: 'translateY(2px)' });
  view.unmount();
  expect(animations[1].cancel).toHaveBeenCalledOnce();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
  expect(animations[1].cancel).toHaveBeenCalledOnce();
});

it('键盘立即取消装饰运动，键盘导航不启动下一段动画', () => {
  const view = render(<Harness />);
  view.rerender(<Harness page="students" />);
  fireEvent.keyDown(document, { key: 'Tab' });
  expect(animations[0].cancel).toHaveBeenCalledOnce();
  document.documentElement.dataset.inputModality = 'keyboard';
  view.rerender(<Harness page="finance" />);
  expect(animate).toHaveBeenCalledOnce();
});

it('运行中改变减少动态效果偏好立即停止，随后切页不再运动', () => {
  const view = render(<Harness />);
  view.rerender(<Harness page="students" />);
  act(() => { reduced.matches = true; reduced.dispatchEvent(new Event('change')); });
  expect(animations[0].cancel).toHaveBeenCalledOnce();
  view.rerender(<Harness page="finance" />);
  expect(animate).toHaveBeenCalledOnce();
});

it('手机助手不叠加切页动画；桌面助手仅淡入，保留键盘视口同步', () => {
  const view = render(<Harness />);
  mobile.matches = true;
  view.rerender(<Harness page="agent" />);
  expect(animate).not.toHaveBeenCalled();
  view.rerender(<Harness page="today" />);
  mobile.matches = false;
  view.rerender(<Harness page="agent" />);
  expect(animate.mock.calls.at(-1)![0][0].transform).toBe('none');
  act(() => { mobile.matches = true; mobile.dispatchEvent(new Event('change')); });
  expect(animations.at(-1)!.cancel).toHaveBeenCalledOnce();
});

it('浏览器缺少动画API时仍正常切页并保留内容', () => {
  Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  const view = render(<Harness />);
  view.rerender(<Harness page="students" />);
  expect(view.getByLabelText('草稿')).toHaveValue('原草稿');
  expect(animate).not.toHaveBeenCalled();
});
