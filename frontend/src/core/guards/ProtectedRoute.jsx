import React, { useLayoutEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '@core/context/AuthContext';
import { setActiveRole, ROLES } from '@core/auth/activeRoleStore';

const roleForPath = (pathname) => {
    if (pathname.startsWith('/seller')) return ROLES.SELLER;
    if (pathname.startsWith('/admin')) return ROLES.ADMIN;
    if (pathname.startsWith('/delivery')) return ROLES.DELIVERY;
    return ROLES.CUSTOMER;
};

const Spinner = () => (
    <div className="flex h-screen w-full items-center justify-center">
        <div className="h-12 w-12 animate-spin rounded-full border-4 border-primary-500 border-t-transparent"></div>
    </div>
);

const ProtectedRoute = ({ children }) => {
    const { isLoading, user, role, authData } = useAuth();
    const location = useLocation();

    // The portal is decided by the page address, not by whichever portal was
    // active last. Previously, entering the seller panel (e.g. with the Back
    // button) was judged with the customer login for a moment, and the seller
    // was sent to the login screen although still logged in.
    const pathRole = roleForPath(location.pathname);
    useLayoutEffect(() => {
        setActiveRole(pathRole);
    }, [pathRole]);

    // Portal still switching, or its profile still loading: wait.
    if (role !== pathRole || isLoading) {
        return <Spinner />;
    }

    const isAuthenticated = Boolean(authData?.[pathRole]);

    if (!isAuthenticated) {
        if (location.pathname.startsWith('/admin')) {
            return <Navigate to="/admin/auth" state={{ from: location }} replace />;
        }
        if (location.pathname.startsWith('/seller')) {
            return <Navigate to="/seller/auth" state={{ from: location }} replace />;
        }
        if (location.pathname.startsWith('/delivery')) {
            return <Navigate to="/delivery/auth" state={{ from: location }} replace />;
        }
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    if (location.pathname.startsWith('/seller')) {
        const applicationStatus =
            user?.applicationStatus || (user?.isVerified ? 'approved' : 'pending');
        // Approval only: `isActive` is the seller's shop Active/Inactive switch.
        const isApprovedSeller =
            Boolean(user) &&
            user.isVerified === true &&
            applicationStatus === 'approved';

        if (!isApprovedSeller) {
            return (
                <Navigate
                    to="/seller/pending-approval"
                    state={{
                        approvalRequired: true,
                        applicationStatus,
                        rejectionReason: user?.rejectionReason || '',
                    }}
                    replace
                />
            );
        }
    }

    if (location.pathname.startsWith('/delivery')) {
        const isApprovedDelivery = Boolean(user) && user.isVerified === true;
        if (user && !isApprovedDelivery) {
            return <Navigate to="/delivery/auth" replace />;
        }
    }

    return <>{children}</>;
};

export default ProtectedRoute;
