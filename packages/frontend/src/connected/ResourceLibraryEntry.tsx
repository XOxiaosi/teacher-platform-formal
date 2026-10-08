/** The desktop applications share cookies only on the same loopback hostname. */
export function ResourceLibraryEntry() {
  const { hostname, protocol } = window.location;
  if (!['localhost', '127.0.0.1'].includes(hostname)) return null;
  return <a className="button secondary small" href={`${protocol}//${hostname}:8766/`}>教学资料库</a>;
}
