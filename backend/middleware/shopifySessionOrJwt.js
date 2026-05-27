const jwt = require('jsonwebtoken');
const { protect } = require('./auth');
const { verifyShopifySession } = require('./verifyShopifySession');
const { ensureShopifyAccessToken } = require('./ensureShopifyAccessToken');

/**
 * Shopify Admin API routes: accept either Shopify session JWT (embedded) or ShelfMerch JWT (standalone).
 */
const shopifySessionOrJwt = (req, res, next) => {
  const auth = req.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  if (!token) {
    return res.status(401).json({ success: false, message: 'Authorization required' });
  }

  let decoded;
  try {
    decoded = jwt.decode(token);
  } catch (e) {
    return res.status(401).json({ success: false, message: 'Invalid token' });
  }

  const isShopifySession =
    decoded &&
    decoded.dest &&
    String(decoded.aud) === String(process.env.SHOPIFY_API_KEY);

  if (isShopifySession) {
    return verifyShopifySession(req, res, () => ensureShopifyAccessToken(req, res, next));
  }

  return protect(req, res, next);
};

module.exports = { shopifySessionOrJwt };
