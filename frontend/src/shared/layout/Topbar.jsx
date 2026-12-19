import React from 'react';
import { useAuth } from '@core/context/AuthContext';
import {
    HiOutlineLogout,
    HiOutlineUserCircle,
    HiOutlineBell,
    HiOutlineSearch,
    HiOutlineMenu,
    HiOutlineTranslate
} from 'react-icons/hi';
import { useNavigate, useLocation } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { sellerApi } from '@/modules/seller/services/sellerApi';
import { adminApi } from '@/modules/admin/services/adminApi';
import { AnimatePresence } from 'framer-motion';
import NotificationPopup from './NotificationPopup';
import { toast } from 'sonner';

import { useSettings } from '@core/context/SettingsContext';
import { useLanguage } from '@core/context/LanguageContext';
import { LANGUAGES } from '@core/i18n/dictionary';
import LanguagePicker from '@shared/components/LanguagePicker';
import { onNotificationNew } from '@core/services/orderSocket';

const Topbar = ({ onMenuClick }) => {
    const { user, logout, role, token } = useAuth();
    const { settings } = useSettings();
    const { language } = useLanguage();
    const navigate = useNavigate();
    const location = useLocation();

    const appName = settings?.appName || 'App';
    const logoUrl = settings?.logoUrl || '';

    const [searchQuery, setSearchQuery] = React.useState('');
    const [notifications, setNotifications] = React.useState([]);
    const [unreadCount, setUnreadCount] = React.useState(0);
    const [showNotifications, setShowNotifications] = React.useState(false);
    const notificationRef = React.useRef(null);
    const [isShopOpen, setIsShopOpen] = React.useState(false);
    const [isShopOpenLoading, setIsShopOpenLoading] = React.useState(true);
    // Admin's "Active" switch: customers see the shop only when this is on
    // AND the seller is Online.
    const [isAdminActive, setIsAdminActive] = React.useState(true);

    const isSeller = location.pathname.startsWith('/seller');
    const isAdmin = location.pathname.startsWith('/admin');

    const handleSearchSubmit = (e) => {
        e?.preventDefault();
        const q = (searchQuery || '').trim();
        if (!q) return;
        if (isSeller) {
            navigate(`/seller/products?q=${encodeURIComponent(q)}`);
        }
    };

    // Stable refs so the socket / visibility listeners don't need to
    // re-bind whenever React re-renders the topbar for unrelated reasons.
    const isSellerRef = React.useRef(isSeller);
    const isAdminRef = React.useRef(isAdmin);
    React.useEffect(() => { isSellerRef.current = isSeller; }, [isSeller]);
    React.useEffect(() => { isAdminRef.current = isAdmin; }, [isAdmin]);

    const fetchNotifications = React.useCallback(async () => {
        try {
            const sellerMode = isSellerRef.current;
            const adminMode = isAdminRef.current;
            if (!sellerMode && !adminMode) return;
            const response = sellerMode
                ? await sellerApi.getNotifications()
                : await adminApi.getNotifications();
            if (response.data.success) {
                setNotifications(response.data.result.notifications);
                setUnreadCount(response.data.result.unreadCount);
            }
        } catch (error) {
            console.error("Notif Fetch Error:", error);
        }
    }, []);

    React.useEffect(() => {
        if (isSeller) {
            sellerApi.getProfile().then(res => {
                if (res.data?.success && res.data?.result) {
                    // Online = the seller has not switched the shop Offline
                    // (opening hours still apply on top of this).
                    setIsShopOpen(res.data.result.manuallyClosed !== true);
                    setIsAdminActive(res.data.result.isActive === true);
                }
            }).finally(() => setIsShopOpenLoading(false));
        }
    }, [isSeller]);

    // The Profile page's switch changes the same setting — stay in step.
    React.useEffect(() => {
        if (!isSeller) return undefined;
        const onChanged = (e) => {
            if (typeof e?.detail?.online === 'boolean') setIsShopOpen(e.detail.online);
        };
        window.addEventListener('seller:online-changed', onChanged);
        return () => window.removeEventListener('seller:online-changed', onChanged);
    }, [isSeller]);

    const handleToggleShopStatus = async () => {
        const newState = !isShopOpen;
        setIsShopOpen(newState);
        try {
            await sellerApi.updateProfile({ isOpen: newState });
            window.dispatchEvent(new CustomEvent('seller:online-changed', { detail: { online: newState } }));
            if (!newState) toast.success('Shop is now Offline — hidden from customers');
            else if (!isAdminActive) toast.warning('Shop is Online, but admin has not activated it yet — customers cannot see it until then.');
            else toast.success('Shop is now Online — visible to customers');
        } catch (error) {
            setIsShopOpen(!newState); // revert
            toast.error("Failed to update shop status");
        }
    };

    // Event-driven refresh: subscribe to `notification:new` for the
    // current admin/seller and refetch on any in-app delta. The 60s
    // poll below is now a degraded safety net for environments where
    // the socket can't connect (CSP, proxy, etc.) — primary path is
    // the socket. Tab focus also triggers an immediate refresh so a
    // user returning to a backgrounded tab sees a fresh badge.
    React.useEffect(() => {
        if (!isSeller && !isAdmin) return undefined;
        fetchNotifications();

        const getToken = () => token;
        let scheduled = null;
        const refresh = () => {
            if (scheduled) return;
            // Debounce: bursts of notifications (e.g. bulk order accept)
            // shouldn't trigger N concurrent refetches.
            scheduled = setTimeout(() => {
                scheduled = null;
                fetchNotifications();
            }, 200);
        };

        const offNotification = token ? onNotificationNew(getToken, refresh) : null;

        // Degraded fallback: 60s poll. The socket is the primary
        // path, this just covers offline-recovery / dropped connections.
        const FALLBACK_POLL_MS = 60_000;
        const poll = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                return;
            }
            fetchNotifications();
        }, FALLBACK_POLL_MS);

        const onVisibility = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                fetchNotifications();
            }
        };
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisibility);
        }

        return () => {
            if (scheduled) clearTimeout(scheduled);
            clearInterval(poll);
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onVisibility);
            }
            if (typeof offNotification === 'function') offNotification();
        };
    }, [isSeller, isAdmin, token, fetchNotifications]);

    // Handle Click Outside
    React.useEffect(() => {
        const handleClickOutside = (event) => {
            if (notificationRef.current && !notificationRef.current.contains(event.target)) {
                setShowNotifications(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const handleMarkAsRead = async (id) => {
        try {
            if (!id) return;
            if (isSeller) await sellerApi.markNotificationRead(id);
            if (isAdmin) await adminApi.markNotificationRead(id);
            fetchNotifications();
        } catch (error) {
            toast.error("Failed to mark as read");
        }
    };

    const handleMarkAllAsRead = async () => {
        try {
            if (isSeller) await sellerApi.markAllNotificationsRead();
            if (isAdmin) await adminApi.markAllNotificationsRead();
            fetchNotifications();
            toast.success("All caught up!");
        } catch (error) {
            toast.error("Failed to mark all as read");
        }
    };

    const handleNotificationClick = (notification) => {
        const id = notification?._id || notification?.id;
        if (id && !notification?.isRead) handleMarkAsRead(id);
        setShowNotifications(false);
        const link = String(notification?.data?.link || "").trim();
        if (link.startsWith("/")) navigate(link);
    };

    const handleLogout = () => {
        logout();
    };

    return (
        <header className={cn(
            "bg-white/70 backdrop-blur-xl border-b border-gray-100/50 flex items-center justify-between shadow-[0_4px_30px_rgba(0,0,0,0.02)] transition-all duration-300",
            (role === 'admin' || role === 'seller')
                ? "fixed top-0 left-0 right-0 z-[200] h-14 px-4 md:sticky md:top-0 md:h-16 md:px-6"
                : "fixed top-0 left-72 right-0 h-16 px-6 z-40"
        )}>
            <div className="flex items-center shrink-0 md:shrink md:flex-1 md:mr-4 md:overflow-hidden">
                <button
                    onClick={onMenuClick}
                    aria-label="Open menu"
                    className="p-2.5 mr-3 shrink-0 bg-gray-100/80 hover:bg-white rounded-xl text-gray-600 hover:text-primary transition-all duration-300 md:hidden border border-transparent hover:border-primary/20 shadow-sm"
                >
                    <HiOutlineMenu className="h-5 w-5" />
                </button>

                {/* Mobile Logo */}
                <div className="hidden min-[360px]:flex items-center space-x-2 md:hidden">
                    {logoUrl ? (
                        <div className="h-8 w-8 rounded-lg overflow-hidden shadow-md shadow-primary/10 border border-gray-100">
                            <img 
                              src={logoUrl} 
                              alt={appName} 
                              className="h-full w-full object-contain" 
                            />
                        </div>
                    ) : (
                        <div className="h-8 w-8 rounded-lg bg-primary flex items-center justify-center text-white font-black text-sm shadow-md">
                            {appName.charAt(0)}
                        </div>
                    )}
                </div>

                <form onSubmit={handleSearchSubmit} className="relative w-full md:w-[400px] group hidden md:block">
                    <HiOutlineSearch className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 group-focus-within:text-primary transition-all duration-300" />
                    <input
                        type="text"
                        placeholder={isSeller ? "Search products by name or SKU..." : "Search anything..."}
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && handleSearchSubmit()}
                        className="w-full pl-10 pr-4 py-2 bg-gray-100/50 border border-transparent rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-primary/10 focus:border-primary/20 transition-all duration-500 outline-none"
                    />
                </form>
            </div>

            <div className="flex items-center min-w-0 space-x-1.5 sm:space-x-4">
                {isSeller && !isShopOpenLoading && (
                    <div className="flex shrink-0 flex-col-reverse sm:flex-row items-center gap-0.5 sm:gap-2 sm:mr-2 sm:bg-white sm:px-3 sm:py-1.5 sm:rounded-full sm:shadow-sm sm:border sm:border-gray-100">
                        <span className={cn("hidden sm:block h-2.5 w-2.5 rounded-full", isShopOpen ? "bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.6)] animate-pulse" : "bg-gray-300")}></span>
                        <span
                            className="text-[10px] leading-none sm:text-xs font-bold text-gray-700"
                            title={!isAdminActive ? "Admin has not activated your shop yet, so customers can't see it." : undefined}
                        >
                            {isShopOpen ? 'Online' : 'Offline'}
                            {isShopOpen && !isAdminActive && <span className="hidden sm:inline"> · not active</span>}
                        </span>
                        <button 
                            onClick={handleToggleShopStatus}
                            aria-label="Shop Online / Offline"
                            className={cn("relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-1", isShopOpen ? "bg-green-500" : "bg-gray-300")}
                        >
                            <span className={cn("inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform", isShopOpen ? "translate-x-4.5" : "translate-x-1")} />
                        </button>
                    </div>
                )}
                <LanguagePicker
                    renderTrigger={({ toggle, open }) => (
                        <button
                            onClick={toggle}
                            title="Change language"
                            className={cn(
                                "p-2 rounded-xl transition-all duration-300 flex items-center gap-1.5",
                                open || language !== "en"
                                    ? "bg-primary/10 text-primary"
                                    : "hover:bg-primary/5 text-gray-500 hover:text-primary"
                            )}
                        >
                            <HiOutlineTranslate className="h-5 w-5" />
                            <span className="text-[10px] font-black hidden sm:inline">
                                {LANGUAGES.find((l) => l.code === language)?.code.toUpperCase() || 'EN'}
                            </span>
                        </button>
                    )}
                />
                <div className="relative" ref={notificationRef}>
                    <button
                        onClick={() => setShowNotifications(!showNotifications)}
                        className={cn(
                            "p-2 hover:bg-primary/5 text-gray-500 hover:text-primary rounded-xl transition-all duration-300 relative group",
                            showNotifications && "bg-primary/5 text-primary"
                        )}
                    >
                        <HiOutlineBell className="h-5 w-5" />
                        {unreadCount > 0 && (
                            <span className="absolute top-2 right-2 h-2 w-2 bg-rose-500 rounded-full ring-2 ring-white shadow-sm"></span>
                        )}
                    </button>

                    <AnimatePresence>
                        {showNotifications && (
                            <NotificationPopup
                                notifications={notifications}
                                onMarkAsRead={handleMarkAsRead}
                                onMarkAllAsRead={handleMarkAllAsRead}
                                onNotificationClick={handleNotificationClick}
                                onClose={() => setShowNotifications(false)}
                            />
                        )}
                    </AnimatePresence>
                </div>

                <div className="hidden sm:block h-8 w-px bg-gray-100 mx-1"></div>
                <button
                    onClick={() => {
                        if (location.pathname.startsWith('/admin')) {
                            navigate('/admin/profile');
                        } else if (location.pathname.startsWith('/seller')) {
                            navigate('/seller/profile');
                        } else if (location.pathname.startsWith('/delivery')) {
                            navigate('/delivery/profile');
                        } else {
                            navigate('/profile');
                        }
                    }}
                    className="flex items-center min-w-0 space-x-2.5 p-1 sm:pr-3 hover:bg-gray-50 rounded-xl transition-all duration-300 group ring-1 ring-transparent hover:ring-gray-100 shadow-sm hover:shadow-md"
                >
                    <div className="h-8 w-8 shrink-0 rounded-lg bg-primary flex items-center justify-center text-white font-bold text-xs shadow-md group-hover:scale-105 transition-transform">
                        {user?.name?.[0] || 'A'}
                    </div>
                    <div className="hidden sm:block min-w-0 text-left">
                        <p className="max-w-40 truncate text-xs font-bold text-gray-900 leading-tight">{user?.name || 'Demo User'}</p>
                        <p className="text-[9px] text-gray-400 font-bold uppercase tracking-wider">{user?.role || 'Member'}</p>
                    </div>
                </button>
                <button
                    onClick={handleLogout}
                    aria-label="Sign out"
                    className="flex shrink-0 items-center space-x-1.5 px-3 py-2 text-rose-600 hover:bg-rose-50 rounded-xl transition-all duration-300 font-bold text-xs shadow-sm hover:shadow-rose-100/50"
                >
                    <HiOutlineLogout className="h-4 w-4" />
                    <span className="hidden lg:block">Sign Out</span>
                </button>
            </div>
        </header>
    );
};

export default Topbar;

