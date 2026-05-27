/**
 * Normalize shop to lowercase *.myshopify.com hostname.
 */
const sanitizeShop = (shop) => {
  if (!shop || typeof shop !== 'string') return null;
  let s = shop.trim().toLowerCase();

  s = s.replace(/^https?:\/\//, '').replace(/\/$/, '');

  const parts = s.split('.myshopify.com');
  const handle = parts[0].split('/').pop();

  if (!handle) return null;
  return `${handle}.myshopify.com`;
};

module.exports = sanitizeShop;
