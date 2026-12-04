import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@core/context/AuthContext';

// Per-tab note of the panel (seller / rider) that was last open in this tab.
const LAST_PANEL_KEY = 'athreya:lastPanel';
// Only the first screen of a page load is checked (see backToPanelPath).
let initialLoadChecked = false;

// Customer pages anyone may open without a customer login.
const PUBLIC_CUSTOMER_PATHS = ['/terms', '/privacy', '/about', '/support', '/payment-status'];

/**
 * Seller / rider panel: if the BACK button would leave the panel for a
 * customer page that can only show the customer login (nobody is logged in
 * as a customer in this browser), stay on the panel's home instead. Landing
 * on a login screen looked like the seller had been logged out.
 *
 * Only Back/Forward presses made while the panel is open are affected.
 * Opening, reloading or typing any customer address is never redirected,
 * so a saved seller login can't take over the customer app.
 */
// The panel currently (or, for a moment, just) on screen, and the single
// window Back listener. The listener lives at module level because the
// router's own Back handler runs first and unmounts the panel, which would
// remove a listener owned by the panel before it ever ran.
let activePanel = null;
let listenerAdded = false;

function onPanelPopState() {
    const panel = activePanel;
    if (!panel) return;
    // Panel left by a normal in-app move earlier: not a Back from the panel.
    if (panel.leftAt && performance.now() - panel.leftAt > 250) return;
    const dest = window.location.pathname;
    if (dest.startsWith(panel.prefix)) return;
    if (panel.hasCustomerLogin) return;
    if (PUBLIC_CUSTOMER_PATHS.some((p) => dest === p || dest.startsWith(`${p}/`))) return;
    // Other portals' pages (admin / another panel) have their own login.
    if (/^\/(admin|seller|delivery)(\/|$)/.test(dest)) return;
    activePanel = null;
    // Let the router finish its own Back handling first.
    setTimeout(() => panel.navigate(panel.home, { replace: true }), 0);
}

export default function useStayInPanelOnBack(panelPrefix, panelHome) {
    const navigate = useNavigate();
    const { authData } = useAuth();
    const hasCustomerLogin = Boolean(authData?.customer);

    // Remember (for this tab) that this panel was open — used when the Back
    // button reloads the previous, customer page from scratch.
    useEffect(() => {
        try {
            sessionStorage.setItem(LAST_PANEL_KEY, JSON.stringify({ prefix: panelPrefix, home: panelHome }));
        } catch { /* storage blocked: Back fallback just won't apply */ }
    }, [panelPrefix, panelHome]);

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const panel = { prefix: panelPrefix, home: panelHome, hasCustomerLogin, navigate, leftAt: 0 };
        activePanel = panel;
        if (!listenerAdded) {
            window.addEventListener('popstate', onPanelPopState);
            listenerAdded = true;
        }
        return () => {
            // Not cleared at once: the Back press that unmounts the panel
            // still has to see it (see onPanelPopState).
            if (activePanel === panel) panel.leftAt = performance.now();
        };
    }, [panelPrefix, panelHome, hasCustomerLogin, navigate]);
}

/**
 * For the customer login / guarded pages, on the FIRST screen of a page load:
 * when this page was opened with the browser's Back button (not a normal open
 * or reload), straight after a seller / rider panel in this same tab, and no
 * customer is logged in, return the panel's home to go back to. Else null.
 */
export function backToPanelPath(authData) {
    if (initialLoadChecked) return null;
    initialLoadChecked = true;
    if (typeof window === 'undefined' || authData?.customer) return null;
    let navType = '';
    try {
        navType = performance.getEntriesByType('navigation')[0]?.type || '';
    } catch { /* old browser */ }
    if (navType !== 'back_forward') return null;
    let last = null;
    try {
        last = JSON.parse(sessionStorage.getItem(LAST_PANEL_KEY) || 'null');
    } catch { /* ignore */ }
    if (!last?.home) return null;
    const role = last.prefix === '/seller' ? 'seller' : last.prefix === '/delivery' ? 'delivery' : null;
    if (!role || !authData?.[role]) return null;
    return last.home;
}
