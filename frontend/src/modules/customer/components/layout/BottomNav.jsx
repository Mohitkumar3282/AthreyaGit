import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { useLanguage } from '@core/context/LanguageContext';
import './BottomNav.css';

const outline = {
    viewBox: '0 0 24 24', width: 27, height: 27, fill: 'none', stroke: 'currentColor',
    strokeWidth: 2.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
};

const HomeIcon = () => (
    <svg viewBox="0 0 24 24" width="30" height="28" fill="currentColor" aria-hidden="true">
        <path d="M11.1 2.3a1.4 1.4 0 0 1 1.8 0l9.4 8.1c.8.7.3 2-.8 2h-1.6v7.8c0 .9-.6 1.5-1.5 1.5h-3.5v-5.5c0-.8-.6-1.4-1.4-1.4h-3c-.8 0-1.4.6-1.4 1.4v5.5H5.6c-.9 0-1.5-.6-1.5-1.5v-7.8H2.5c-1.1 0-1.6-1.3-.8-2z" />
    </svg>
);
const WalletIcon = () => (
    <svg {...outline}>
        <path d="M20.5 8.5V6.2a2.7 2.7 0 0 0-2.7-2.7H5a2.7 2.7 0 0 0-2.7 2.7v11.6A2.7 2.7 0 0 0 5 20.5h12.8a2.7 2.7 0 0 0 2.7-2.7v-1.8M2.6 7.7h15.6" />
        <path d="M21.8 8.7h-4.3a3.5 3.5 0 0 0 0 7h4.3z" />
        <circle cx="17.7" cy="12.2" r=".5" />
    </svg>
);
const CategoryIcon = () => (
    <svg {...outline}>
        {[[3, 3], [14, 3], [3, 14], [14, 14]].map(([x, y]) => (
            <rect key={`${x}-${y}`} x={x} y={y} width="7.2" height="7.2" rx="2" />
        ))}
    </svg>
);
const OrdersIcon = () => (
    <svg {...outline}>
        <path d="M5.6 8h12.8a1.8 1.8 0 0 1 1.8 1.5l1.5 9.3a2 2 0 0 1-2 2.4H4.3a2 2 0 0 1-2-2.4l1.5-9.3A1.8 1.8 0 0 1 5.6 8z" />
        <path d="M8.2 10.5V6.4a3.8 3.8 0 0 1 7.6 0v4.1M9.6 13.6c1.3 1.5 3.5 1.5 4.8 0" />
    </svg>
);
const ProfileIcon = () => (
    <svg {...outline}>
        <circle cx="12" cy="7" r="4.5" />
        <path d="M3.5 21.3c0-3.7 3-6.3 8.5-6.3s8.5 2.6 8.5 6.3z" />
    </svg>
);

const navItems = [
    { key: 'home', label: 'Home', icon: HomeIcon, path: '/' },
    { key: 'wallet', label: 'Wallet', icon: WalletIcon, path: '/wallet' },
    { key: 'category', label: 'Category', icon: CategoryIcon, path: '/categories' },
    { key: 'orders', label: 'Orders', icon: OrdersIcon, path: '/orders' },
    { key: 'profile', label: 'Profile', icon: ProfileIcon, path: '/profile' },
];

const BottomNav = () => {
    const { pathname } = useLocation();
    const { t } = useLanguage();

    return (
        <nav className="cbn md:hidden">
            <div className="cbn-bar">
                {navItems.map(({ key, label, icon: Icon, path }) => {
                    const isActive = pathname === path || (path !== '/' && pathname.startsWith(path));
                    return (
                        <Link
                            key={key}
                            to={path}
                            aria-current={isActive ? 'page' : undefined}
                            className={cn('cbn-item', isActive && 'is-active')}
                        >
                            <Icon />
                            <span className="cbn-label">{t(key, label)}</span>
                        </Link>
                    );
                })}
            </div>
        </nav>
    );
};

export default BottomNav;
