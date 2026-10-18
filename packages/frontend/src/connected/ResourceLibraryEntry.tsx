/** Optional separate library, shown only on the resources page. */
export function externalResourceLibraryUrl(): string | undefined {
  const configured = import.meta.env.VITE_RESOURCE_LIBRARY_URL?.trim();
  let externalUrl: string | undefined;
  if (configured) {
    try {
      const url = new URL(configured, window.location.origin);
      if (!['http:', 'https:'].includes(url.protocol)) return undefined;
      externalUrl = url.href;
    } catch { return undefined; }
  }
  // Public images erase the desktop fallback; local desktop builds retain it.
  const { hostname, protocol } = window.location;
  if (!externalUrl && import.meta.env.VITE_PUBLIC_DEPLOYMENT !== 'true' && ['localhost', '127.0.0.1'].includes(hostname)) externalUrl = `${protocol}//${hostname}:8766/`;
  return externalUrl;
}

export function ResourceLibraryEntry() {
  const url = externalResourceLibraryUrl();
  return url ? <a className="button secondary small" href={url}>教学资料库</a> : null;
}
