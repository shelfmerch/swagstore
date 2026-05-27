const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const sanitizeShop = require('../utils/sanitizeShop');

const log = (...args) => console.log('[ShopifySession]', new Date().toISOString(), ...args);

const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedJwks = null;
let cachedAt = 0;

const getBearerToken = (req) => {
  const v = (req.get('authorization') || '').trim();
  const m = /^Bearer\s+(\S+)$/i.exec(v);
  return m ? m[1] : null;
};

const decodeJwtHeader = (token) => {
  const [header] = token.split('.');
  if (!header) return null;
  try {
    return JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
};

const fetchJwks = async () => {
  const jwksUrl = process.env.SHOPIFY_JWKS_URL;
  if (!jwksUrl) return null;
  const now = Date.now();
  if (cachedJwks && now - cachedAt < JWKS_CACHE_TTL_MS) return cachedJwks;

  const response = await fetch(jwksUrl, { method: 'GET' });
  if (!response.ok) throw new Error(`Failed to fetch Shopify JWKS (${response.status})`);
  const jwks = await response.json();
  cachedJwks = jwks;
  cachedAt = now;
  return jwks;
};

const verifyWithJwks = async (token) => {
  const jwks = await fetchJwks();
  if (!jwks || !Array.isArray(jwks.keys) || jwks.keys.length === 0) return null;

  const header = decodeJwtHeader(token);
  if (!header?.kid) return null;

  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  return jwt.verify(token, publicKey, {
    algorithms: ['RS256'],
    audience: process.env.SHOPIFY_API_KEY,
  });
};

const verifyWithAppSecret = (token) =>
  jwt.verify(token, process.env.SHOPIFY_API_SECRET, {
    algorithms: ['HS256'],
    audience: process.env.SHOPIFY_API_KEY,
    clockTolerance: 10,
  });

/** Shopify session JWT `dest` is typically https://{shop}.myshopify.com/admin */
const shopFromDest = (dest) => {
  if (!dest || typeof dest !== 'string') return null;
  try {
    const u = new URL(dest);
    return sanitizeShop(u.hostname);
  } catch {
    return null;
  }
};

/**
 * Verify Bearer token as Shopify session JWT; set req.shopifySession, req.shop, req.shopifySessionToken.
 */
const verifyShopifySession = async (req, res, next) => {
  const token = getBearerToken(req);
  if (!token) {
    log('REJECT: missing or malformed Authorization: Bearer <token>');
    return res.status(401).json({ success: false, message: 'Missing Shopify session token' });
  }

  const authHeader = req.get('authorization');
  const shelfMerchHeader = req.get('x-shelfmerch-authorization');
  log('verifyShopifySession start', {
    method: req.method,
    path: req.path,
    originalUrl: req.originalUrl?.split('?')[0],
    hasAuthorization: !!authHeader,
    authorizationPrefix: authHeader ? `${authHeader.slice(0, 20)}…` : null,
    hasXShelfMerchAuthorization: !!shelfMerchHeader,
    xShelfMerchPrefix: shelfMerchHeader ? `${shelfMerchHeader.slice(0, 30)}…` : null,
    hasSHOPIFY_API_KEY: !!process.env.SHOPIFY_API_KEY,
    hasSHOPIFY_API_SECRET: !!process.env.SHOPIFY_API_SECRET,
    hasSHOPIFY_JWKS_URL: !!process.env.SHOPIFY_JWKS_URL,
  });

  const headerDecoded = decodeJwtHeader(token);
  log('JWT header (alg/kid)', headerDecoded);

  const unverifiedPayload = jwt.decode(token, { complete: false });
  if (unverifiedPayload && typeof unverifiedPayload === 'object') {
    const nowSec = Math.floor(Date.now() / 1000);
    const exp = unverifiedPayload.exp;
    log('JWT payload (unverified, for debug)', {
      sub: unverifiedPayload.sub,
      aud: unverifiedPayload.aud,
      iss: unverifiedPayload.iss,
      dest: unverifiedPayload.dest,
      exp,
      iat: unverifiedPayload.iat,
      nbf: unverifiedPayload.nbf,
      secondsToExpiry: typeof exp === 'number' ? exp - nowSec : null,
    });
  } else {
    log('JWT decode (unverified) returned non-object or null');
  }

  try {
    let payload = null;
    let hs256Error = null;

    try {
      payload = verifyWithAppSecret(token);
      log('HS256 verifyWithAppSecret: OK');
    } catch (secretErr) {
      hs256Error = secretErr;
      log('HS256 verifyWithAppSecret: FAILED', {
        name: secretErr.name,
        message: secretErr.message,
      });
      try {
        payload = await verifyWithJwks(token);
        if (payload) log('RS256 verifyWithJwks: OK');
        else log('RS256 verifyWithJwks: returned null (check SHOPIFY_JWKS_URL, kid, or RS256 path)');
      } catch (jwksErr) {
        log('RS256 verifyWithJwks: FAILED', {
          name: jwksErr.name,
          message: jwksErr.message,
        });
        console.warn('[Shopify Session] Verification failed:', secretErr.message, jwksErr.message);
      }
    }

    if (!payload) {
      log('REJECT: payload null after HS256 and JWKS', {
        lastHs256Error: hs256Error ? `${hs256Error.name}: ${hs256Error.message}` : null,
      });
      return res.status(401).json({ success: false, message: 'Invalid Shopify session token' });
    }

    const expectedAud = process.env.SHOPIFY_API_KEY;
    if (String(payload.aud) !== String(expectedAud)) {
      log('REJECT: audience mismatch', {
        tokenAud: payload.aud,
        envSHOPIFY_API_KEY: expectedAud,
      });
      return res.status(401).json({ success: false, message: 'Invalid Shopify session token audience' });
    }
    log('audience check: OK');

    const shop = shopFromDest(payload.dest);
    if (!shop) {
      log('REJECT: shopFromDest(payload.dest) null', { dest: payload.dest });
      return res.status(401).json({ success: false, message: 'Invalid session token: missing shop (dest)' });
    }
    log('shop resolved', { shop, dest: payload.dest });

    req.shopifySession = payload;
    req.shop = shop;
    req.shopifySessionToken = token;
    log('verifyShopifySession SUCCESS → next()');
    return next();
  } catch (error) {
    log('REJECT: unexpected catch', { name: error.name, message: error.message });
    return res.status(401).json({ success: false, message: 'Invalid Shopify session token' });
  }
};

module.exports = { verifyShopifySession, getBearerToken, shopFromDest };
