import React, { lazy, useMemo, useLayoutEffect, Suspense } from 'react';
import { createBrowserRouter, RouterProvider, Outlet, Navigate } from 'react-router-dom';
import ProtectedRoute from '../guards/ProtectedRoute';
import CustomerAuthGuard from '../guards/CustomerAuthGuard';
import RoleGuard from '../guards/RoleGuard';
import { UserRole } from '../constants/roles';
import RootErrorBoundary from '../../shared/components/RootErrorBoundary';
import Loader from '../../shared/components/ui/Loader';
import { setActiveRole, ROLES } from '../auth/activeRoleStore';

// Providers for Customer Module
import { WishlistProvider } from '../../modules/customer/context/WishlistContext';
import { CartProvider } from '../../modules/customer/context/CartContext';
import { CartAnimationProvider } from '../../modules/customer/context/CartAnimationContext';
import { ProductDetailProvider } from '../../modules/customer/context/ProductDetailContext';
import { LocationProvider } from '../../modules/customer/context/LocationContext';
import ScrollToTop from '../../modules/customer/components/shared/ScrollToTop';
import ServiceAreaGate from '../../modules/customer/components/ServiceAreaGate';

// Public auth pages (lazy-loaded).
//
// These MUST stay lazy. Each one bundles its own Lottie animation JSON — the
// seller Auth screen alone pulls in a 210 KB file — so importing them eagerly
// put ~480 KB of animation data a customer never sees into the entry chunk.
const Auth = lazy(() => import('../../modules/seller/pages/Auth'));
const ApplicationPending = lazy(() => import('../../modules/seller/pages/ApplicationPending'));
const AdminAuth = lazy(() => import('../../modules/admin/pages/AdminAuth'));
const DeliveryAuth = lazy(() => import('../../modules/delivery/pages/DeliveryAuth'));
const CustomerAuth = lazy(() => import('../../modules/customer/pages/CustomerAuth'));

// Customer Pages (lazy-loaded)
const Home = lazy(() => import('../../modules/customer/pages/Home'));
const CategoriesPage = lazy(() => import('../../modules/customer/pages/CategoriesPage'));
const CategoryProductsPage = lazy(() => import('../../modules/customer/pages/CategoryProductsPage'));
const WishlistPage = lazy(() => import('../../modules/customer/pages/WishlistPage'));
const OffersPage = lazy(() => import('../../modules/customer/pages/OffersPage'));
const ShopByStorePage = lazy(() => import('../../modules/customer/pages/ShopByStorePage'));
const ProfilePage = lazy(() => import('../../modules/customer/pages/ProfilePage'));
const OrdersPage = lazy(() => import('../../modules/customer/pages/OrdersPage'));
const OrderTransactionsPage = lazy(() => import('../../modules/customer/pages/OrderTransactionsPage'));
const AddressesPage = lazy(() => import('../../modules/customer/pages/AddressesPage'));
const SettingsPage = lazy(() => import('../../modules/customer/pages/SettingsPage'));
const SupportPage = lazy(() => import('../../modules/customer/pages/SupportPage'));
const ChatPage = lazy(() => import('../../modules/customer/pages/ChatPage'));
const TermsPage = lazy(() => import('../../modules/customer/pages/TermsPage'));
const PrivacyPage = lazy(() => import('../../modules/customer/pages/PrivacyPage'));
const AboutPage = lazy(() => import('../../modules/customer/pages/AboutPage'));
const EditProfilePage = lazy(() => import('../../modules/customer/pages/EditProfilePage'));
const OrderDetailPage = lazy(() => import('../../modules/customer/pages/OrderDetailPage'));
const ProductDetailPage = lazy(() => import('../../modules/customer/pages/ProductDetailPage'));
const CheckoutPage = lazy(() => import('../../modules/customer/pages/CheckoutPage'));
const PaymentStatusPage = lazy(() => import('../../modules/customer/pages/PaymentStatusPage'));
const WalletPage = lazy(() => import('../../modules/customer/pages/WalletPage'));
const SearchPage = lazy(() => import('../../modules/customer/pages/SearchPage'));
const ShopDetails = lazy(() => import('../../modules/customer/pages/ShopDetails'));
const PickupDelivery = lazy(() => import('../../modules/customer/pages/PickupDelivery'));
const ShopsPage = lazy(() => import('../../modules/customer/pages/ShopsPage'));

// Lazy load heavy modules
const SellerModule = lazy(() => import('../../modules/seller/routes/index'));
const AdminModule = lazy(() => import('../../modules/admin/routes/index'));
const DeliveryModule = lazy(() => import('../../modules/delivery/routes/index'));

import CustomerLayout from '../../modules/customer/components/layout/CustomerLayout';

const CustomerLayoutWrapper = () => {
    // Layout effect: runs before the pages' own effects, so their first API
    // calls already go out with the customer login (a plain effect ran after
    // them, and right after the seller / rider panel they used that token).
    useLayoutEffect(() => {
        setActiveRole(ROLES.CUSTOMER);
    }, []);

    return (
        <LocationProvider>
            <WishlistProvider>
                <CartProvider>
                    <CartAnimationProvider>
                        <ProductDetailProvider>
                            <CustomerLayout>
                                <ServiceAreaGate>
                                    <Suspense fallback={<div className="flex h-screen items-center justify-center font-outfit">Loading...</div>}>
                                        <Outlet />
                                    </Suspense>
                                </ServiceAreaGate>
                            </CustomerLayout>
                        </ProductDetailProvider>
                    </CartAnimationProvider>
                </CartProvider>
            </WishlistProvider>
        </LocationProvider>
    );
};

const AppRouter = () => {
    const router = useMemo(() => createBrowserRouter([
        {
            path: '/',
            // Suspense boundary for the lazy auth pages and role modules below,
            // so a chunk fetch shows the loader instead of blanking the tree.
            element: (
                <>
                    <ScrollToTop />
                    <Suspense fallback={<Loader fullScreen />}>
                        <Outlet />
                    </Suspense>
                </>
            ),
            errorElement: <RootErrorBoundary />,
            children: [
                {
                    path: 'login',
                    element: <CustomerAuth />,
                },
                {
                    path: 'signup',
                    element: <CustomerAuth />,
                },
                {
                    path: 'seller/auth',
                    element: <Auth />,
                },
                {
                    path: 'seller/pending-approval',
                    element: <ApplicationPending />,
                },
                {
                    path: 'admin/auth',
                    element: <AdminAuth />,
                },
                {
                    path: 'delivery/auth',
                    element: <DeliveryAuth />,
                },
                {
                    path: 'seller/*',
                    element: (
                        <ProtectedRoute>
                            <RoleGuard allowedRoles={[UserRole.SELLER]}>
                                <SellerModule />
                            </RoleGuard>
                        </ProtectedRoute>
                    ),
                },
                {
                    path: 'admin/*',
                    element: (
                        <ProtectedRoute>
                            <RoleGuard allowedRoles={[UserRole.ADMIN]}>
                                <AdminModule />
                            </RoleGuard>
                        </ProtectedRoute>
                    ),
                },
                {
                    path: 'delivery/*',
                    element: (
                        <ProtectedRoute>
                            <RoleGuard allowedRoles={[UserRole.DELIVERY]}>
                                <DeliveryModule />
                            </RoleGuard>
                        </ProtectedRoute>
                    ),
                },
                {
                    path: 'unauthorized',
                    element: <div className="flex h-screen items-center justify-center font-outfit">Unauthorized Access</div>,
                },
                {
                    element: <CustomerLayoutWrapper />,
                    children: [
                        // Shopping pages: visible only after the customer logs in
                        // or signs up (they are sent to /login, then back here).
                        { index: true, element: <CustomerAuthGuard><Home /></CustomerAuthGuard> },
                        { path: 'categories', element: <CustomerAuthGuard><CategoriesPage /></CustomerAuthGuard> },
                        { path: 'category/:categoryName', element: <CustomerAuthGuard><CategoryProductsPage /></CustomerAuthGuard> },
                        { path: 'product/:id', element: <CustomerAuthGuard><ProductDetailPage /></CustomerAuthGuard> },
                        // Legal / info pages stay public (app stores and payment
                        // gateways require them to be reachable without login).
                        { path: 'terms', element: <TermsPage /> },
                        { path: 'privacy', element: <PrivacyPage /> },
                        { path: 'about', element: <AboutPage /> },
                        { path: 'offers', element: <CustomerAuthGuard><OffersPage /></CustomerAuthGuard> },
                        { path: 'shop-by-store', element: <CustomerAuthGuard><ShopByStorePage /></CustomerAuthGuard> },
                        { path: 'wishlist', element: <ProtectedRoute><WishlistPage /></ProtectedRoute> },
                        { path: 'orders', element: <ProtectedRoute><OrdersPage /></ProtectedRoute> },
                        { path: 'orders/:orderId', element: <ProtectedRoute><OrderDetailPage /></ProtectedRoute> },
                        { path: 'transactions', element: <ProtectedRoute><OrderTransactionsPage /></ProtectedRoute> },
                        { path: 'addresses', element: <ProtectedRoute><AddressesPage /></ProtectedRoute> },
                        { path: 'settings', element: <ProtectedRoute><SettingsPage /></ProtectedRoute> },
                        { path: 'support', element: <SupportPage /> },
                        { path: 'chat', element: <ProtectedRoute><ChatPage /></ProtectedRoute> },
                        { path: 'checkout', element: <ProtectedRoute><CheckoutPage /></ProtectedRoute> },
                        { path: 'payment-status', element: <PaymentStatusPage /> },
                        { path: 'profile', element: <ProtectedRoute><ProfilePage /></ProtectedRoute> },
                        { path: 'profile/edit', element: <ProtectedRoute><EditProfilePage /></ProtectedRoute> },
                        { path: 'wallet', element: <ProtectedRoute><WalletPage /></ProtectedRoute> },
                        { path: 'search', element: <CustomerAuthGuard><SearchPage /></CustomerAuthGuard> },
                        { path: 'shops', element: <CustomerAuthGuard><ShopsPage /></CustomerAuthGuard> },
                        { path: 'shops/:id', element: <CustomerAuthGuard><ShopDetails /></CustomerAuthGuard> },
                        { path: 'pickup-delivery', element: <ProtectedRoute><PickupDelivery /></ProtectedRoute> },
                    ]
                },
                {
                    path: '*',
                    element: <Navigate to="/" replace />
                }
            ]
        }
    ]), []);

    return <RouterProvider router={router} />;
};

export default AppRouter;
