const axios = require('axios');

const exchangeSessionTokenForOnlineAccessToken = async ({ shop, sessionToken }) => {
  if (!shop || !sessionToken) {
    throw new Error('shop and sessionToken are required for Shopify token exchange');
  }

  try {
    const response = await axios.post(`https://${shop}/admin/oauth/access_token`, {
      client_id: process.env.SHOPIFY_API_KEY,
      client_secret: process.env.SHOPIFY_API_SECRET,
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: sessionToken,
      subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
      requested_token_type: 'urn:shopify:params:oauth:token-type:online-access-token',
    });

    if (!response.data?.access_token) {
      throw new Error('Shopify token exchange did not return access_token');
    }

    return response.data.access_token;
  } catch (error) {
    const details = error.response?.data || error.message;
    throw new Error(`Shopify token exchange failed: ${JSON.stringify(details)}`);
  }
};

/**
 * Offline access token (long-lived) via session token exchange.
 * @see https://shopify.dev/docs/apps/auth/oauth/session-tokens#token-exchange
 */
const exchangeSessionTokenForOfflineAccessToken = async ({ shop, sessionToken }) => {
  if (!shop || !sessionToken) {
    throw new Error('shop and sessionToken are required for Shopify offline token exchange');
  }

  try {
    const response = await axios.post(`https://${shop}/admin/oauth/access_token`, {
      client_id: process.env.SHOPIFY_API_KEY,
      client_secret: process.env.SHOPIFY_API_SECRET,
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: sessionToken,
      subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
      requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
    });

    if (!response.data?.access_token) {
      throw new Error('Shopify offline token exchange did not return access_token');
    }

    return response.data.access_token;
  } catch (error) {
    const details = error.response?.data || error.message;
    throw new Error(`Shopify offline token exchange failed: ${JSON.stringify(details)}`);
  }
};

module.exports = {
  exchangeSessionTokenForOnlineAccessToken,
  exchangeSessionTokenForOfflineAccessToken,
};
