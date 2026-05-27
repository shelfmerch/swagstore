const jwt = require('jsonwebtoken');
const User = require('../models/User');

/**
 * After Shopify session is verified: require ShelfMerch JWT in X-ShelfMerch-Authorization (e.g. link-account).
 */
const requireXShelfMerchJwt = async (req, res, next) => {
  const h = req.get('x-shelfmerch-authorization') || '';
  if (!h.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      message: 'ShelfMerch login required. Sign in, then return to the app.',
      code: 'SHELF_MERCH_AUTH_REQUIRED',
    });
  }
  const shelfToken = h.slice(7).trim();
  try {
    const decoded = jwt.verify(shelfToken, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select('-password');
    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'Invalid ShelfMerch session' });
    }
    req.user = user;
    return next();
  } catch (e) {
    return res.status(401).json({ success: false, message: 'Invalid ShelfMerch token' });
  }
};

module.exports = { requireXShelfMerchJwt };
