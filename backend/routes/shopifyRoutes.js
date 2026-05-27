const express = require('express');
const router = express.Router();
const axios = require('axios');
const Shopify = require('shopify-api-node');
const crypto = require('crypto');
const { verifyShopifyOAuth, verifyShopifyWebhook } = require('../utils/shopifyUtils');
const ShopifyStore = require('../models/ShopifyStore');
const WebhookEvent = require('../models/WebhookEvent');
const Order = require('../models/Order');
const ShopifyOrder = require('../models/ShopifyOrder');
const ShopifyProduct = require('../models/ShopifyProduct');
const FulfillmentOrder = require('../models/FulfillmentOrder');
const { requireStoreOwnership } = require('../middleware/requireStoreOwnership');
const { verifyShopifySession } = require('../middleware/verifyShopifySession');
const { ensureShopifyAccessToken } = require('../middleware/ensureShopifyAccessToken');
const { requireXShelfMerchJwt } = require('../middleware/requireXShelfMerchJwt');
const { shopifySessionOrJwt } = require('../middleware/shopifySessionOrJwt');
const sanitizeShop = require('../utils/sanitizeShop');
const { syncForShop, ShopifyApiError, SYNC_MODE } = require('../services/shopifySync');

const requireLinkedMerchant = (req, res, next) => {
  if (!req.user || !req.user._id) {
    return res.status(403).json({
      success: false,
      message: 'Link your ShelfMerch account to this Shopify store.',
      code: 'SHOPIFY_LINK_REQUIRED',
    });
  }
  return next();
};

// Helper: Forward ShopifyApiError cleanly to client
const handleShopifyError = (error, res) => {
  if (error instanceof ShopifyApiError) {
    return res.status(error.shopifyStatus).json({
      success: false,
      source: 'shopify',
      status: error.shopifyStatus,
      data: error.shopifyData
    });
  }
  console.error('[Shopify Error]', error.message);
  return res.status(500).json({ success: false, message: error.message });
};

/**
 * Ensure a webhook exists, reusing it if already registered (Idempotent).
 */
async function ensureWebhook(shop, accessToken, topic, address) {
  try {
    const url = `https://${shop}/admin/api/2026-01/webhooks.json`;
    const headers = {
      'X-Shopify-Access-Token': accessToken,
      'Content-Type': 'application/json'
    };

    // 1. Fetch existing webhooks to avoid duplicates
    const getResponse = await axios.get(url, { headers });
    const existingWebhooks = getResponse.data.webhooks || [];

    // 2. Check if same topic + address already exists
    const existing = existingWebhooks.find(wh => wh.topic === topic && wh.address === address);
    if (existing) {
      console.log(`[Shopify Webhook] Reuse ${topic} | ${shop}:`, existing.id);
      return existing.id;
    }

    // 3. Create if not found
    try {
      const postResponse = await axios.post(
        url,
        { webhook: { topic, address, format: 'json' } },
        { headers }
      );
      console.log(`[Shopify Webhook] Create ${topic} | ${shop}:`, postResponse.data.webhook.id);
      return postResponse.data.webhook.id;
    } catch (postError) {
      console.error(`[Shopify Webhook FAIL] topic: ${topic}, address: ${address}`);
      console.error(`Status: ${postError.response?.status}`);
      console.error(`Response: ${JSON.stringify(postError.response?.data || postError.message)}`);
      throw postError; 
    }
  } catch (error) {
    if (!error.response) {
      console.error(`[Shopify Webhook Error] ${topic} | ${shop}:`, error.message);
    }
    throw error;
  }
}

const jwt = require('jsonwebtoken');

// @route   GET /api/shopify/start
// @desc    Step 1: Start Shopify OAuth. Token is OPTIONAL (Qikink flow: install before login).
router.get('/start', async (req, res) => {
  try {
    const { shop, token, host } = req.query;
    const sanitizedShop = sanitizeShop(shop);

    if (!sanitizedShop) {
      return res.status(400).send('Invalid or missing shop parameter');
    }

    // Token is OPTIONAL — if provided, decode and set merchant_id cookie
    let merchantId = null;
    if (token) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        merchantId = decoded.id || decoded._id;
      } catch (err) {
        console.log('[Shopify START] Invalid token provided, proceeding without merchant context');
      }
    }

    const nonce = crypto.randomBytes(32).toString('hex');
    const publicBase = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
    const redirectUri = encodeURIComponent(`${publicBase}/api/shopify/callback`);

    const hostParam = host ? `&host=${encodeURIComponent(host)}` : '';
    const authorizeUrl = `https://${sanitizedShop}/admin/oauth/authorize?client_id=${process.env.SHOPIFY_API_KEY}&scope=${encodeURIComponent(process.env.SHOPIFY_SCOPES)}&redirect_uri=${redirectUri}&state=${nonce}&shop=${sanitizedShop}${hostParam}`;

    const cookieOptions = {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/',
      signed: true
    };

    // Share cookie across subdomains when callback host differs from backend (e.g. app.shelfmerch.com vs api.shelfmerch.com)
    let cookieDomain;
    if (publicBase) {
      try {
        const u = new URL(publicBase);
        const host = u.hostname;
        if (host && host !== 'localhost' && !host.endsWith('.localhost')) {
          const parts = host.split('.');
          if (parts.length >= 3) cookieDomain = '.' + parts.slice(-2).join('.');
          else if (parts.length === 2) cookieDomain = '.' + host;
        }
      } catch (e) { /* ignore */ }
    }
    if (cookieDomain) cookieOptions.domain = cookieDomain;

    // Always set state cookie
    res.cookie('shopify_state', nonce, { ...cookieOptions, maxAge: 15 * 60 * 1000 });

    // Only set merchant cookie if we have a valid token
    if (merchantId) {
      res.cookie('merchant_id', merchantId.toString(), { ...cookieOptions, maxAge: 60 * 60 * 1000 });
    }

    console.log('[Shopify OAuth] Redirecting to:', authorizeUrl, '| merchantId:', merchantId || 'none');

    res.redirect(normalizeUrl(authorizeUrl));
  } catch (error) {
    console.error('[Shopify START ERROR]', error);
    res.status(500).send('Failed to initiate Shopify connection.');
  }
});

// Helper to ensure URL is clean for res.redirect
function normalizeUrl(url) {
  return url.replace(/([^:]\/)\/+/g, "$1");
}

// @route   GET /api/shopify/callback
// @desc    Step 2: Handle Shopify OAuth callback. merchantId cookie is OPTIONAL.
router.get('/callback', async (req, res) => {
  const { shop, code, state, host } = req.query;
  const sanitizedShop = sanitizeShop(shop);

  // Read state cookie (required)
  const cookieState = req.signedCookies.shopify_state || req.cookies.shopify_state;

  // Validate state cookie (HMAC protection).
  if (!state || !cookieState || state !== cookieState) {
    console.log('[Shopify CALLBACK FAIL] state mismatch', { state, cookieState });
    return res.status(403).send('Request origin could not be verified. Please try again.');
  }

  try {
    const rawQuery = req.originalUrl.split('?')[1] || '';
    if (!verifyShopifyOAuth(req.query, process.env.SHOPIFY_API_SECRET, rawQuery)) {
      return res.status(400).send('HMAC verification failed');
    }

    const tokenResponse = await axios.post(`https://${sanitizedShop}/admin/oauth/access_token`, {
      client_id: process.env.SHOPIFY_API_KEY,
      client_secret: process.env.SHOPIFY_API_SECRET,
      code
    });

    const { access_token, scope } = tokenResponse.data;

    // --- SCOPES FIX (safe, no flow changes) ---
    // Keep callback fast: store token scope now; refresh canonical granted scopes in background.
    const grantedScopes = [];

    // UPSERT by shop ONLY (one record per shop)
    const updateData = {
      merchantId: null, // ensure not linked after install
      accessToken: access_token,
      // Prefer canonical granted scopes from Shopify, fallback to tokenResponse scope
      scope: (grantedScopes.length ? grantedScopes.join(',') : scope) || '',
      scopes: grantedScopes.length
        ? grantedScopes
        : (scope ? scope.split(',').map(s => s.trim()).filter(Boolean) : []),
      isActive: true,
      installedAt: new Date(),
      uninstalledAt: null
    };

    const store = await ShopifyStore.findOneAndUpdate(
      { shop: sanitizedShop },
      { $set: updateData },
      { upsert: true, new: true }
    );

    console.log(`[Shopify Callback] Installed shop=${sanitizedShop}`);

    // Kick off non-critical tasks (e.g. scopes refresh, webhook registration) in the background
    (async () => {
      try {
        // Refresh granted scopes from Shopify (non-critical for immediate redirect)
        try {
          const scopesResp = await axios.get(
            `https://${sanitizedShop}/admin/oauth/access_scopes.json`,
            { headers: { 'X-Shopify-Access-Token': access_token } }
          );
          const canonicalScopes = (scopesResp.data?.access_scopes || [])
            .map(s => s.handle)
            .filter(Boolean);

          if (canonicalScopes.length) {
            const storeForScopes = await ShopifyStore.findOne({ shop: sanitizedShop });
            if (storeForScopes) {
              storeForScopes.scope = canonicalScopes.join(',');
              storeForScopes.scopes = canonicalScopes;
              await storeForScopes.save();
            }
            console.log('[Shopify Callback] Granted scopes:', canonicalScopes);
          }
        } catch (e) {
          console.warn(
            '[Shopify Callback] Could not fetch access_scopes.json, falling back to token scope:',
            e.response?.data || e.message
          );
        }

        // REGISTER WEBHOOKS (Idempotent)
        const publicBase = (process.env.PUBLIC_BASE_URL || process.env.BASE_URL || '').replace(/\/$/, '');
        const webhooksToRegister = [
          { topic: 'app/uninstalled', key: 'app_uninstalled', path: '/api/shopify/webhooks/app-uninstalled' },
          { topic: 'orders/create',  key: 'orders_create',  path: '/api/shopify/webhooks/orders-create' },
          { topic: 'orders/updated', key: 'orders_updated', path: '/api/shopify/webhooks/orders-updated' },
          { topic: 'products/create', key: 'products_create', path: '/api/shopify/webhooks/products-create' },
          { topic: 'products/update', key: 'products_update', path: '/api/shopify/webhooks/products-update' },
          // GDPR compliance webhooks (log-only, no destructive actions)
          { topic: 'customers/data_request', key: 'gdpr_customers_data_request', path: '/api/shopify/gdpr/customers-data-request' },
          { topic: 'customers/redact',       key: 'gdpr_customers_redact',       path: '/api/shopify/gdpr/customers-redact' },
          { topic: 'shop/redact',            key: 'gdpr_shop_redact',            path: '/api/shopify/gdpr/shop-redact' },
        ];

        for (const wh of webhooksToRegister) {
          try {
            const webhookId = await ensureWebhook(sanitizedShop, access_token, wh.topic, `${publicBase}${wh.path}`);
            if (webhookId) {
              store.webhookIds ??= new Map();
              store.webhookIds.set(wh.key, String(webhookId));
              await store.save(); 
            }
          } catch (innerErr) {
            console.error(`[Shopify Callback] Loop error for ${wh.topic}:`, innerErr.message);
          }
        }
        
        console.log('[Shopify Callback] Webhook Registration Summary:', [...store.webhookIds.entries()]);
      } catch (whErr) {
        console.error('[Shopify Callback] Webhook process failed:', whErr.message);
      }
    })();

    res.clearCookie('shopify_state', { path: '/', signed: true });
    res.clearCookie('merchant_id', { path: '/', signed: true });

    // Redirect back to the app's embedded entry URL so `host` lands in `window.location.search`.
    const publicBase = (process.env.PUBLIC_BASE_URL || process.env.BASE_URL || '').replace(/\/$/, '');

    // Keep existing admin redirect as a fallback to avoid changing behavior when `host` is missing.
    const shopHandle = sanitizedShop.replace('.myshopify.com', '');
    const appSlug = process.env.SHOPIFY_APP_SLUG;
    const adminRedirectUrlBase = `https://admin.shopify.com/store/${shopHandle}/apps/${appSlug}`;

    if (host) {
      const frontendRedirectUrl = `${publicBase.replace(/\/$/, '')}/shopify/app?shop=${encodeURIComponent(sanitizedShop)}&host=${encodeURIComponent(host)}&embedded=1`;
      return res.redirect(frontendRedirectUrl);
    }

    return res.redirect(adminRedirectUrlBase);

  } catch (error) {
    console.error(`[Shopify Callback Error] ${sanitizedShop}:`, error.response?.data || error.message);
    res.status(500).send('Authentication failed.');
  }
});

// @route   POST /api/shopify/link-account
// @desc    Step 3: Link ShelfMerch account to the installed Shopify store
router.post(
  '/link-account',
  verifyShopifySession,
  ensureShopifyAccessToken,
  requireXShelfMerchJwt,
  async (req, res) => {
  try {
    const shop = req.body?.shop;

    if (!shop || typeof shop !== 'string' || !shop.endsWith('.myshopify.com')) {
      return res.status(400).json({
        success: false,
        message: 'Invalid shop domain. Must be a valid .myshopify.com domain.'
      });
    }

    const sanitizedShop = sanitizeShop(shop);

    if (!sanitizedShop || sanitizedShop !== req.shop) {
      return res.status(400).json({
        success: false,
        message: 'Shop must match the active Shopify admin session.',
      });
    }

    // Find installed store: must have accessToken and be active
    const store = await ShopifyStore.findOne({
      shop: sanitizedShop,
      isActive: true,
      accessToken: { $exists: true, $ne: null }
    });

    if (!store) {
      return res.status(400).json({
        success: false,
        message: 'Store not installed yet. Please install the app from Shopify first.'
      });
    }

    // Link the shop to the logged-in merchant
    store.merchantId = req.user._id;
    await store.save();

    console.log(`[Shopify Link] Linked shop ${sanitizedShop} to merchant ${req.user._id}`);
    res.json({ success: true, shop: sanitizedShop, linked: true });
  } catch (error) {
    console.error('[Shopify Link Error]', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/shopify/status
// @desc    Check install/link status for a shop (public, no auth required)
router.get('/status', async (req, res) => {
  try {
    const { shop } = req.query;
    const sanitizedShop = sanitizeShop(shop);

    if (!sanitizedShop) {
      return res.status(400).json({ success: false, message: 'Invalid or missing shop parameter' });
    }

    const store = await ShopifyStore.findOne({ shop: sanitizedShop });

    const installed = !!(store && store.isActive && store.accessToken);
    const linked = !!(installed && store.merchantId);

    // Build authUrl for OAuth start (token optional)
    const publicBase = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
    const authUrl = `${publicBase}/api/shopify/start?shop=${encodeURIComponent(sanitizedShop)}`;

    res.json({
      success: true,
      shop: sanitizedShop,
      installed,
      linked,
      authUrl: installed ? undefined : authUrl
    });
  } catch (error) {
    console.error('[Shopify Status Error]', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/shopify/stores
// @desc    List merchant's connected stores (Shopify session or ShelfMerch JWT)
router.get('/stores', shopifySessionOrJwt, requireLinkedMerchant, async (req, res) => {
  try {
    const filter = {
      merchantId: req.user._id,
      shop: { $exists: true, $ne: '' },
      accessToken: { $exists: true, $ne: null }
    };
    const stores = await ShopifyStore.find(filter)
      .select('shop isActive lastSyncAt scopes scope createdAt updatedAt')
      .sort({ createdAt: -1 });

    res.set('Cache-Control', 'no-store');
    res.json({ success: true, count: stores.length, stores, data: stores });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/shopify/orders
router.get('/orders', shopifySessionOrJwt, requireLinkedMerchant, requireStoreOwnership, async (req, res) => {
  try {
    const orders = await ShopifyOrder.find({ shop: req.query.shop }).sort({ updatedAtShopify: -1 }).limit(100);
    res.json({ success: true, count: orders.length, orders });
  } catch (error) {
    handleShopifyError(error, res);
  }
});

// @route   POST /api/shopify/sync/orders
router.post('/sync/orders', shopifySessionOrJwt, requireLinkedMerchant, requireStoreOwnership, async (req, res) => {
  try {
    const shop = req.query.shop;
    const mode = req.query.mode || 'orders';
    console.log("[SYNC ROUTE]", { shop, mode, merchantId: req.user._id });
    
    const result = await syncForShop(shop, req.user._id, mode);
    res.json({ success: true, ...result });
  } catch (error) {
    handleShopifyError(error, res);
  }
});

// @route   POST /api/shopify/stores/:shop/sync
router.post('/stores/:shop/sync', shopifySessionOrJwt, requireLinkedMerchant, requireStoreOwnership, async (req, res) => {
  try {
    const shop = req.params.shop;
    const mode = req.query.mode || 'orders';
    console.log("[SYNC ROUTE]", { shop, mode, merchantId: req.user._id });
    
    const result = await syncForShop(shop, req.user._id, mode);
    res.json({ success: true, ...result });
  } catch (error) {
    handleShopifyError(error, res);
  }
});

// Webhook handling
const handleShopifyWebhook = async (req, res) => {
  const hmacHeader = req.get('x-shopify-hmac-sha256');
  const topic = req.get('x-shopify-topic') || '';
  const shopDomain = (req.get('x-shopify-shop-domain') || '').toLowerCase();

  try {
    if (!Buffer.isBuffer(req.body)) {
      console.error('[WEBHOOK ERROR] req.body is not Buffer. Check express.raw() middleware order.');
      return res.status(500).send('Webhook misconfigured');
    }

    const rawBody = req.body.toString('utf8');

    const secret = process.env.SHOPIFY_WEBHOOK_SECRET || process.env.SHOPIFY_API_SECRET;
    if (!verifyShopifyWebhook(rawBody, hmacHeader, secret)) {
      console.error('[WEBHOOK HMAC FAIL]', { topic, shopDomain });
      return res.status(401).send('Invalid signature');
    }

    const payload = JSON.parse(rawBody);

    const store = await ShopifyStore.findOne({ shop: shopDomain, isActive: true });
    if (!store) return res.status(200).send('Store not found or inactive');

    // ✅ Only order topics save to ShopifyOrder collection
    if (topic.startsWith('orders/')) {
      const shopifyOrderId = String(payload.id);
      console.log('[WEBHOOK IN]', { topic, shop: shopDomain, orderId: shopifyOrderId });

      const createdAtShopify = payload.created_at ? new Date(payload.created_at) : null;
      const updatedAtShopify = payload.updated_at ? new Date(payload.updated_at) : null;

      try {
        await ShopifyOrder.findOneAndUpdate(
          { shop: shopDomain, shopifyOrderId },
          {
            $set: {
              shop: shopDomain,
              // Fix: persist the permanent myshopify domain on every webhook write
              // so we can reliably re-link orders to merchants later.
              myshopifyDomain: shopDomain,
              shopifyOrderId,
              topic,
              createdAtShopify,
              updatedAtShopify,
              raw: payload,
              merchantId: store.merchantId || null,
            },
          },
          { upsert: true, new: true }
        );
        console.log('[WEBHOOK SAVED]', { topic, shop: shopDomain, orderId: shopifyOrderId });
      } catch (dbErr) {
        console.error('[WEBHOOK DB ERROR]', dbErr.message);
      }
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[WEBHOOK ERROR]', err.message);
    return res.status(500).json({ ok: false });
  }
};

router.post('/webhooks/orders-create', handleShopifyWebhook);
router.post('/webhooks/orders-paid', handleShopifyWebhook);
router.post('/webhooks/orders-updated', handleShopifyWebhook);
router.post('/webhooks/products-create', handleShopifyWebhook);
router.post('/webhooks/products-update', handleShopifyWebhook);
// Shopify may deliver to path with slash (e.g. products/create)
router.post('/webhooks/products/create', handleShopifyWebhook);
router.post('/webhooks/products/update', handleShopifyWebhook);

// @route   POST /api/shopify/webhooks/app-uninstalled
// @desc    Handle app/uninstalled webhook from Shopify
const handleAppUninstalled = async (req, res) => {
  const hmacHeader = req.get('x-shopify-hmac-sha256');
  const shopDomain = (req.get('x-shopify-shop-domain') || '').toLowerCase();
  
  // RAW BODY is in req.body because of express.raw middleware in server.js
  const rawBody = req.body; 

  try {
    const secret = process.env.SHOPIFY_WEBHOOK_SECRET || process.env.SHOPIFY_API_SECRET;
    
    // Pass Buffer directly if verifyShopifyWebhook supports it, otherwise rawBody.toString('utf8')
    const verifyBody = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;

    if (!verifyShopifyWebhook(verifyBody, hmacHeader, secret)) {
      console.log('[Uninstall Webhook] HMAC verification failed for:', shopDomain);
      return res.status(401).send('Invalid signature');
    }

    const sanitizedShop = sanitizeShop(shopDomain);
    if (!sanitizedShop) {
      console.log('[Uninstall Webhook] Invalid shop domain:', shopDomain);
      return res.status(200).send('OK');
    }

    // Immediately mark the store as uninstalled and scrub sensitive linkage data
    await ShopifyStore.findOneAndUpdate(
      { shop: sanitizedShop },
      {
        $set: {
          isActive: false,
          accessToken: null,
          merchantId: null,
          scopes: [],
          scope: '',
          webhookIds: {},
          lastSyncAt: null,
          lastWebhookSyncAt: null,
          uninstalledAt: new Date()
        }
      }
    );

    // Hard-delete all shop-scoped data that may contain customer, order, or product information
    await Promise.all([
      ShopifyOrder.deleteMany({ shop: sanitizedShop }),
      Order.deleteMany({ shop: sanitizedShop }),
      ShopifyProduct.deleteMany({ shop: sanitizedShop }),
      FulfillmentOrder.deleteMany({ shop: sanitizedShop }),
      WebhookEvent.deleteMany({ shop: sanitizedShop }),
    ]);

    // After internal data is scrubbed, attempt to delete products from Shopify itself
    const productsToDelete = await ShopifyProduct.find({ shop: sanitizedShop });

    const deleteShopifyProducts = async (products) => {
      for (let product of products) {
        try {
          await shopify.product.delete(product.shopifyProductId);
          console.log(`Product deleted from Shopify: ${product.shopifyProductId}`);
        } catch (err) {
          console.error(`Failed to delete product ${product.shopifyProductId}:`, err);
        }
      }
    };

    if (productsToDelete.length > 0) {
      if (!process.env.SHOPIFY_API_KEY || !process.env.SHOPIFY_API_SECRET) {
        console.warn('[Uninstall Webhook] Missing SHOPIFY_API_KEY or SHOPIFY_API_SECRET, cannot delete products from Shopify', {
          shop: sanitizedShop,
          productCount: productsToDelete.length,
        });
      } else {
        const shopify = new Shopify({
          shopName: sanitizedShop,
          apiKey: process.env.SHOPIFY_API_KEY,
          password: process.env.SHOPIFY_API_SECRET,
        });

        await deleteShopifyProducts(productsToDelete);
      }
    }

    console.log('[Shopify Webhook] topic: app/uninstalled, shop:', shopDomain, 'UNINSTALL PROCESSED WITH DATA DELETION', {
      shop: sanitizedShop,
    });

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[Uninstall Webhook Error]', err);
    // Shopify expects 200 to acknowledge receipt even if processing fails internally, 
    // but a 5xx will trigger retries. Requirement says "Return 200 always".
    return res.status(200).json({ ok: false, error: err.message });
  }
};

router.post('/webhooks/app-uninstalled', handleAppUninstalled);

module.exports = router;
