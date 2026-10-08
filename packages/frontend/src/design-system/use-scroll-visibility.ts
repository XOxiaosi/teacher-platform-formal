import { useEffect } from 'react';

const scrollSurfaces = '.studio-main, .studio-sidebar, .week-scroll, [data-slot="dialog-content"], [data-slot="sheet-content"]';

/** Keep native scrolling and drag handles; reveal each surface's thumb only while scrolling. */
export function useScrollVisibility() {
  useEffect(() => {
    const timers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
    const onScroll = (event: Event) => {
      const surface = event.target;
      if (!(surface instanceof HTMLElement) || !surface.matches(scrollSurfaces)) return;
      const pending = timers.get(surface);
      if (pending !== undefined) clearTimeout(pending);
      surface.dataset.scrollActive = 'true';
      timers.set(surface, setTimeout(() => {
        delete surface.dataset.scrollActive;
        timers.delete(surface);
      }, 900));
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      timers.forEach((timer, surface) => {
        clearTimeout(timer);
        delete surface.dataset.scrollActive;
      });
    };
  }, []);
}
