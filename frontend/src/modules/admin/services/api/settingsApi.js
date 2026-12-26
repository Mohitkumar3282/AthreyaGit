import axiosInstance from '@core/api/axios';

/**
 * Admin platform / delivery / centralized settings endpoints.
 * Per-domain split (P4.5).
 */
export const adminSettingsApi = {
    getPlatformSettings: () => axiosInstance.get('/admin/settings/platform'),
    updatePlatformSettings: (data) =>
        axiosInstance.put('/admin/settings/platform', data),

    getDeliveryFinanceSettings: () =>
        axiosInstance.get('/admin/settings/delivery'),
    updateDeliveryFinanceSettings: (data) =>
        axiosInstance.put('/admin/settings/delivery', data),

    // Athreya Coins — read-only views over the customer loyalty wallet.
    getCoinWallets: (params) =>
        axiosInstance.get('/admin/coins/wallets', { params }),
    getCoinTransactions: (params) =>
        axiosInstance.get('/admin/coins/transactions', { params }),

    // Centralized settings (public GET, admin GET/PUT)
    getSettings: () => axiosInstance.get('/settings'),
    getAdminSettings: () => axiosInstance.get('/settings/admin'),
    updateSettings: (data) => axiosInstance.put('/settings', data),
    uploadSettingsImage: (formData, type = 'logo') =>
        axiosInstance.post(`/settings/upload?type=${type}`, formData),

    // Forward geocode (address/pincode -> lat/lng) — used to resolve a
    // service area's center point so its "max range" radius has something
    // to measure distance from.
    geocodeAddress: (address) =>
        axiosInstance.get('/maps/geocode', { params: { address } }),
};

export default adminSettingsApi;
