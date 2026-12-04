import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@core/context/AuthContext';
import { backToPanelPath } from '@core/hooks/useStayInPanelOnBack';

/**
 * The customer shopping pages (home, categories, products, shops, search,
 * offers) are only shown to a logged-in customer. Anyone else is sent to the
 * login / sign-up screen and brought back to the page they asked for.
 *
 * Checks the CUSTOMER login specifically (not the active portal's), so being
 * logged in as a seller or rider in the same browser does not open these pages.
 */
const CustomerAuthGuard = ({ children }) => {
    const { authData } = useAuth();
    const location = useLocation();

    if (!authData?.customer) {
        // Back button from the seller / rider panel reloaded this page: return
        // to the panel instead of showing a login screen.
        const panelHome = backToPanelPath(authData);
        if (panelHome) return <Navigate to={panelHome} replace />;
        // Otherwise always the CUSTOMER login — a seller or rider login saved
        // in the same browser must never take over the customer app when it
        // is opened, typed or reloaded.
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    return children ? <>{children}</> : <Outlet />;
};

export default CustomerAuthGuard;
