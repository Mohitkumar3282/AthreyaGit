import axios from 'axios';
import { resolveApiBaseUrl } from './resolveApiBaseUrl';
import { getStoredAuthToken, normalizeStoredToken, saveAuthToken } from '@core/utils/authStorage';
import { getActiveRole, ROLES } from '@core/auth/activeRoleStore';
import { rawGet, STORAGE_KEYS } from '@core/utils/storage';

const ROLE_STORAGE_KEYS = [
    STORAGE_KEYS.AUTH_SELLER,
    STORAGE_KEYS.AUTH_ADMIN,
    STORAGE_KEYS.AUTH_DELIVERY,
    STORAGE_KEYS.AUTH_CUSTOMER,
];

const ROLE_TO_STORAGE_KEY = {
    [ROLES.SELLER]: STORAGE_KEYS.AUTH_SELLER,
    [ROLES.ADMIN]: STORAGE_KEYS.AUTH_ADMIN,
    [ROLES.DELIVERY]: STORAGE_KEYS.AUTH_DELIVERY,
    [ROLES.CUSTOMER]: STORAGE_KEYS.AUTH_CUSTOMER,
};

// URL-prefix → storage-key map used as a *fallback* for the few call sites
// (e.g. an admin page that calls a /products endpoint) where the request URL
// itself encodes the intended role. The primary source is the activeRoleStore.
function tokenForRequestUrl(url) {
    if (!url) return null;
    if (url.startsWith('/seller')) return getStoredAuthToken(STORAGE_KEYS.AUTH_SELLER);
    if (url.startsWith('/admin')) return getStoredAuthToken(STORAGE_KEYS.AUTH_ADMIN);
    if (url.startsWith('/delivery')) return getStoredAuthToken(STORAGE_KEYS.AUTH_DELIVERY);
    if (
        url.startsWith('/customer') ||
        url.startsWith('/cart') ||
        url.startsWith('/wishlist') ||
        url.startsWith('/categories') ||
        url.startsWith('/products') ||
        url.startsWith('/payments')
    ) {
        return getStoredAuthToken(STORAGE_KEYS.AUTH_CUSTOMER);
    }
    return null;
}

// Fired when the server rejects a login (401); AuthContext checks it and, if
// the login is really dead, ends it.
export const LOGIN_REJECTED_EVENT = 'auth:login-rejected';

const axiosInstance = axios.create({
    baseURL: resolveApiBaseUrl(),
});

axiosInstance.interceptors.request.use(
    (config) => {
        const url = config.url || '';
        const isMultipartRequest =
            typeof FormData !== 'undefined' && config.data instanceof FormData;

        if (isMultipartRequest) {
            if (typeof config.headers?.delete === 'function') {
                config.headers.delete('Content-Type');
            } else if (config.headers) {
                delete config.headers['Content-Type'];
            }
        }

        // Customer-only endpoints always carry the CUSTOMER login. Picking by
        // the active portal sent the seller / rider token instead when the
        // same phone was also logged in there (e.g. right after switching
        // portals), and the server answered "Customer not found".
        const isCustomerOnlyEndpoint = /^\/(customer|cart|wishlist)(\/|\?|$)/.test(url);
        const customerToken = isCustomerOnlyEndpoint
            ? getStoredAuthToken(STORAGE_KEYS.AUTH_CUSTOMER)
            : null;

        // Primary: pick token from the active role (set by the router on mount).
        const activeRole = getActiveRole();
        const primaryStorageKey = ROLE_TO_STORAGE_KEY[activeRole];
        let token = customerToken
            || (primaryStorageKey ? getStoredAuthToken(primaryStorageKey) : null);

        // Fallback 1: URL-derived token (cross-portal calls, e.g. admin → /products).
        if (!token) {
            token = tokenForRequestUrl(url);
        }

        // Fallback 2: customer token for un-prefixed/public-ish endpoints while
        // the user is not currently inside a privileged portal.
        if (
            !token &&
            activeRole !== ROLES.ADMIN &&
            activeRole !== ROLES.SELLER &&
            activeRole !== ROLES.DELIVERY
        ) {
            token = getStoredAuthToken(STORAGE_KEYS.AUTH_CUSTOMER);
        }

        // Fallback 3: legacy shared 'token' key.
        if (!token) {
            token = getStoredAuthToken(STORAGE_KEYS.AUTH_LEGACY);
        }

        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
    },
    (error) => {
        return Promise.reject(error);
    }
);

// Response interceptor for API calls
// The server sends a fresh login once a day (X-Renewed-Token) so customers,
// sellers and riders stay logged in until they log out themselves. Save it
// in place of the login this request used.
function saveRenewedToken(response) {
    const renewed = response?.headers?.['x-renewed-token'];
    if (!renewed || String(renewed).split('.').length !== 3) return;
    const sent = String(response.config?.headers?.Authorization || '').replace(/^bearer\s+/i, '').trim();
    if (!sent) return;
    const key = [...ROLE_STORAGE_KEYS, STORAGE_KEYS.AUTH_LEGACY].find(
        (k) => normalizeStoredToken(getStoredAuthToken(k, { allowExpired: true })) === sent,
    );
    // Logged out (or switched account) while the request was running: keep it that way.
    if (key) saveAuthToken(key, String(renewed));
}

axiosInstance.interceptors.response.use(
    (response) => {
        try {
            saveRenewedToken(response);
        } catch {
            /* never break a request over this */
        }
        return response;
    },
    async (error) => {
        const originalRequest = error.config;
        if (error.response?.status === 401 && !originalRequest._retry) {
            originalRequest._retry = true;
            window.dispatchEvent(new Event(LOGIN_REJECTED_EVENT));
            const hasStoredRoleToken = ROLE_STORAGE_KEYS.some((key) => Boolean(rawGet(key)));
            if (hasStoredRoleToken) {
                console.warn(
                    '[axios] Received 401 response. Preserving stored auth tokens; session data is only cleared by explicit logout.',
                    {
                        url: originalRequest?.url,
                        method: originalRequest?.method,
                    }
                );
            }
        }
        return Promise.reject(error);
    }
);

export default axiosInstance;
