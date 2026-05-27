const ShopifyStore = require('../models/ShopifyStore');
const User = require('../models/User');
const { exchangeSessionTokenForOfflineAccessToken } = require('../services/shopifyTokenExchange');

/**
 * After verifyShopifySession: ensure ShopifyStore has accessToken (offline exchange if needed),
 * attach req.shopifyStore and req.user when the store is linked to a merchant.
 */
const ensureShopifyAccessToken = async (req, res, next) => {
  try {
    const shop = req.shop;
    const sessionToken = req.shopifySessionToken;

    if (!shop || !sessionToken) {
      return res.status(401).json({ success: false, message: 'Shopify session required' });
    }

    let store = await ShopifyStore.findOne({ shop, isActive: true });

    if (!store) {
      return res.status(404).json({
        success: false,
        message: 'Shop not installed. Complete OAuth from Shopify admin first.',
        code: 'SHOPIFY_NOT_INSTALLED',
      });
    }

    if (!store.accessToken) {
      try {
        const accessToken = await exchangeSessionTokenForOfflineAccessToken({
          shop,
          sessionToken,
        });
        store.accessToken = accessToken;
        await store.save();
      } catch (exErr) {
        console.error('[ensureShopifyAccessToken] Token exchange failed:', exErr.message);
        return res.status(502).json({
          success: false,
          message: 'Could not obtain Shopify access token. Try reinstalling the app.',
          code: 'SHOPIFY_TOKEN_EXCHANGE_FAILED',
        });
      }
    }

    req.shopifyStore = store;

    if (store.merchantId) {
      const user = await User.findById(store.merchantId).select('-password');
      if (user && user.isActive) {
        req.user = user;
      }
    }

    return next();
  } catch (err) {
    console.error('[ensureShopifyAccessToken]', err);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
};

module.exports = { ensureShopifyAccessToken };
