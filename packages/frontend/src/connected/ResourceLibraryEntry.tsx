/** The desktop applications share cookies only on the same loopback hostname. */
export function ResourceLibraryEntry() {
  const configured = import.meta.env.VITE_RESOURCE_LIBRARY_URL?.trim();
  if (configured) {
    try {
      const url = new URL(configured, window.location.origin);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      return <a className="button secondary small" href={url.href}>教学资料库</a>;
    } catch { return null; }
  }
  // Public images erase the desktop fallback; local desktop builds retain it.
  if (import.meta.env.VITE_PUBLIC_DEPLOYMENT === 'true') return null;
  const { hostname, protocol } = window.location;
  if (!['localhost', '127.0.0.1'].includes(hostname)) return null;
  return <a className="button secondary small" href={`${protocol}//${hostname}:8766/`}>教学资料库</a>;
}
