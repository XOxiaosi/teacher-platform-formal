import { useEffect } from 'react';

/** Decoration follows input mode; business actions never wait for animations. */
export function useInputModality() {
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.dataset.inputModality;
    root.dataset.inputModality = 'keyboard';
    const keyboard = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey && !event.altKey) root.dataset.inputModality = 'keyboard';
    };
    const pointer = () => { root.dataset.inputModality = 'pointer'; };
    document.addEventListener('keydown', keyboard, true);
    document.addEventListener('pointerdown', pointer, true);
    return () => {
      document.removeEventListener('keydown', keyboard, true);
      document.removeEventListener('pointerdown', pointer, true);
      if (previous === undefined) delete root.dataset.inputModality;
      else root.dataset.inputModality = previous;
    };
  }, []);
}
