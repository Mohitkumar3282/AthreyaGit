import { createContext, useContext, useState, useEffect, useMemo } from 'react';
import axiosInstance, { LOGIN_REJECTED_EVENT } from '@core/api/axios';
import { toast } from 'sonner';
import { getWithDedupe } from '@core/api/dedupe';
import { getStoredAuthToken, removeAuthToken, saveAuthToken } from '@core/utils/authStorage';
import {
    getActiveRole,
    subscribeActiveRole,
} from '@core/auth/activeRoleStore';
import {
    rawGet,
    rawSet,
    rawRemove,
    clearOnLogout,
    STORAGE_KEYS,
} from '@core/utils/storage';

const AuthContext = createContext(undefined);

/** Remember the customer's own name + phone (see STORAGE_KEYS.CUSTOMER_CONTACT). */
function rememberCustomerContact(profile) {
    const name = String(profile?.name || '').trim();
    const phone = String(profile?.phone || '').replace(/\D/g, '').slice(-10);
    if (!name && !phone) return;
    try {
        rawSet(STORAGE_KEYS.CUSTOMER_CONTACT, JSON.stringify({
            id: String(profile?._id || profile?.id || ''),
            name,
            phone,
        }));
    } catch { /* storage blocked */ }
}

export function getRememberedCustomerContact() {
    try {
        const v = JSON.parse(rawGet(STORAGE_KEYS.CUSTOMER_CONTACT) || 'null');
        return v && (v.name || v.phone) ? v : null;
    } catch {
        return null;
    }
}

const ROLE_STORAGE_KEYS = {
    customer: STORAGE_KEYS.AUTH_CUSTOMER,
    seller: STORAGE_KEYS.AUTH_SELLER,
    admin: STORAGE_KEYS.AUTH_ADMIN,
    delivery: STORAGE_KEYS.AUTH_DELIVERY,
};

const LEGACY_TOKEN_KEY = STORAGE_KEYS.AUTH_LEGACY;

export const AuthProvider = ({ children }) => {
    const getSafeToken = (key) => getStoredAuthToken(ROLE_STORAGE_KEYS[key]);

    const [authData, setAuthData] = useState({
        customer: getSafeToken('customer'),
        seller: getSafeToken('seller'),
        admin: getSafeToken('admin'),
        delivery: getSafeToken('delivery'),
    });

    // Subscribe to the activeRoleStore so this context re-renders whenever the
    // router flips the active portal. The store also falls back to URL
    // inference on first read, so behavior matches the previous implementation
    // before any router has explicitly set a role.
    const [currentRole, setCurrentRole] = useState(getActiveRole());
    useEffect(() => {
        const unsub = subscribeActiveRole((next) => setCurrentRole(next));
        return unsub;
    }, []);

    const [user, setUser] = useState(null);
    // Which portal the loaded `user` belongs to. While it differs from the
    // active portal (just switched seller <-> customer, etc.) the profile is
    // still loading — guards must wait instead of judging a stale user.
    const [userRole, setUserRole] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const token = authData[currentRole];
    const isAuthenticated = !!token;

    useEffect(() => {
        const syncStoredTokens = () => {
            setAuthData({
                customer: getSafeToken('customer'),
                seller: getSafeToken('seller'),
                admin: getSafeToken('admin'),
                delivery: getSafeToken('delivery'),
            });
        };

        window.addEventListener('focus', syncStoredTokens);
        window.addEventListener('storage', syncStoredTokens);
        document.addEventListener('visibilitychange', syncStoredTokens);

        return () => {
            window.removeEventListener('focus', syncStoredTokens);
            window.removeEventListener('storage', syncStoredTokens);
            document.removeEventListener('visibilitychange', syncStoredTokens);
        };
    }, []);

    // Register FCM token after login (non-blocking).
    useEffect(() => {
        if (!token) return;
        let cancelled = false;
        let cleanupDeferredRegistration = null;

        // Fire-and-forget; never block auth/profile load.
        setTimeout(() => {
            import('@core/firebase/pushClient')
                .then(async ({
                    ensureFcmTokenRegistered,
                    hasRegisteredFcmToken,
                    startForegroundPushListener,
                    scheduleFcmRegistrationOnUserGesture
                }) => {
                    if (cancelled) return;
                    await startForegroundPushListener();
                    if (hasRegisteredFcmToken(currentRole)) return;

                    const permission = typeof Notification !== 'undefined' ? Notification.permission : 'default';
                    // Inside the Android/iOS app the token comes from the
                    // native layer, which needs no browser permission or tap.
                    // Waiting for a tap meant a seller/rider who opened the
                    // app and put the phone down was never registered, so
                    // pushes did not reach them while the app was closed.
                    if (permission === 'granted' || window.Flutter) {
                        try {
                            await ensureFcmTokenRegistered({
                                role: currentRole,
                                platform: 'web'
                            });
                            return;
                        } catch (error) {
                            if (!window.Flutter || cancelled) throw error;
                            // Native layer not ready yet: try again on the next tap.
                            console.warn('[push] Native registration failed, retrying on next tap:', error?.message || error);
                        }
                    }

                    cleanupDeferredRegistration = scheduleFcmRegistrationOnUserGesture({
                        role: currentRole,
                        platform: 'web',
                        onError: (error) => {
                            console.warn('[push] Deferred registration failed:', error?.message || error);
                        },
                    });
                })
                .catch((error) => {
                    // Permission denied / unsupported / any error: user can retry later from push-enabled actions.
                    console.warn('[push] Auto-registration skipped:', error?.message || error);
                });
        }, 0);

        // The app (especially the installed rider/seller app) can stay open
        // for days. Each time it comes back to the screen, re-send the push
        // token if the last registration is older than 30 min, so a token the
        // phone rotated — or the server switched off — starts working again.
        const refreshOnResume = () => {
            if (document.visibilityState !== 'visible' || cancelled) return;
            import('@core/firebase/pushClient')
                .then(async ({ ensureFcmTokenRegistered, hasRegisteredFcmToken }) => {
                    if (cancelled || hasRegisteredFcmToken(currentRole)) return;
                    const permission = typeof Notification !== 'undefined' ? Notification.permission : 'default';
                    if (permission !== 'granted' && !window.Flutter) return;
                    await ensureFcmTokenRegistered({ role: currentRole, platform: 'web' });
                })
                .catch((error) => {
                    console.warn('[push] Refresh on resume skipped:', error?.message || error);
                });
        };
        document.addEventListener('visibilitychange', refreshOnResume);

        return () => {
            cancelled = true;
            document.removeEventListener('visibilitychange', refreshOnResume);
            if (typeof cleanupDeferredRegistration === 'function') {
                cleanupDeferredRegistration();
            }
        };
    }, [token, currentRole]);

    // Fetch user profile on mount or token change
    useEffect(() => {
        // A slower response for the previous portal (e.g. the seller profile
        // when the tab just switched to the customer app) must not overwrite
        // the current one — it left the customer with no profile, so checkout
        // had no name / phone and kept asking for the address.
        let stale = false;
        let retryTimer = null;
        const fetchProfile = async (attempt = 0) => {
            if (token) {
                try {
                    setIsLoading(true);
                    // Use deduplicated fetch to avoid multiple simultaneous profile calls
                    const endpoint = `/${currentRole}/profile`;
                    const response = await getWithDedupe(endpoint, {}, { ttl: 5000, forceRefresh: attempt > 0 });
                    if (stale) return;
                    setUser(response.data.result);
                    if (currentRole === 'customer') rememberCustomerContact(response.data.result);
                } catch (error) {
                    if (stale) return;
                    console.error('Failed to fetch profile:', error);
                    const status = error?.response?.status;
                    // A temporary failure (network, server busy, rate limit)
                    // left the customer with no name / phone until a reload —
                    // try again a couple of times. A rejected login (401/403)
                    // is not retried.
                    if (status !== 401 && status !== 403 && attempt < 3) {
                        retryTimer = setTimeout(() => {
                            if (!stale) fetchProfile(attempt + 1);
                        }, [2000, 5000, 15000][attempt]);
                    }
                    // Keep the stored login on request failures. Only logout clears it,
                    // or a rider login the server rejects (see checkLogin below).
                    setUser(null);
                } finally {
                    if (!stale) {
                        setUserRole(currentRole);
                        setIsLoading(false);
                    }
                }
            } else {
                setUser(null);
                setUserRole(currentRole);
                setIsLoading(false);
            }
        };

        fetchProfile();
        return () => {
            stale = true;
            if (retryTimer) clearTimeout(retryTimer);
        };
    }, [token, currentRole]);

    // The server no longer accepts this rider's login (expired, or saved by
    // another server). Without this the rider stayed on a dashboard where every
    // request failed, could not go online and got no orders or explanation.
    useEffect(() => {
        if (currentRole !== 'delivery' || !token) return undefined;
        const storageKey = ROLE_STORAGE_KEYS.delivery;
        let stopped = false;
        let checking = false;
        const checkLogin = async () => {
            if (checking) return;
            checking = true;
            try {
                // One failed request may have used an older login: ask again
                // with this one before ending it.
                await axiosInstance.get('/delivery/profile');
            } catch (error) {
                const saved = getStoredAuthToken(storageKey);
                const isThisLogin = !saved || saved === token;
                if (!stopped && error?.response?.status === 401 && isThisLogin) {
                    removeAuthToken(storageKey);
                    setUser(null);
                    setAuthData((prev) => ({ ...prev, delivery: null }));
                    toast.error('Your login has expired. Please log in again.', { id: 'login-expired' });
                }
            } finally {
                checking = false;
            }
        };
        window.addEventListener(LOGIN_REJECTED_EVENT, checkLogin);
        return () => {
            stopped = true;
            window.removeEventListener(LOGIN_REJECTED_EVENT, checkLogin);
        };
    }, [token, currentRole]);

    const login = (userData) => {
        const role = userData.role?.toLowerCase() || 'customer';
        const storageKey = ROLE_STORAGE_KEYS[role];

        if (storageKey && userData.token) {
            // Persist only the raw JWT string; everything else lives in memory
            // until the next profile fetch.
            saveAuthToken(storageKey, userData.token);

            // Guard against state leaking from a previous account on the same
            // browser (e.g. abandoned guest cart, leftover recent searches).
            // Backend cart will replace it as soon as fetchCart resolves.
            rawRemove(STORAGE_KEYS.CART);
            rawRemove(STORAGE_KEYS.WISHLIST);

            setAuthData(prev => ({ ...prev, [role]: userData.token }));
            setUser(userData); // Set full data initially
            setUserRole(role);
            if (role === 'customer') rememberCustomerContact(userData);
        } else {
            console.error('Invalid role or missing token for login:', role);
        }
    };

    const logout = async () => {
        const storageKey = ROLE_STORAGE_KEYS[currentRole];
        const previousUserId = user?._id || user?.id || '';

        // A logged-out rider must not be offered new orders. Runs together with
        // the push removal below, so that one is not held up by a slow network.
        const goOffline = currentRole === 'delivery' && token
            ? axiosInstance
                .put('/delivery/profile', { isOnline: false }, { timeout: 6000 })
                .catch((error) => console.warn('Failed to go offline during logout:', error))
            : null;

        // Stop push notifications (and the order ringtone) to this phone.
        try {
            const { removeStoredFcmToken } = await import('@core/firebase/pushClient');
            await removeStoredFcmToken({ role: currentRole });
        } catch (error) {
            console.warn('Failed to remove push token during logout:', error);
        }
        await goOffline;

        if (storageKey) {
            removeAuthToken(storageKey);
        }

        // Remove the legacy shared token only when it belongs to the current role session.
        if (token && rawGet(LEGACY_TOKEN_KEY) === token) {
            rawRemove(LEGACY_TOKEN_KEY);
        }

        // Centralized sensitive-data cleanup: push tokens, recipient PII,
        // recent searches, support-unread counts, guest cart/wishlist and (for
        // delivery role) the rider's last-known GPS.
        clearOnLogout({
            role: currentRole,
            userId: previousUserId,
        });

        setAuthData((prev) => ({
            ...prev,
            [currentRole]: null,
        }));

        // Clear the current user profile from memory
        setUser(null);

        // Final fallback: redirect based on current path if needed
        // (ProtectedRoute usually handles this, but explicit navigation is safer for some UI edge cases)
        const path = window.location.pathname;
        if (path.startsWith('/admin')) window.location.href = '/admin/auth';
        else if (path.startsWith('/seller')) window.location.href = '/seller/auth';
        else if (path.startsWith('/delivery')) window.location.href = '/delivery/auth';
        else window.location.href = '/login';
    };

    const refreshUser = async () => {
        if (token) {
            try {
                const endpoint = `/${currentRole}/profile`;
                const response = await axiosInstance.get(endpoint);
                setUser(response.data.result);
                return response.data.result;
            } catch (error) {
                console.error('Failed to refresh profile:', error);
            }
        }
    };

    // Merge fresh profile fields (e.g. after "Edit Profile") into the signed-in
    // user without touching tokens, cart or wishlist the way login() does.
    const updateUser = (partial) => {
        if (!partial || typeof partial !== 'object') return;
        setUser((prev) => {
            const next = { ...(prev || {}), ...partial };
            if (userRole === 'customer' || currentRole === 'customer') rememberCustomerContact(next);
            return next;
        });
    };

    const profileForOtherRole = Boolean(token) && userRole !== currentRole;
    const value = useMemo(() => ({
        user: profileForOtherRole ? null : user,
        token,
        role: currentRole,
        isAuthenticated,
        isLoading: isLoading || profileForOtherRole,
        authData,
        login,
        logout,
        refreshUser,
        updateUser
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [user, token, currentRole, isAuthenticated, isLoading, authData, profileForOtherRole]);

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};
