/** Public deployment metadata; unset for local and isolated test builds. */
export function SiteRegistration() {
  const number = import.meta.env.VITE_SITE_ICP_NUMBER?.trim();
  if (!number) return null;
  return <p style={{ margin: '12px 0 0', fontSize: 11, textAlign: 'center', color: '#766d63' }}>
    <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">{number}</a>
  </p>;
}
