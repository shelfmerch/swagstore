import { API_BASE_URL, RAW_API_URL } from '@/config';
import { authenticatedApiFetch, isEmbeddedShopifyApp } from '@/lib/shopifyFetch';

interface ApiResponse<T = any> {
  success: boolean;
  message?: string;
  data?: T;
  user?: T;
  token?: string;
  refreshToken?: string;
  count?: number;
  errors?: Array<{ msg: string; param: string }>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public errors?: Array<{ msg: string; param: string }>,
    public data?: any
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// Get token from localStorage
const getToken = (): string | null => {
  return localStorage.getItem('token');
};

const normalizeApiPath = (endpoint: string): string => {
  const q = endpoint.indexOf('?');
  return (q >= 0 ? endpoint.slice(0, q) : endpoint) || '/';
};

/** Login / register / OTP bootstrap — plain fetch, no App Bridge session. */
const usesPlainFetchForAuth = (endpoint: string): boolean => {
  const p = normalizeApiPath(endpoint);
  if (p === '/auth/refresh') return true;
  const exactOrChild = (base: string) => p === base || p.startsWith(`${base}/`);
  if (['/auth/login', '/auth/register', '/auth/google', '/auth/callback'].some(exactOrChild)) return true;
  if (p.startsWith('/auth/otp/')) return true;
  if (p.startsWith('/auth/login/otp/')) return true;
  if (p.startsWith('/auth/signup/otp/')) return true;
  return false;
};

const appendShelfMerchIfEmbedded = (headers: Headers): void => {
  if (!isEmbeddedShopifyApp()) return;
  const t = getToken();
  if (t) headers.set('X-ShelfMerch-Authorization', `Bearer ${t}`);
};

/**
 * All /api calls: App Bridge authenticatedFetch when embedded (session token), else Bearer JWT.
 * Auth bootstrap routes use normal fetch + JWT only.
 */
export async function apiFetch(endpoint: string, init: RequestInit = {}): Promise<Response> {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${API_BASE_URL}${path}`;
  const headers = new Headers(init.headers as HeadersInit);
  if (!headers.has('ngrok-skip-browser-warning')) {
    headers.set('ngrok-skip-browser-warning', 'true');
  }

  if (usesPlainFetchForAuth(path)) {
    if (normalizeApiPath(path) !== '/auth/refresh') {
      const t = getToken();
      if (t && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${t}`);
    }
    return fetch(url, { ...init, headers, credentials: init.credentials ?? 'include' });
  }

  appendShelfMerchIfEmbedded(headers);

  if (
    !(init.body instanceof FormData) &&
    init.body != null &&
    typeof init.body === 'string' &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  if (isEmbeddedShopifyApp()) {
    return authenticatedApiFetch(url, { ...init, headers, credentials: 'include' });
  }

  const t = getToken();
  if (t) headers.set('Authorization', `Bearer ${t}`);
  return fetch(url, { ...init, headers, credentials: 'include' });
}

const redirectToShopifyOAuth = (): void => {
  if (typeof window === 'undefined') return;
  const shop =
    new URLSearchParams(window.location.search).get('shop') ||
    sessionStorage.getItem('shopify_embedded_shop');
  if (!shop) return;
  const base = (RAW_API_URL || '').replace(/\/$/, '');
  const start = `${base}/api/shopify/start?shop=${encodeURIComponent(shop)}`;
  if (window.top && window.top !== window.self) window.top.location.href = start;
  else window.location.href = start;
};

// Store Products API
export const storeProductsApi = {
  // Create or update a store product with design data and optional variants
  create: async (payload: {
    storeId?: string;
    storeSlug?: string;
    catalogProductId: string;
    sellingPrice: number;
    compareAtPrice?: number;
    title?: string;
    description?: string;
    tags?: string[];
    status?: 'draft' | 'published';
    galleryImages?: Array<{ id: string; url: string; position: number; isPrimary?: boolean; imageType?: string; altText?: string }>;
    designData?: any;
    variants?: Array<{ catalogProductVariantId: string; sku: string; sellingPrice?: number; isActive?: boolean }>;
  }) => {
    const response = await fetchWithApiAuth(`/store-products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to save store product',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; message: string; data: any };
  },

  // Get a specific store product by ID
  getById: async (id: string) => {
    const response = await fetchWithApiAuth(`/store-products/${id}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to fetch store product', response.status, errorData.errors);
    }

    const json = await response.json();
    return json as { success: boolean; data: any };
  },

  // List store products for current merchant (optionally filter)
  list: async (params?: { storeId?: string; status?: 'draft' | 'published'; isActive?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.storeId) qs.set('storeId', params.storeId);
    if (params?.status) qs.set('status', params.status);
    if (params?.isActive !== undefined) qs.set('isActive', String(params.isActive));

    const response = await fetchWithApiAuth(`/store-products${qs.toString() ? `?${qs.toString()}` : ''}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to fetch store products', response.status, errorData.errors);
    }

    const json = await response.json();
    return json as { success: boolean; data: any[] };
  },

  // Update a store product
  update: async (id: string, updates: Partial<{ status: 'draft' | 'published'; isActive: boolean; title: string; description: string; sellingPrice: number; compareAtPrice: number; tags: string[]; designData: any }>) => {
    const response = await fetchWithApiAuth(`/store-products/${id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(updates),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to update store product', response.status, errorData.errors);
    }

    const json = await response.json();
    return json as { success: boolean; data: any };
  },

  // Update design preview image for a specific view
  updateDesignPreview: async (id: string, payload: {
    viewKey: string;
    previewUrl: string;
    elements?: any[];
    designUrlsByPlaceholder?: Record<string, string>;
  }) => {
    const response = await fetchWithApiAuth(`/store-products/${id}/design-preview`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to update design preview', response.status, errorData.errors);
    }

    const json = await response.json();
    return json as { success: boolean; message: string; data: any };
  },

  // Save mockup preview with type separation (flat vs model)
  saveMockup: async (id: string, payload: {
    mockupType: 'flat' | 'model';
    viewKey: string;
    colorKey?: string;  // Required for model mockups
    imageUrl: string;
  }) => {
    const response = await fetchWithApiAuth(`/store-products/${id}/mockup`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to save mockup', response.status, errorData.errors);
    }

    const json = await response.json();
    return json as { success: boolean; message: string; data: any };
  },

  // Delete a store product
  delete: async (id: string) => {
    const response = await fetchWithApiAuth(`/store-products/${id}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to delete store product', response.status, errorData.errors);
    }

    const json = await response.json();
    return json as { success: boolean; message: string };
  },

  // Get a specific store product for public storefront viewing (with variants)
  getPublic: async (storeId: string | undefined, productId: string) => {
    // Build URL - if storeId provided, use it; otherwise backend will use Host header (subdomain)
    // Note: storeId can be undefined when using subdomain-based resolution
    const path = storeId
      ? `/store-products/public/${storeId}/${productId}`
      : `/store-products/public/${productId}`;

    const response = await apiFetch(path, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to fetch store product', response.status, errorData.errors);
    }

    const json = await response.json();
    return json as { success: boolean; data: any };
  },

  // List public products for a store
  listPublic: async (storeId?: string) => {
    // Build URL - if storeId provided, use it; otherwise backend will use Host header (subdomain)
    const path = storeId
      ? `/store-products/public/${storeId}`
      : `/store-products/public`;

    const response = await apiFetch(path, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to fetch store products', response.status, errorData.errors);
    }

    const json = await response.json();
    return json as { success: boolean; data: any[] };
  },
};

// Catalog Products API (for internal catalog, not store-specific listings)
export const catalogProductsApi = {
  // List catalog products with optional filters/search
  list: async (params?: { page?: number; limit?: number; search?: string; isActive?: boolean; hasActiveVariantsOnly?: boolean }) => {
    const queryParams = new URLSearchParams();
    if (params?.page) queryParams.append('page', params.page.toString());
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.search) queryParams.append('search', params.search);
    if (params?.isActive !== undefined) queryParams.append('isActive', String(params.isActive));
    if (params?.hasActiveVariantsOnly !== undefined) queryParams.append('hasActiveVariantsOnly', String(params.hasActiveVariantsOnly));

    const query = queryParams.toString();

    return apiRequest<{
      success: boolean;
      data: any[];
      count?: number;
    }>(`/products${query ? `?${query}` : ''}`);
  },
};

// Catalog Product Variants API
export const catalogVariantsApi = {
  // Get all catalog variants for a specific catalog product
  listByProduct: async (productId: string) => {
    return apiRequest<{
      success: boolean;
      data: any[];
      count?: number;
    }>(`/variants/product/${encodeURIComponent(productId)}`, {
      method: 'GET',
    });
  },
};

// Store orders API (merchant dashboard)
export const storeOrdersApi = {
  // List store orders for the current user:
  // - merchant: orders for their stores
  // - superadmin: orders for all active stores
  listForMerchant: async () => {
    return apiRequest<any[]>('/store-orders');
  },
  // Get single order by id
  getById: async (id: string) => {
    return apiRequest<any>(`/store-orders/${encodeURIComponent(id)}`);
  },
  // Update order status (superadmin only)
  updateStatus: async (
    id: string,
    status: 'on-hold' | 'in-production' | 'shipped' | 'delivered' | 'refunded' | 'cancelled'
  ) => {
    return apiRequest<any>(`/store-orders/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },
};

// Store customers API (merchant dashboard)
export const storeCustomersApi = {
  // List customers for a specific store
  listByStore: async (storeId: string) => {
    return apiRequest<any>(`/store-customers/store/${encodeURIComponent(storeId)}`);
  },
  // Get single customer by id
  getById: async (id: string) => {
    return apiRequest<any>(`/store-customers/${encodeURIComponent(id)}`);
  },
};

// Storefront Checkout API (uses store-customer token, not merchant token)
export const checkoutApi = {
  // Place an order for a public store by subdomain
  placeOrder: async (
    subdomain: string,
    payload: { cart: any[]; shippingInfo: any }
  ) => {
    const storeTokenKey = `store_token_${subdomain}`;
    const storeToken = localStorage.getItem(storeTokenKey);

    const response = await fetch(
      `${API_BASE_URL}/store-checkout/${encodeURIComponent(subdomain)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(storeToken ? { Authorization: `Bearer ${storeToken}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify(payload),
      }
    );

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      return (data || {
        success: false,
        message: 'Failed to place order',
      }) as { success: boolean; data: any; message?: string };
    }

    return data as { success: boolean; data: any; message?: string };
  },

  // Create Razorpay order
  createRazorpayOrder: async (
    subdomain: string,
    payload: { cart: any[]; shippingInfo: any; shipping?: number; tax?: number }
  ) => {
    const storeTokenKey = `store_token_${subdomain}`;
    const storeToken = localStorage.getItem(storeTokenKey);

    const response = await fetch(
      `${API_BASE_URL}/store-checkout/${encodeURIComponent(subdomain)}/razorpay/create-order`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(storeToken ? { Authorization: `Bearer ${storeToken}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify(payload),
      }
    );

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      return (data || {
        success: false,
        message: 'Failed to create Razorpay order',
      }) as { success: boolean; data?: { razorpayOrder?: any }; message?: string };
    }

    return data as { success: boolean; data?: { razorpayOrder?: any; razorpayKeyId?: string }; message?: string };
  },

  // Verify Razorpay payment and create order
  verifyRazorpayPayment: async (
    subdomain: string,
    payload: {
      cart: any[];
      shippingInfo: any;
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
      shipping?: number;
      tax?: number;
    }
  ) => {
    const storeTokenKey = `store_token_${subdomain}`;
    const storeToken = localStorage.getItem(storeTokenKey);

    const response = await fetch(
      `${API_BASE_URL}/store-checkout/${encodeURIComponent(subdomain)}/razorpay/verify-payment`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(storeToken ? { Authorization: `Bearer ${storeToken}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify(payload),
      }
    );

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      return (data || {
        success: false,
        message: 'Failed to verify payment',
      }) as { success: boolean; data?: any; message?: string };
    }

    return data as { success: boolean; data?: any; message?: string };
  },
};

// Store Customer Orders API (for storefront)
export const storeCustomerOrdersApi = {
  // List orders for the authenticated customer
  list: async (subdomain: string) => {
    const storeTokenKey = `store_token_${subdomain}`;
    const token = localStorage.getItem(storeTokenKey);

    const response = await fetch(`${API_BASE_URL}/store-customer/orders`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to fetch orders', response.status);
    }

    return await response.json();
  },

  // Get a single order by ID
  getById: async (subdomain: string, orderId: string) => {
    const storeTokenKey = `store_token_${subdomain}`;
    const token = localStorage.getItem(storeTokenKey);

    const response = await fetch(`${API_BASE_URL}/store-customer/orders/${orderId}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to fetch order details', response.status);
    }

    return await response.json();
  },
};

// Shipping API
export const shippingApi = {
  getQuote: async (destPincode: string, weightGrams: number) => {
    return apiRequest<any>('/shipping-quote', {
      method: 'POST',
      body: JSON.stringify({ destPincode, weightGrams }),
    });
  },
};

// Fulfillment Invoices API
export const invoiceApi = {
  // Get all invoices for logged in merchant
  listForMerchant: async () => {
    return apiRequest<any[]>('/invoices');
  },
  // Get all invoices for super admin
  listAll: async () => {
    return apiRequest<any[]>('/invoices/all');
  },
  // Get single invoice by ID
  getById: async (id: string) => {
    return apiRequest<any>(`/invoices/${encodeURIComponent(id)}`);
  },
  // Pay invoice (legacy)
  pay: async (id: string, paymentDetails: { transactionId?: string; method?: string }) => {
    return apiRequest<any>(`/invoices/${encodeURIComponent(id)}/pay`, {
      method: 'POST',
      body: JSON.stringify(paymentDetails),
    });
  },
  // Pay invoice with wallet (full or partial + Razorpay)
  payWithWallet: async (id: string, useWallet: boolean = true) => {
    return apiRequest<{
      invoiceId: string;
      status: string;
      walletDebitedPaise: number;
      walletDebitedRupees: string;
      remainingPaise: number;
      remainingRupees?: string;
      razorpayOrderId?: string;
      razorpayKeyId?: string;
      razorpayAmount?: number;
      razorpayCurrency?: string;
    }>(`/invoices/${encodeURIComponent(id)}/pay-with-wallet`, {
      method: 'POST',
      body: JSON.stringify({ useWallet }),
    });
  },
};

// Wallet API
export const walletApi = {
  // Get current user's wallet balance
  getBalance: async () => {
    return apiRequest<{
      balancePaise: number;
      balanceRupees: string;
      currency: string;
      status: string;
    }>('/wallet');
  },

  // Get paginated transaction history
  getTransactions: async (params?: { limit?: number; cursor?: string; status?: string }) => {
    const queryParams = new URLSearchParams();
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.cursor) queryParams.append('cursor', params.cursor);
    if (params?.status) queryParams.append('status', params.status);
    const query = queryParams.toString();

    return apiRequest<{
      data: Array<{
        id: string;
        type: string;
        direction: string;
        amountPaise: number;
        amountRupees: string;
        status: string;
        source: string;
        referenceType: string;
        referenceId: string;
        description: string;
        balanceBeforePaise: number;
        balanceAfterPaise: number;
        createdAt: string;
        completedAt: string;
      }>;
      pagination: {
        total: number;
        hasMore: boolean;
        nextCursor: string | null;
      };
    }>(`/wallet/transactions${query ? `?${query}` : ''}`);
  },

  // Create Razorpay order for wallet top-up
  createTopupOrder: async (amountPaise: number) => {
    return apiRequest<{
      razorpayOrderId: string;
      amountPaise: number;
      currency: string;
      razorpayKeyId: string;
      receipt: string;
    }>('/wallet/topup/create-order', {
      method: 'POST',
      body: JSON.stringify({ amountPaise }),
    });
  },

  // Verify payment and credit wallet (call after Razorpay success)
  verifyTopup: async (
    razorpayOrderId: string,
    razorpayPaymentId: string,
    razorpaySignature: string
  ) => {
    return apiRequest<{
      credited: boolean;
      amountPaise: number;
      balancePaise: number;
      balanceRupees: string;
    }>('/wallet/topup/verify', {
      method: 'POST',
      body: JSON.stringify({
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
      }),
    });
  },
};

// Admin Wallet API
export const adminWalletApi = {
  // List all wallets
  listWallets: async (params?: { search?: string; limit?: number; skip?: number }) => {
    const queryParams = new URLSearchParams();
    if (params?.search) queryParams.append('search', params.search);
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.skip) queryParams.append('skip', params.skip.toString());
    const query = queryParams.toString();

    return apiRequest<{
      data: Array<{
        id: string;
        userId: string;
        userEmail: string;
        userName: string;
        balancePaise: number;
        balanceRupees: string;
        currency: string;
        status: string;
        createdAt: string;
        updatedAt: string;
      }>;
      pagination: {
        total: number;
        limit: number;
        skip: number;
      };
    }>(`/admin/wallet/wallets${query ? `?${query}` : ''}`);
  },

  // Get specific user's wallet
  getWallet: async (userId: string) => {
    return apiRequest<{
      userId: string;
      balancePaise: number;
      balanceRupees: string;
      currency: string;
      status: string;
    }>(`/admin/wallet/wallets/${encodeURIComponent(userId)}`);
  },

  // Get user's transaction history
  getTransactions: async (userId: string, params?: { limit?: number; cursor?: string }) => {
    const queryParams = new URLSearchParams();
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.cursor) queryParams.append('cursor', params.cursor);
    const query = queryParams.toString();

    return apiRequest<{
      data: Array<{
        id: string;
        type: string;
        direction: string;
        amountPaise: number;
        amountRupees: string;
        status: string;
        source: string;
        description: string;
        adminId?: string;
        meta?: any;
        createdAt: string;
        completedAt: string;
      }>;
      pagination: {
        total: number;
        hasMore: boolean;
        nextCursor: string | null;
      };
    }>(`/admin/wallet/wallets/${encodeURIComponent(userId)}/transactions${query ? `?${query}` : ''}`);
  },

  // Adjust wallet balance (credit or debit)
  adjustBalance: async (data: {
    userId: string;
    direction: 'CREDIT' | 'DEBIT';
    amountPaise: number;
    reason: string;
  }) => {
    return apiRequest<{
      newBalancePaise: number;
      newBalanceRupees: string;
      transactionId: string;
    }>('/admin/wallet/wallets/adjust', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  // Get wallet statistics
  getStats: async () => {
    return apiRequest<{
      totalWallets: number;
      activeWallets: number;
      lockedWallets: number;
      totalBalancePaise: number;
      totalBalanceRupees: string;
      transactionsByType: Record<string, {
        count: number;
        totalPaise: number;
        totalRupees: string;
      }>;
    }>('/admin/wallet/stats');
  },
};

// Admin Shopify Orders API
export const adminShopifyOrdersApi = {
  list: async (params?: {
    page?: number;
    limit?: number;
    shop?: string;
    financialStatus?: string;
    fulfillmentStatus?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
  }) => {
    const queryParams = new URLSearchParams();
    if (params?.page) queryParams.append('page', params.page.toString());
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.shop) queryParams.append('shop', params.shop);
    if (params?.financialStatus) queryParams.append('financialStatus', params.financialStatus);
    if (params?.fulfillmentStatus) queryParams.append('fulfillmentStatus', params.fulfillmentStatus);
    if (params?.dateFrom) queryParams.append('dateFrom', params.dateFrom);
    if (params?.dateTo) queryParams.append('dateTo', params.dateTo);
    if (params?.search) queryParams.append('search', params.search);

    const query = queryParams.toString();

    return apiRequest<{
      success: boolean;
      page: number;
      limit: number;
      total: number;
      pages: number;
      orders: any[];
    }>(`/admin/shopify-orders${query ? `?${query}` : ''}`);
  },
};

// Admin Fulfillment Orders API
export const adminFulfillmentOrdersApi = {
  create: async (payload: { shop: string; shopifyOrderId: string }) => {
    return apiRequest<{ success: boolean; fulfillmentOrder: any }>('/admin/fulfillment-orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};

// POD Fulfillment Pipeline APIs (Super Admin)
export const adminImportOrdersApi = {
  import: async (payload: { shop: string; shopifyOrderId?: string; shopifyOrderIds?: string[] }) => {
    return apiRequest<{ success: boolean; importedOrders: any[] }>('/admin/import-orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  list: async (params?: { page?: number; limit?: number; shop?: string; status?: string; search?: string; dateFrom?: string; dateTo?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.shop) qs.set('shop', params.shop);
    if (params?.status) qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.set('dateTo', params.dateTo);
    return apiRequest<{ success: boolean; data: any[]; pagination: any }>(`/admin/import-orders?${qs.toString()}`);
  },
  getById: async (id: string) => {
    return apiRequest<{ success: boolean; data: any }>(`/admin/import-orders/${id}`);
  },
  getUnmappedItems: async () => {
    return apiRequest<{ success: boolean; data: any[] }>('/admin/import-orders/unmapped-items');
  }
};

export const adminProductMappingApi = {
  upsert: async (payload: {
    shop: string;
    shopifyProductId: string;
    shopifyVariantId: string;
    merchantId?: string;
    internalProductId?: string;
    internalVariantId?: string;
    printAssets: { frontUrl?: string; backUrl?: string; labelUrl?: string };
    mockupUrls?: string[];
    printMeta?: any;
  }) => {
    return apiRequest<{ success: boolean; data: any; appliedTo: number }>('/admin/product-mappings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  list: async (params?: { page?: number; limit?: number; shop?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.shop) qs.set('shop', params.shop);
    if (params?.search) qs.set('search', params.search);
    return apiRequest<{ success: boolean; data: any[]; pagination: any }>(`/admin/product-mappings?${qs.toString()}`);
  },
  delete: async (id: string) => {
    return apiRequest<{ success: boolean; message: string }>(`/admin/product-mappings/${id}`, {
      method: 'DELETE',
    });
  },
};

export const adminProductionJobApi = {
  create: async (importedOrderId: string) => {
    return apiRequest<{ success: boolean; data: any }>('/admin/production-jobs', {
      method: 'POST',
      body: JSON.stringify({ importedOrderId }),
    });
  },
  list: async (params?: { page?: number; limit?: number; shop?: string; status?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.shop) qs.set('shop', params.shop);
    if (params?.status) qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    return apiRequest<{ success: boolean; data: any[]; pagination: any }>(`/admin/production-jobs?${qs.toString()}`);
  },
  updateStatus: async (id: string, status: string) => {
    return apiRequest<{ success: boolean; data: any }>(`/admin/production-jobs/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },
  updateShipping: async (id: string, shipping: { carrier: string; trackingNumber: string; trackingUrl?: string; shippedAt?: Date }) => {
    return apiRequest<{ success: boolean; data: any }>(`/admin/production-jobs/${id}/shipping`, {
      method: 'PATCH',
      body: JSON.stringify(shipping),
    });
  },
};

// ============================================
// Merchant Withdrawals API
// ============================================
export const withdrawalApi = {
  // Get wallet summary with pending withdrawals
  getWalletSummary: async () => {
    return apiRequest<{
      balancePaise: number;
      balanceRupees: string;
      currency: string;
      status: string;
      pendingWithdrawalsPaise: number;
      pendingWithdrawalsRupees: string;
      availableForWithdrawalPaise: number;
      availableForWithdrawalRupees: string;
    }>('/merchant/wallet/summary');
  },

  // List merchant's withdrawal requests
  list: async (params?: { status?: string; limit?: number; skip?: number }) => {
    const queryParams = new URLSearchParams();
    if (params?.status) queryParams.append('status', params.status);
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.skip) queryParams.append('skip', params.skip.toString());
    const query = queryParams.toString();

    return apiRequest<{
      data: Array<{
        id: string;
        amountPaise: number;
        amountRupees: string;
        currency: string;
        upiId: string;
        status: string;
        requestedAt: string;
        reviewedAt?: string;
        paidAt?: string;
        rejectionReason?: string;
        payoutMethod: string;
        payoutReference?: string;
        paymentScreenshotUrl?: string;
      }>;
      pagination: {
        total: number;
        limit: number;
        skip: number;
      };
    }>(`/merchant/withdrawals${query ? `?${query}` : ''}`);
  },

  // Create a new withdrawal request
  create: async (data: { amountPaise: number; upiId: string }) => {
    return apiRequest<{
      id: string;
      amountPaise: number;
      amountRupees: string;
      upiId: string;
      status: string;
      requestedAt: string;
    }>('/merchant/withdrawals', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
};

// ============================================
// Admin Withdrawals API
// ============================================
export const adminWithdrawalsApi = {
  // Get withdrawal statistics
  getStats: async () => {
    return apiRequest<{
      byStatus: Record<string, {
        count: number;
        totalPaise: number;
        totalRupees: string;
      }>;
      todayApproved: {
        count: number;
        totalPaise: number;
        totalRupees: string;
      };
      todayPaid: {
        count: number;
        totalPaise: number;
        totalRupees: string;
      };
    }>('/admin/withdrawals/stats');
  },

  // List all withdrawal requests with filters
  list: async (params?: { status?: string; merchantId?: string; limit?: number; skip?: number }) => {
    const queryParams = new URLSearchParams();
    if (params?.status) queryParams.append('status', params.status);
    if (params?.merchantId) queryParams.append('merchantId', params.merchantId);
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.skip) queryParams.append('skip', params.skip.toString());
    const query = queryParams.toString();

    return apiRequest<{
      data: Array<{
        id: string;
        merchantId: string;
        merchantEmail?: string;
        merchantName?: string;
        amountPaise: number;
        amountRupees: string;
        currency: string;
        upiId: string;
        status: string;
        requestedAt: string;
        reviewedAt?: string;
        reviewedBy?: string;
        paidAt?: string;
        rejectionReason?: string;
        payoutMethod: string;
        payoutReference?: string;
        payoutNotes?: string;
      }>;
      pagination: {
        total: number;
        limit: number;
        skip: number;
      };
    }>(`/admin/withdrawals${query ? `?${query}` : ''}`);
  },

  // Get single withdrawal details
  getById: async (id: string) => {
    return apiRequest<{
      id: string;
      merchantId: string;
      merchantEmail?: string;
      merchantName?: string;
      amountPaise: number;
      amountRupees: string;
      currency: string;
      upiId: string;
      status: string;
      requestedAt: string;
      reviewedAt?: string;
      reviewedBy?: string;
      paidAt?: string;
      rejectionReason?: string;
      payoutMethod: string;
      payoutReference?: string;
      payoutNotes?: string;
      balanceBeforeRequestPaise?: number;
      transactionId?: string;
    }>(`/admin/withdrawals/${encodeURIComponent(id)}`);
  },

  // Approve a withdrawal request
  approve: async (id: string) => {
    return apiRequest<{
      id: string;
      status: string;
      amountPaise: number;
      amountRupees: string;
      transactionId: string;
    }>(`/admin/withdrawals/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
    });
  },

  // Reject a withdrawal request
  reject: async (id: string, reason: string) => {
    return apiRequest<{
      id: string;
      status: string;
      rejectionReason: string;
    }>(`/admin/withdrawals/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  // Mark withdrawal as paid
  markPaid: async (id: string, payload: { payoutReference?: string; notes?: string; screenshot?: File }) => {
    const formData = new FormData();

    if (payload.payoutReference) formData.append('payoutReference', payload.payoutReference);
    if (payload.notes) formData.append('notes', payload.notes);
    if (payload.screenshot) formData.append('screenshot', payload.screenshot);

    const response = await fetchWithApiAuth(`/admin/withdrawals/${id}/mark-paid`, {
      method: 'POST',
      headers: {
        'ngrok-skip-browser-warning': 'true',
      },
      body: formData,
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'Failed to mark withdrawal as paid', response.status, errorData.errors);
    }

    const json = await response.json();
    return json as {
      success: boolean;
      message: string;
      data: {
        id: string;
        status: string;
        payoutReference?: string;
        paymentScreenshotUrl?: string;
        paidAt: string;
      };
    };
  },
};

// ============================================
// Reviews API
// ============================================
export const reviewsApi = {
  // Get reviews for a product with pagination
  getReviews: async (productId: string, params?: { limit?: number; skip?: number; sort?: string }) => {
    const queryParams = new URLSearchParams();
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.skip) queryParams.append('skip', params.skip.toString());
    if (params?.sort) queryParams.append('sort', params.sort);
    const query = queryParams.toString();

    return apiRequest<{
      success: boolean;
      data: {
        reviews: Array<{
          id: string;
          customerName: string;
          rating: number;
          title?: string;
          body: string;
          images: Array<{ url: string; caption?: string }>;
          isVerifiedPurchase: boolean;
          helpfulCount: number;
          createdAt: string;
        }>;
        stats: {
          averageRating: number;
          totalCount: number;
          distribution: { 5: number; 4: number; 3: number; 2: number; 1: number };
        };
        pagination: {
          total: number;
          limit: number;
          skip: number;
          hasMore: boolean;
        };
      };
    }>(`/reviews/${encodeURIComponent(productId)}${query ? `?${query}` : ''}`);
  },

  // Get review stats only (lightweight)
  getStats: async (productId: string) => {
    return apiRequest<{
      success: boolean;
      data: {
        averageRating: number;
        totalCount: number;
        distribution: { 5: number; 4: number; 3: number; 2: number; 1: number };
      };
    }>(`/reviews/${encodeURIComponent(productId)}/stats`);
  },

  // Submit a new review
  create: async (productId: string, data: {
    customerName: string;
    customerEmail?: string;
    rating: number;
    title?: string;
    body: string;
    images?: Array<{ url: string; caption?: string }>;
  }) => {
    return apiRequest<{
      success: boolean;
      message: string;
      data: {
        id: string;
        customerName: string;
        rating: number;
        title?: string;
        body: string;
        images: Array<{ url: string; caption?: string }>;
        isVerifiedPurchase: boolean;
        createdAt: string;
      };
    }>(`/reviews/${encodeURIComponent(productId)}`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  // Mark a review as helpful
  markHelpful: async (reviewId: string, voterId: string) => {
    return apiRequest<{
      success: boolean;
      data: { helpfulCount: number };
    }>(`/reviews/${encodeURIComponent(reviewId)}/helpful`, {
      method: 'POST',
      body: JSON.stringify({ voterId }),
    });
  },
};

// Get refresh token from localStorage
const getRefreshToken = (): string | null => {
  return localStorage.getItem('refreshToken');
};

// Save tokens to localStorage
const saveTokens = (token: string, refreshToken: string) => {
  localStorage.setItem('token', token);
  localStorage.setItem('refreshToken', refreshToken);
};

// Remove tokens from localStorage
const removeTokens = () => {
  localStorage.removeItem('token');
  localStorage.removeItem('refreshToken');
};

// Refresh access token
const refreshAccessToken = async (): Promise<string | null> => {
  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    return null;
  }

  try {
    const response = await apiFetch(`/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ refreshToken }),
    });

    const data: ApiResponse = await response.json();

    if (data.success && data.token && data.refreshToken) {
      saveTokens(data.token, data.refreshToken);
      return data.token;
    }

    // Only return null if refresh token is explicitly invalid/expired
    // Don't remove tokens here - let the calling code decide
    return null;
  } catch (error) {
    console.error('Token refresh failed:', error);
    // Network errors shouldn't invalidate tokens
    return null;
  }
};

/** Same 401 recovery as apiRequest for direct fetch call sites (uploads, products, legacy pages). */
export const fetchWithApiAuth = async (path: string, init: RequestInit): Promise<Response> => {
  const p = path.startsWith('/') ? path : `/${path}`;
  let res = await apiFetch(p, init);
  if (res.status !== 401 || usesPlainFetchForAuth(p)) return res;
  if (isEmbeddedShopifyApp()) {
    res = await apiFetch(p, init);
    if (res.status === 401) {
      redirectToShopifyOAuth();
    }
    return res;
  }
  const tok = getToken();
  if (!tok) return res;
  const newT = await refreshAccessToken();
  if (!newT) return res;
  const headers = new Headers(init.headers as HeadersInit);
  headers.set('Authorization', `Bearer ${newT}`);
  return apiFetch(p, { ...init, headers });
};

// Make API request: embedded → App Bridge session retry on 401; standalone → JWT refresh
const apiRequest = async <T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> => {
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const token = getToken();
  const isPlainAuth = usesPlainFetchForAuth(path);

  const defaultHeaders: HeadersInit = {
    'ngrok-skip-browser-warning': 'true',
  };
  if (!(options.body instanceof FormData)) {
    defaultHeaders['Content-Type'] = 'application/json';
  }

  if (!isPlainAuth && !isEmbeddedShopifyApp() && token) {
    (defaultHeaders as Record<string, string>)['Authorization'] = `Bearer ${token}`;
  }

  const config: RequestInit = {
    ...options,
    headers: {
      ...defaultHeaders,
      ...options.headers,
    },
    credentials: 'include',
  };

  let response = await apiFetch(path, config);
  let refreshAttempted = false;
  let sessionRetried = false;

  if (response.status === 401 && !isPlainAuth) {
    if (isEmbeddedShopifyApp()) {
      sessionRetried = true;
      response = await apiFetch(path, config);
      if (response.status === 401) {
        redirectToShopifyOAuth();
        throw new ApiError('Shopify session expired. Redirecting to reconnect…', 401);
      }
    } else if (token) {
      refreshAttempted = true;
      const newToken = await refreshAccessToken();
      if (newToken) {
        config.headers = {
          ...defaultHeaders,
          ...options.headers,
          Authorization: `Bearer ${newToken}`,
        };
        response = await apiFetch(path, config);
        if (response.status === 401) {
          removeTokens();
          throw new ApiError('Session expired. Please login again.', 401);
        }
      }
    }
  }

  let data: ApiResponse<T>;
  try {
    data = await response.json();
  } catch (error) {
    if (response.status === 401 && refreshAttempted && !isEmbeddedShopifyApp()) {
      removeTokens();
    }
    throw new ApiError(
      `Server error: ${response.status} ${response.statusText}`,
      response.status
    );
  }

  if (!response.ok) {
    if (response.status === 401) {
      if (!isEmbeddedShopifyApp() && refreshAttempted) {
        removeTokens();
      } else if (!isEmbeddedShopifyApp() && token) {
        const errorMsg = (data.message || '').toLowerCase();
        if (
          errorMsg.includes('token') ||
          errorMsg.includes('unauthorized') ||
          errorMsg.includes('expired') ||
          (data as any).error === 'UNAUTHORIZED'
        ) {
          removeTokens();
        }
      }
    }

    throw new ApiError(
      data.message || 'An error occurred',
      response.status,
      data.errors,
      data
    );
  }

  // For auth endpoints, return the full response object (includes success, token, refreshToken, user, count)
  // For other endpoints, return data.data or data.user or the whole data object
  if (data.success !== undefined && (
    data.token !== undefined ||
    data.user !== undefined ||
    typeof (data as any).count === 'number' ||
    typeof (data as any).total === 'number' ||
    (data as any).pagination !== undefined
  )) {
    return data as T;
  }

  return (data.data || data.user || data) as T;
};

// Auth API methods
export const authApi = {
  register: async (name: string, email: string, password: string) => {
    // Validate inputs before sending
    if (!email || !email.trim()) {
      throw new ApiError('Email is required', 400);
    }
    if (!name || !name.trim()) {
      throw new ApiError('Name is required', 400);
    }
    if (!password || password.length < 6) {
      throw new ApiError('Password must be at least 6 characters', 400);
    }

    const response = await apiRequest<{
      success: boolean;
      message?: string;
      user?: {
        id: string;
        name: string;
        email: string;
        role: string;
        createdAt: string;
        isEmailVerified: boolean;
      };
      token?: string;
      refreshToken?: string;
    }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        email: email.trim().toLowerCase().replace(/^@+/, ''), // Remove any leading @ that might have been added
        password
      }),
    });

    // Only save tokens if they exist (they won't exist until email is verified)
    if (response.token && response.refreshToken) {
      saveTokens(response.token, response.refreshToken);
    }

    return response;
  },

  login: async (email: string, password: string) => {
    const response = await apiRequest<{
      success: boolean;
      user: {
        id: string;
        name: string;
        email: string;
        phone?: string;
        phoneNumber?: string;
        role: string;
        isEmailVerified?: boolean;
        isPhoneVerified?: boolean;
        createdAt: string;
        lastLogin?: string;
        upiId?: string;
      };
      token: string;
      refreshToken: string;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });

    if (response.token && response.refreshToken) {
      saveTokens(response.token, response.refreshToken);
    }

    return response;
  },

  logout: async () => {
    try {
      await apiRequest('/auth/logout', {
        method: 'POST',
      });
    } catch (error) {
      console.error('Logout error:', error);
    } finally {
      removeTokens();
    }
  },

  getMe: async () => {
    return apiRequest<{
      success: boolean;
      user: {
        id: string;
        name: string;
        email: string;
        phone?: string;
        phoneNumber?: string;
        role: string;
        isEmailVerified?: boolean;
        isPhoneVerified?: boolean;
        createdAt: string;
        lastLogin?: string;
        upiId?: string;
      };
    }>('/auth/me');
  },

  updatePassword: async (currentPassword: string, newPassword: string) => {
    return apiRequest<{
      success: boolean;
      user: {
        id: string;
        name: string;
        email: string;
        role: string;
      };
      token: string;
      refreshToken: string;
    }>('/auth/updatepassword', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  getUserCount: async () => {
    return apiRequest<{
      success: boolean;
      count: number;
    }>('/auth/users/count');
  },

  forgotPassword: async (email: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  verifyResetOTP: async (email: string, otp: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>('/auth/verify-reset-otp', {
      method: 'POST',
      body: JSON.stringify({ email, otp }),
    });
  },

  resetPassword: async (email: string, otp: string, newPassword: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email, otp, newPassword }),
    });
  },

  resendVerification: async (email: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>('/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  updateProfile: async (name: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
      user: {
        id: string;
        name: string;
        email: string;
        role: string;
        upiId?: string;
      };
    }>('/auth/update-profile', {
      method: 'PUT',
      body: JSON.stringify({ name }),
    });
  },

  // Unified OTP Auth
  sendOtp: async (otpType: 'email' | 'phone', identifier: string) => {
    return apiRequest<{
      success: boolean;
      exists: boolean;
      message: string;
    }>('/auth/otp/send', {
      method: 'POST',
      body: JSON.stringify({
        otpType,
        ...(otpType === 'email' ? { email: identifier } : { phoneNumber: identifier })
      })
    });
  },

  verifyOtp: async (otpType: 'email' | 'phone', identifier: string, otp: string) => {
    return apiRequest<{
      success: boolean;
      user: any;
      token: string;
      refreshToken: string;
      message?: string;
    }>('/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({
        otpType,
        otp,
        ...(otpType === 'email' ? { email: identifier } : { phoneNumber: identifier })
      })
    });
  },

  // Legacy functions (kept for reference but unused by updated flow)
  initLoginOtp: async (identifier: string) => {
    // Redirect to new flow
    const isEmail = identifier.includes('@');
    return authApi.sendOtp(isEmail ? 'email' : 'phone', identifier) as any;
  },

  verifyLoginOtp: async (identifier: string, otp: string, serverOtp?: string) => {
    const isEmail = identifier.includes('@');
    return authApi.verifyOtp(isEmail ? 'email' : 'phone', identifier, otp) as any;
  },

  initSignupOtp: async (name: string, phone: string) => {
    return authApi.sendOtp('phone', phone) as any;
  },

  initSignupEmailOtp: async (email: string, name?: string) => {
    return authApi.sendOtp('email', email) as any;
  },

  completeSignupOtp: async (data: { name: string, phone?: string, email?: string, password?: string, otp?: string, serverOtp?: string }) => {
    // This legacy function was a mix of verify + signup. 
    // The new flow verifies first, then signup is just a state update or profile update if needed.
    // However, for the purpose of the Auth.tsx flow which might call this...
    // Wait, Auth.tsx calls signupComplete which calls this.
    // I need to check how Auth.tsx uses this.
    // In the new flow, "signupComplete" might just mean "update profile" if user was created incompletely during OTP verify.
    // Or if we need to set a password.

    // Actually, in the new flow:
    // 1. sendOtp -> creates user if not exists (incomplete)
    // 2. verifyOtp -> marks verified, returns token
    // 3. User enters name -> we should update the user profile

    // So "completeSignupOtp" should be replaced by "updateProfile" in the frontend flow.
    // But strictly replacing the API definition here:

    return apiRequest('/auth/update-profile', {
      method: 'PUT',
      body: JSON.stringify({ name: data.name })
    }) as any;
  },

  getMerchants: async (params?: { page?: number; limit?: number; search?: string }) => {
    const queryParams = new URLSearchParams();
    if (params?.page) queryParams.append('page', params.page.toString());
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.search && params.search.trim()) {
      queryParams.append('search', params.search.trim());
    }

    const query = queryParams.toString();

    return apiRequest<{
      success: boolean,
      count: number,
      pagination: {
        total: number,
        page: number,
        limit: number,
        pages: number
      },
      data: Array<{
        _id: string,
        name: string,
        email: string,
        phone?: string,
        phoneNumber?: string,
        upiId?: string,
        createdAt: string,
        lastLogin?: string,
        isActive: boolean
      }>
    }>(`/auth/merchants${query ? `?${query}` : ''}`);
  },

  // Post-registration verification
  sendEmailVerificationLater: async (email: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
      serverOtp?: string;
    }>('/auth/verify-email-later', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },

  confirmEmailVerificationLater: async (otp: string, serverOtp?: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>('/auth/verify-email-later/confirm', {
      method: 'POST',
      body: JSON.stringify({ otp, serverOtp }),
    });
  },

  sendPhoneVerificationLater: async (phone: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
      serverOtp?: string;
    }>('/auth/verify-phone-later', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    });
  },

  confirmPhoneVerificationLater: async (otp: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>('/auth/verify-phone-later/confirm', {
      method: 'POST',
      body: JSON.stringify({ otp }),
    });
  },
};

// Product API methods
export const productApi = {
  create: async (productData: any) => {
    const response = await fetchWithApiAuth(`/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(productData),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'An error occurred',
        response.status,
        errorData.errors
      );
    }

    return await response.json();
  },

  getAll: async (params?: { page?: number; limit?: number; search?: string; isActive?: boolean }) => {
    const queryParams = new URLSearchParams();
    if (params?.page) queryParams.append('page', params.page.toString());
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.search && params.search.trim()) {
      queryParams.append('search', params.search.trim());
    }
    // Only append isActive if it's explicitly true or false, not undefined
    if (params?.isActive === true || params?.isActive === false) {
      queryParams.append('isActive', params.isActive.toString());
    }

    const query = queryParams.toString();

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const response = await fetchWithApiAuth(`/products${query ? `?${query}` : ''}`, {
        method: 'GET',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'ngrok-skip-browser-warning': 'true',
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new ApiError(
          errorData.message || 'An error occurred',
          response.status,
          errorData.errors
        );
      }

      const data = await response.json();
      // Return the full response object including success, data, and pagination
      return {
        success: data.success !== false,
        data: data.data || [],
        pagination: data.pagination || {
          page: parseInt(String(params?.page || 1)),
          limit: parseInt(String(params?.limit || 20)),
          total: 0,
          pages: 0
        }
      };
    } catch (error: any) {
      clearTimeout(timeoutId);
      if (error.name === 'AbortError') {
        throw new ApiError('Request timeout - server is taking too long to respond', 408);
      }
      throw error;
    }
  },

  getById: async (id: string) => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    try {
      const response = await fetchWithApiAuth(`/products/${id}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'ngrok-skip-browser-warning': 'true',
        },
        credentials: 'include',
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new ApiError(
          errorData.message || 'An error occurred',
          response.status,
          errorData.errors
        );
      }

      return await response.json();
    } catch (error: any) {
      clearTimeout(timeoutId);
      if (error.name === 'AbortError') {
        throw new ApiError('Request timeout - server is taking too long to respond', 408);
      }
      throw error;
    }
  },

  update: async (id: string, productData: any) => {
    const response = await fetchWithApiAuth(`/products/${id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(productData),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'An error occurred',
        response.status,
        errorData.errors
      );
    }

    return await response.json();
  },

  delete: async (id: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>(`/products/${id}`, {
      method: 'DELETE',
    });
  },


  getCatalogProducts: async (params?: { page?: number; limit?: number; category?: string; subcategory?: string; search?: string }) => {
    const queryParams = new URLSearchParams();
    if (params?.page) queryParams.append('page', params.page.toString());
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.category) queryParams.append('category', params.category);
    if (params?.subcategory) queryParams.append('subcategory', params.subcategory);
    if (params?.search) queryParams.append('search', params.search);

    const queryString = queryParams.toString();
    const url = `/products/catalog/active${queryString ? `?${queryString}` : ''}`;

    // Public endpoint - no auth required
    const response = await fetch(`${API_BASE_URL}${url}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(errorData.message || 'An error occurred', response.status, errorData.errors);
    }

    return await response.json();
  },
};

// Product Variant API (for variants stored in separate collection)
export const variantApi = {
  // Get all variants for a specific product
  getByProductId: async (productId: string) => {
    return apiRequest<{
      success: boolean;
      data: any[];
      count: number;
    }>(`/variants/product/${productId}`, {
      method: 'GET',
    });
  },

  // Get single variant by ID
  getById: async (id: string) => {
    return apiRequest(`/variants/${id}`, {
      method: 'GET',
    });
  },

  // Create a new variant
  create: async (data: {
    productId: string;
    id: string;
    size: string;
    color: string;
    colorHex?: string;
    sku: string;
    isActive?: boolean;
  }) => {
    return apiRequest('/variants', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  // Create multiple variants at once
  createBulk: async (productId: string, variants: Array<{
    id: string;
    size: string;
    color: string;
    colorHex?: string;
    sku: string;
    isActive?: boolean;
  }>) => {
    return apiRequest('/variants/bulk', {
      method: 'POST',
      body: JSON.stringify({ productId, variants }),
    });
  },

  // Update a variant
  update: async (id: string, data: {
    size?: string;
    color?: string;
    colorHex?: string;
    sku?: string;
    isActive?: boolean;
  }) => {
    return apiRequest(`/variants/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  // Delete a variant
  delete: async (id: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
    }>(`/variants/${id}`, {
      method: 'DELETE',
    });
  },

  // Delete all variants for a product
  deleteByProductId: async (productId: string) => {
    return apiRequest<{
      success: boolean;
      message: string;
      deletedCount: number;
    }>(`/variants/product/${productId}`, {
      method: 'DELETE',
    });
  },
};

// Stores API
export const storeApi = {
  // Create a new store for the current user
  create: async (data: { name: string; theme?: string; description?: string }) => {
    const response = await fetchWithApiAuth(`/stores`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(data),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to create store',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    // json has shape { success, message, data }
    return json as { success: boolean; message: string; data: any };
  },

  // Get all stores admin
  listAllStores: async (params?: { page?: number; limit?: number; search?: string; sortBy?: string; sortOrder?: 'asc' | 'desc' }) => {
    const queryParams = new URLSearchParams();
    if (params?.page) queryParams.append('page', params.page.toString());
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.search) queryParams.append('search', params.search);
    if (params?.sortBy) queryParams.append('sortBy', params.sortBy);
    if (params?.sortOrder) queryParams.append('sortOrder', params.sortOrder);

    const queryString = queryParams.toString();
    const response = await fetchWithApiAuth(`/stores/admin/all${queryString ? `?${queryString}` : ''}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to fetch stores',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as {
      success: boolean;
      message: string;
      data: any[];
      pagination: { total: number; page: number; limit: number; pages: number }
    };
  },

  // Get all stores for the current user
  listMyStores: async () => {
    const response = await fetchWithApiAuth(`/stores`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to fetch stores',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; data: any[] };
  },

  // Get the current user's primary store
  getMyStore: async () => {
    const response = await fetchWithApiAuth(`/stores/me`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to fetch store',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; data: any | null };
  },

  // Get a public store by subdomain (slug)
  getBySubdomain: async (subdomain?: string) => {
    // Build URL - if subdomain provided, use it; otherwise backend will use Host header
    const url = subdomain
      ? `${API_BASE_URL}/stores/by-subdomain/${subdomain}`
      : `${API_BASE_URL}/stores/by-subdomain`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include', // Important: include credentials to preserve cookies
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to fetch store',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; data: any | null };
  },

  // Get store by ID (for builder access)
  getById: async (storeId: string, includeBuilder = false) => {
    const path = `/stores/${storeId}${includeBuilder ? '?includeBuilder=true' : ''}`;
    const response = await fetchWithApiAuth(path, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to fetch store',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; data: any | null };
  },
  // Update basic store settings
  update: async (
    storeId: string,
    data: {
      name?: string;
      storeName?: string; // specific alias?
      slug?: string;
      subdomain?: string; // Store subdomain for URL
      description?: string;
      theme?: string;
      settings?: {
        currency?: string;
        timezone?: string;
        logoUrl?: string;
        primaryColor?: string;
      };
    }
  ) => {
    const response = await fetchWithApiAuth(`/stores/${storeId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(data),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to update store',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; message: string; data: any };
  },

  // Delete a store
  delete: async (storeId: string) => {
    console.log('storeApi.delete calling storeId:', storeId);

    const response = await fetchWithApiAuth(`/stores/${storeId}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to delete store',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; message: string };
  },
};

// Store Builder API
export const builderApi = {
  // Get builder data for a store
  get: async (storeId: string) => {
    const response = await fetchWithApiAuth(`/stores/${storeId}/builder`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to fetch builder data',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; data: any };
  },

  // Save builder draft
  saveDraft: async (storeId: string, builder: any) => {
    const response = await fetchWithApiAuth(`/stores/${storeId}/builder`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(builder),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to save builder draft',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; message: string; data: any };
  },

  // Publish builder (make it live)
  publish: async (storeId: string, builder: any) => {
    const response = await fetchWithApiAuth(`/stores/${storeId}/builder/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify(builder),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to publish builder',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; message: string; data: any };
  },

  // Reset builder to default template
  reset: async (storeId: string) => {
    const response = await fetchWithApiAuth(`/stores/${storeId}/builder`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to reset builder',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; message: string; data: any };
  },

  // Toggle builder on/off
  toggle: async (storeId: string, useBuilder: boolean) => {
    const response = await fetchWithApiAuth(`/stores/${storeId}/builder/toggle`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: JSON.stringify({ useBuilder }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to toggle builder',
        response.status,
        errorData.errors
      );
    }

    const json = await response.json();
    return json as { success: boolean; message: string; data: any };
  },
};

// Variant Options API
export const variantOptionsApi = {
  // Get all custom variant options (filtered by category/subcategory)
  getAll: async (params?: { categoryId?: string; subcategoryId?: string; optionType?: string }) => {
    const queryParams = new URLSearchParams();
    if (params?.categoryId) queryParams.append('categoryId', params.categoryId);
    if (params?.subcategoryId) queryParams.append('subcategoryId', params.subcategoryId);
    if (params?.optionType) queryParams.append('optionType', params.optionType);

    const queryString = queryParams.toString();
    const url = `/variant-options${queryString ? `?${queryString}` : ''}`;

    return apiRequest(url, { method: 'GET' });
  },

  // Create a new custom variant option
  create: async (data: {
    categoryId: string;
    subcategoryId?: string;
    optionType: 'size' | 'color';
    value: string;
    colorHex?: string;
  }) => {
    return apiRequest('/variant-options', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  // Update a custom variant option
  update: async (id: string, data: {
    value?: string;
    colorHex?: string;
    isActive?: boolean;
  }) => {
    return apiRequest(`/variant-options/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  // Delete (soft delete) a custom variant option
  delete: async (id: string) => {
    return apiRequest(`/variant-options/${id}`, { method: 'DELETE' });
  },

  // Get statistics about variant options usage
  getStats: async () => {
    return apiRequest('/variant-options/stats', { method: 'GET' });
  },
};

// Catalogue Fields API
export const catalogueFieldsApi = {
  // Get all catalogue field templates (filtered by category/subcategory)
  getAll: async (params?: { categoryId?: string; subcategoryId?: string }) => {
    const queryParams = new URLSearchParams();
    if (params?.categoryId) queryParams.append('categoryId', params.categoryId);
    if (params?.subcategoryId) queryParams.append('subcategoryId', params.subcategoryId);

    const queryString = queryParams.toString();
    const url = `/catalogue-fields${queryString ? `?${queryString}` : ''}`;

    return apiRequest(url, { method: 'GET' });
  },

  // Create a new catalogue field template
  create: async (data: {
    categoryId: string;
    subcategoryId?: string;
    key: string;
    label: string;
    type: 'text' | 'textarea' | 'number' | 'select';
    options?: string[];
    required?: boolean;
    placeholder?: string;
    unit?: string;
  }) => {
    return apiRequest('/catalogue-fields', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  // Update a catalogue field template
  update: async (id: string, data: {
    label?: string;
    type?: 'text' | 'textarea' | 'number' | 'select';
    options?: string[];
    required?: boolean;
    placeholder?: string;
    unit?: string;
    isActive?: boolean;
  }) => {
    return apiRequest(`/catalogue-fields/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  // Delete a catalogue field template
  delete: async (id: string) => {
    return apiRequest(`/catalogue-fields/${id}`, { method: 'DELETE' });
  },

  // Get statistics about catalogue fields
  getStats: async () => {
    return apiRequest('/catalogue-fields/stats', { method: 'GET' });
  },
};

// Image Upload API
export const uploadApi = {
  /**
   * Upload a single image file to S3
   * @param file - File object to upload
   * @param folder - Folder path in S3 (e.g., 'gallery', 'mockups')
   * @returns Promise with the S3 URL
   */
  uploadImage: async (file: File, folder: string = 'uploads'): Promise<string> => {
    const formData = new FormData();
    formData.append('image', file);
    formData.append('folder', folder);

    const response = await fetchWithApiAuth(`/upload/image`, {
      method: 'POST',
      headers: {
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: formData,
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      console.error(`❌ [API Error] Upload Failed (${response.status}):`, errorData);

      let message = errorData.message || 'Failed to upload image';
      if (response.status === 413) {
        message = 'File size is too large (Maximum 50MB)';
      }

      throw new ApiError(
        message,
        response.status,
        errorData.errors
      );
    }

    const data = await response.json();
    return data.url;
  },

  /**
   * Upload a video file to S3
   * @param file - Video file object to upload
   * @param folder - Folder path in S3 (e.g., 'videos')
   * @returns Promise with the S3 URL
   */
  uploadVideo: async (file: File, folder: string = 'videos'): Promise<string> => {
    const formData = new FormData();
    formData.append('video', file);
    formData.append('folder', folder);

    const response = await fetchWithApiAuth(`/upload/video`, {
      method: 'POST',
      headers: {
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: formData,
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to upload video',
        response.status
      );
    }

    const data = await response.json();
    return data.url;
  },

  /**
   * Upload a base64 image to S3 (for backward compatibility)
   * @param base64 - Base64 encoded image string
   * @param fileName - Original filename
   * @param folder - Folder path in S3
   * @returns Promise with the S3 URL
   */
  uploadBase64: async (base64: string, fileName: string = 'image.jpg', folder: string = 'uploads'): Promise<string> => {
    return apiRequest<{ success: boolean; url: string }>('/upload/base64', {
      method: 'POST',
      body: JSON.stringify({ base64, fileName, folder }),
    }).then(response => response.url);
  },

  /**
   * Upload multiple images to S3
   * @param files - Array of File objects
   * @param folder - Folder path in S3
   * @returns Promise with array of S3 URLs
   */
  uploadBatch: async (files: File[], folder: string = 'uploads'): Promise<string[]> => {
    const formData = new FormData();
    files.forEach(file => {
      formData.append('images', file);
    });
    formData.append('folder', folder);

    const response = await fetchWithApiAuth(`/upload/batch`, {
      method: 'POST',
      headers: {
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: formData,
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to upload images',
        response.status
      );
    }

    const data = await response.json();
    return data.urls;
  },
};

// Care Icons API
export const careIconApi = {
  // Get all global care icons
  list: async () => {
    return apiRequest<{ success: boolean; data: any[] }>('/care-icons');
  },
  // Add a new global care icon (handles file upload)
  create: async (formData: FormData) => {
    const response = await fetchWithApiAuth(`/care-icons`, {
      method: 'POST',
      headers: {
        'ngrok-skip-browser-warning': 'true',
      },
      credentials: 'include',
      body: formData,
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new ApiError(
        errorData.message || 'Failed to create care icon',
        response.status,
        errorData.errors
      );
    }

    return await response.json() as { success: boolean; data: any };
  },
  // Delete a global care icon
  delete: async (id: string) => {
    return apiRequest<{ success: boolean; message: string }>(`/care-icons/${id}`, {
      method: 'DELETE',
    });
  }
};

// Assets API
export const assetsApi = {
  // Get all published assets (public)
  getAll: async (params?: {
    category?: string;
    type?: string;
    tags?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) => {
    const queryParams = new URLSearchParams();
    if (params?.category) queryParams.append('category', params.category);
    if (params?.type) queryParams.append('type', params.type);
    if (params?.tags) queryParams.append('tags', params.tags);
    if (params?.search) queryParams.append('search', params.search);
    if (params?.page) queryParams.append('page', params.page.toString());
    if (params?.limit) queryParams.append('limit', params.limit.toString());

    const query = queryParams.toString();
    return apiRequest(`/assets${query ? `?${query}` : ''}`, { method: 'GET' });
  },

  // Get single asset by ID
  getById: async (id: string) => {
    return apiRequest(`/assets/${id}`, { method: 'GET' });
  },

  // Track download (public)
  trackDownload: async (id: string) => {
    return apiRequest(`/assets/${id}/download`, { method: 'POST' });
  },

  // Admin: Get all assets (including unpublished)
  adminGetAll: async (params?: {
    category?: string;
    type?: string;
    isPublished?: boolean;
    page?: number;
    limit?: number;
  }) => {
    const queryParams = new URLSearchParams();
    if (params?.category) queryParams.append('category', params.category);
    if (params?.type) queryParams.append('type', params.type);
    if (params?.isPublished !== undefined) queryParams.append('isPublished', params.isPublished.toString());
    if (params?.page) queryParams.append('page', params.page.toString());
    if (params?.limit) queryParams.append('limit', params.limit.toString());

    const query = queryParams.toString();
    return apiRequest(`/assets/admin/all${query ? `?${query}` : ''}`, { method: 'GET' });
  },

  // Admin: Update asset
  adminUpdate: async (id: string, data: any) => {
    return apiRequest(`/assets/admin/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  // Admin: Delete asset
  adminDelete: async (id: string) => {
    return apiRequest(`/assets/admin/${id}`, { method: 'DELETE' });
  }
};

// Generic API request method
export const api = {
  get: <T = any>(endpoint: string) => apiRequest<T>(endpoint, { method: 'GET' }),
  post: <T = any>(endpoint: string, data?: any) =>
    apiRequest<T>(endpoint, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  put: <T = any>(endpoint: string, data?: any) =>
    apiRequest<T>(endpoint, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  patch: <T = any>(endpoint: string, data?: any) =>
    apiRequest<T>(endpoint, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  delete: <T = any>(endpoint: string) =>
    apiRequest<T>(endpoint, { method: 'DELETE' }),
};

// Shopify Publish API
export const shopifyApi = {
  listConnectedShops: () => apiRequest<{ success: boolean; data: Array<{ shop: string; isActive: boolean }> }>('/shopify/stores'),
  publishProduct: (payload: {
    shop: string;
    storeProductId?: string;
    title: string;
    description?: string;
    galleryImages: Array<{ url: string }>;
    variants: Array<{ size: string; color: string; sku: string; price: number }>;
  }) => apiRequest<{ ok: boolean; shop: string; shopifyProductId: string }>('/shopify/publish-product', {
    method: 'POST',
    body: JSON.stringify(payload),
  }),
};

// Developer Shops API (Public API v1)
// Uses the stored PAT (sm_pat_...) from localStorage to call /api/v1/shops

const getPublicApiToken = (): string | null =>
  localStorage.getItem('sm_pat') || localStorage.getItem('sm_api_key');

const publicApiRequest = async <T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> => {
  const publicApiToken = getPublicApiToken();
  const authToken = getToken();
  const response = await fetch(`${API_BASE_URL.replace('/api', '/api/v1')}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'ngrok-skip-browser-warning': 'true',
      ...(publicApiToken ? { 'X-API-Key': publicApiToken } : {}),
      ...(!publicApiToken && authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(options.headers as Record<string, string> || {}),
    },
    credentials: 'include',
  });

  const json = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new ApiError(
      (json as any)?.error?.message || (json as any)?.message || 'API error',
      response.status
    );
  }

  // Public API wraps data in { data: ... }
  return ((json as any)?.data ?? json) as T;
};

export interface Shop {
  id: string;
  name: string;
  slug: string;
  currency: string;
  country: string;
  status: string;
  is_active: boolean;
  created_at: string;
}

export const developerShopsApi = {
  list: async (): Promise<Shop[]> => {
    const result = await publicApiRequest<Shop[] | { items: Shop[] }>('/shops');
    return Array.isArray(result) ? result : (result as any).items ?? [];
  },

  create: async (payload: { name: string; currency?: string; country?: string }): Promise<Shop> => {
    // Public API currently does not expose POST /shops.
    // Create via authenticated merchant route, then rely on list() to read via Public API.
    return apiRequest<Shop>('/stores', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};

// Developer Personal Access Tokens API (Public API v1)
export interface PersonalAccessToken {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  type: 'personal_access_token';
  planCode: string;
  lastUsedAt?: string;
  createdAt: string;
  expiresAt?: string;
  revokedAt?: string;
}

export interface CreatePatResponse {
  id: string;
  name: string;
  key: string; // Full PAT value (returned once)
  keyPrefix: string;
  scopes: string[];
  type: 'personal_access_token';
  createdAt: string;
  expiresAt?: string;
}

export const developerPatApi = {
  list: async (): Promise<PersonalAccessToken[]> => {
    return apiRequest<PersonalAccessToken[]>('/auth/tokens/personal');
  },

  create: async (payload: { name: string; scopes: string[]; expiresInDays?: number }): Promise<CreatePatResponse> => {
    const body: any = {
      name: payload.name,
      scopes: payload.scopes,
    };
    if (payload.expiresInDays && payload.expiresInDays > 0) {
      body.expires_in_days = payload.expiresInDays;
    }

    return apiRequest<CreatePatResponse>('/auth/tokens/personal', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  revoke: async (id: string): Promise<void> => {
    await apiRequest(`/auth/tokens/personal/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
};


export { getToken, removeTokens, apiRequest };

