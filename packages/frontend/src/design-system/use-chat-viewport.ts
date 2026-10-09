import { useLayoutEffect, type RefObject } from 'react';

/** Follow the browser's keyboard animation instead of animating a second offset. */
export function useChatViewport(ref: RefObject<HTMLDivElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const shell = ref.current;
    const viewport = window.visualViewport;
    if (!enabled || !shell || !viewport) return;
    const mobile = window.matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 500px)');
    let frame = 0;
    const layoutHeight = () => Math.max(document.documentElement.clientHeight, window.innerHeight, viewport.height);
    const clear = () => {
      delete shell.dataset.chatViewport;
      delete shell.dataset.chatKeyboard;
      shell.style.removeProperty('--chat-viewport-height');
      shell.style.removeProperty('--chat-viewport-top');
    };
    const update = () => {
      frame = 0;
      if (!mobile.matches) { clear(); return; }
      // Pinch zoom must retain the browser's own panning and magnification.
      if (Math.abs(viewport.scale - 1) > 0.01 || viewport.height <= 0) return;
      const focused = shell.querySelector('.assistant-composer textarea') === document.activeElement;
      const baseline = layoutHeight();
      const messages = shell.querySelector<HTMLElement>('.assistant-conversation-body');
      const pinned = messages && messages.scrollHeight - messages.scrollTop - messages.clientHeight <= 72;
      const height = `${viewport.height}px`;
      const changed = shell.style.getPropertyValue('--chat-viewport-height') !== height;
      shell.dataset.chatViewport = 'true';
      shell.dataset.chatKeyboard = String((focused || shell.dataset.chatKeyboard === 'true') && baseline - viewport.height > 100);
      shell.style.setProperty('--chat-viewport-height', height);
      shell.style.setProperty('--chat-viewport-top', `${Math.max(0, viewport.offsetTop)}px`);
      // Keep the newest message attached to the composer; never jump readers to the end.
      if (changed && pinned && messages) messages.scrollTop = messages.scrollHeight;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    mobile.addEventListener('change', schedule);
    shell.addEventListener('focusin', schedule);
    shell.addEventListener('focusout', schedule);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      mobile.removeEventListener('change', schedule);
      shell.removeEventListener('focusin', schedule);
      shell.removeEventListener('focusout', schedule);
      clear();
    };
  }, [enabled, ref]);
}
