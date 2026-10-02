// Intentionally independent of route/query input: the native entry may only
// navigate to the configured, reviewed platform origin.
function connectionUrl(origin) {
  if (typeof origin !== 'string' || !/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(origin)) return '';
  const hostname = origin.slice(8).toLowerCase();
  if (!hostname.includes('.') || /^\d+(?:\.\d+){3}$/.test(hostname) || /(^|\.)(localhost|test|invalid|example)$/.test(hostname)
    || /(^|\.)example\.(com|org|net)$/.test(hostname)) return '';
  return `${origin}/#/settings/wechat`;
}
module.exports = { connectionUrl };
