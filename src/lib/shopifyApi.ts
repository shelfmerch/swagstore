import { SHOPIFY_API_BASE_URL } from '@/config';
import { ApiError, api } from '@/lib/api';
import { authenticatedApiFetch, isEmbeddedShopifyApp } from '@/lib/shopifyFetch';

const getToken = (): string | null =>
  typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null;

const withShelfMerchHeader = (init: RequestInit = {}): RequestInit => {
  const headers = new Headers(init.headers as HeadersInit);
  if (isEmbeddedShopifyApp()) {
    const t = getToken();
    if (t) headers.set('X-ShelfMerch-Authorization', `Bearer ${t}`);
  }
  return { ...init, headers };
};

/**
 * Get the legacy Shopify Auth URL (direct browser navigation).
 * Optional `token` query bridges ShelfMerch merchant context during OAuth start (not a Bearer API call).
 */
export const getShopifyAuthUrl = (shop: string): string => {
  const token = getToken();
  const baseUrl = SHOPIFY_API_BASE_URL.endsWith('/')
    ? SHOPIFY_API_BASE_URL.slice(0, -1)
    : SHOPIFY_API_BASE_URL;

  return `${baseUrl}/shopify/start?shop=${encodeURIComponent(shop)}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
};

/** Authenticated Shopify backend calls (session token via App Bridge when embedded). */
const shopifyApiFetch = async <T = unknown>(endpoint: string, options: RequestInit = {}): Promise<T> => {
  const baseUrl = SHOPIFY_API_BASE_URL.endsWith('/') ? SHOPIFY_API_BASE_URL.slice(0, -1) : SHOPIFY_API_BASE_URL;
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${baseUrl}${path}`;

  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(withShelfMerchHeader(options).headers as HeadersInit);
  if (method !== 'GET' && method !== 'HEAD' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('ngrok-skip-browser-warning')) {
    headers.set('ngrok-skip-browser-warning', 'true');
  }

  const response = await authenticatedApiFetch(url, { ...options, headers });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new ApiError(
      (data as { message?: string }).message || `Shopify API request failed with status ${response.status}`,
      response.status,
      (data as { errors?: Array<{ msg: string; param: string }> }).errors,
      data
    );
  }

  return data as T;
};

export const shopifyApi = {
  getStores: () => shopifyApiFetch('/shopify/stores'),

  getAuthStartUrl: (shop: string): string => {
    const token = getToken();
    const baseUrl = SHOPIFY_API_BASE_URL.endsWith('/')
      ? SHOPIFY_API_BASE_URL.slice(0, -1)
      : SHOPIFY_API_BASE_URL;
    return `${baseUrl}/shopify/start?shop=${encodeURIComponent(shop)}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
  },

  getAuthUrl: async (shop: string): Promise<string> => {
    const data = await shopifyApiFetch<{ success: boolean; url: string }>(
      `/shopify/auth-url?shop=${encodeURIComponent(shop)}`
    );
    return data.url;
  },

  getProducts: (shop: string) => shopifyApiFetch(`/shopify/products?shop=${encodeURIComponent(shop)}`),

  syncOrders: (shop: string, mode: 'products' | 'orders' = 'orders') =>
    shopifyApiFetch(`/shopify/sync/orders?shop=${encodeURIComponent(shop)}&mode=${mode}`, {
      method: 'POST',
    }),

  syncProducts: (shop: string) => shopifyApi.syncOrders(shop, 'products'),

  getStatus: (shop: string) =>
    (async () => {
      const baseUrl = SHOPIFY_API_BASE_URL.endsWith('/')
        ? SHOPIFY_API_BASE_URL.slice(0, -1)
        : SHOPIFY_API_BASE_URL;
      const url = `${baseUrl}/shopify/status?shop=${encodeURIComponent(shop)}`;
      const res = await fetch(url, {
        method: 'GET',
        headers: { 'ngrok-skip-browser-warning': 'true' },
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new ApiError(
          (data as { message?: string })?.message || `Shopify status request failed with status ${res.status}`,
          res.status,
          (data as { errors?: Array<{ msg: string; param: string }> })?.errors,
          data
        );
      }
      return data as { success: boolean; shop: string; installed: boolean; linked: boolean; authUrl?: string };
    })(),

  linkAccount: (shop: string) => api.post('/shopify/link-account', { shop }),
};
