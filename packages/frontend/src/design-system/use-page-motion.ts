import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/** Route feedback never remounts content or waits before making it interactive. */
export function usePageMotion(ref: RefObject<HTMLElement | null>, page: string) {
  const previousPage = useRef(page);
  const motion = useRef<Animation | null>(null);

  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const mobile = window.matchMedia?.('(max-width: 760px), (pointer: coarse) and (max-height: 500px)');
    const stop = () => { motion.current?.cancel(); motion.current = null; };
    const preferenceChanged = () => { if (reduced?.matches) stop(); };
    const viewportChanged = () => { if (mobile?.matches && previousPage.current === 'agent') stop(); };
    reduced?.addEventListener?.('change', preferenceChanged);
    mobile?.addEventListener?.('change', viewportChanged);
    document.addEventListener('keydown', stop, true);
    return () => {
      stop();
      reduced?.removeEventListener?.('change', preferenceChanged);
      mobile?.removeEventListener?.('change', viewportChanged);
      document.removeEventListener('keydown', stop, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    const element = ref.current;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const mobileChat = page === 'agent' && window.matchMedia?.('(max-width: 760px), (pointer: coarse) and (max-height: 500px)').matches;
    if (!element?.animate || !reduced || reduced.matches || mobileChat || document.documentElement.dataset.inputModality === 'keyboard') {
      motion.current?.cancel();
      motion.current = null;
      return;
    }
    // Read before cancelling so another route continues from the current frame.
    const current = getComputedStyle(element);
    const running = motion.current?.playState === 'running';
    const start = {
      opacity: running ? current.opacity : '.96',
      transform: page === 'agent' ? 'none' : running ? current.transform : 'translateY(6px)',
    };
    const easing = current.getPropertyValue('--ease-out').trim() || 'cubic-bezier(.23, 1, .32, 1)';
    motion.current?.cancel();
    motion.current = element.animate([start, { opacity: '1', transform: 'none' }], { duration: 200, easing });
  }, [page, ref]);
}
