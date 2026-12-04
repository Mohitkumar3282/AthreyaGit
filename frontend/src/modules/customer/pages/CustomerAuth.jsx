import OtpBoxes from '@shared/components/OtpBoxes';
import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '@core/context/AuthContext';
import { backToPanelPath } from '@core/hooks/useStayInPanelOnBack';
import { useSettings } from '@core/context/SettingsContext';
import {
    Phone,
    ShieldCheck,
    User,
    ShoppingBag,
    ChevronRight,
    MapPin,
    Zap,
    Utensils,
    Smartphone,
    ShoppingBasket,
    Heart,
    Star,
    ChevronLeft
} from 'lucide-react';
import { toast } from 'sonner';
import { customerApi } from '../services/customerApi';
import BgImage from '@/assets/image.png';
import LogoTransparent from '@/assets/LogoTransparent.png';

const CATEGORIES = [
    {
        title: "Grocery",
        icon: <ShoppingBasket size={28} />,
        color: "#ffffff",
        ring: "#1a6e2e",
        text: "#1a6e2e",
        theme: "#1a6e2e",
        shadow: "transparent",
        img: "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&q=80&w=600"
    },
    {
        title: "Store",
        icon: <Smartphone size={28} />,
        color: "#ffffff",
        ring: "#1a6e2e",
        text: "#1a6e2e",
        theme: "#1a6e2e",
        shadow: "transparent",
        img: "https://images.unsplash.com/photo-1519389950473-47ba0277781c?auto=format&fit=crop&q=80&w=600"
    },
    {
        title: "Food",
        icon: <Utensils size={28} />,
        color: "#ffffff",
        ring: "#1a6e2e",
        text: "#1a6e2e",
        theme: "#1a6e2e",
        shadow: "transparent",
        img: "https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&q=80&w=600"
    },
    {
        title: "Bakery",
        icon: <ShoppingBag size={28} />,
        color: "#ffffff",
        ring: "#1a6e2e",
        text: "#1a6e2e",
        theme: "#1a6e2e",
        shadow: "transparent",
        img: "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&q=80&w=600"
    },
];

const CustomerAuth = () => {
    const location = useLocation();
    const { pathname } = location;
    // Page the customer tried to open before being sent here (home by default).
    const fromLocation = location.state?.from;
    const redirectTo =
        fromLocation?.pathname && !/^\/(login|signup)\/?$/.test(fromLocation.pathname)
            ? `${fromLocation.pathname}${fromLocation.search || ''}${fromLocation.hash || ''}`
            : '/';
    // /signup opens the "Sign Up" tab, /login the "Login" tab. Both routes
    // share this component, so keep the tab in sync when the path changes.
    const [isLogin, setIsLogin] = useState(() => !/\/signup\/?$/.test(pathname));
    useEffect(() => {
        setIsLogin(!/\/signup\/?$/.test(pathname));
    }, [pathname]);
    const [isLoading, setIsLoading] = useState(false);
    const [showOtp, setShowOtp] = useState(false);
    const [timer, setTimer] = useState(0);
    const [carouselIndex, setCarouselIndex] = useState(0);
    const { login, authData } = useAuth();
    const { settings } = useSettings();
    const appName = settings?.appName || 'App';
    const logoUrl = settings?.logoUrl || LogoTransparent;
    const navigate = useNavigate();

    const [formData, setFormData] = useState({
        phone: '',
        otp: '',
        name: ''
    });

    const activeCategory = CATEGORIES[carouselIndex];

    // Opened with the Back button straight from the seller / rider panel (the
    // page was reloaded from scratch): go back to that panel instead of
    // showing the customer login. A normal open or reload is not affected.
    useEffect(() => {
        const panelHome = backToPanelPath(authData);
        if (panelHome) navigate(panelHome, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Already logged in as a customer: no need to show login / sign-up.
    useEffect(() => {
        if (authData?.customer) navigate(redirectTo, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authData?.customer]);


    useEffect(() => {
        const interval = setInterval(() => {
            setCarouselIndex((prev) => (prev + 1) % CATEGORIES.length);
        }, 3000);
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        let interval;
        if (timer > 0) {
            interval = setInterval(() => setTimer(t => t - 1), 1000);
        }
        return () => clearInterval(interval);
    }, [timer]);

    const handleSendOtp = async (e) => {
        e?.preventDefault();
        if (formData.phone.length !== 10) {
            toast.error('Enter valid 10-digit number');
            return;
        }
        setIsLoading(true);
        try {
            if (isLogin) {
                await customerApi.sendLoginOtp({ phone: formData.phone });
            } else {
                if (!formData.name?.trim()) {
                    toast.error('Please enter your name to sign up');
                    setIsLoading(false);
                    return;
                }
                await customerApi.sendSignupOtp({ name: formData.name, phone: formData.phone });
            }
            setShowOtp(true);
            setTimer(30);
            toast.success('OTP sent!');
        } catch (error) {
            const apiMessage = error?.response?.data?.message;
            toast.error(apiMessage || 'Failed to send OTP');
        } finally {
            setIsLoading(false);
        }
    };

    const handleVerifyOtp = async (e) => {
        e.preventDefault();
        if (formData.otp.length !== 4) {
            toast.error('Enter 4-digit code');
            return;
        }
        setIsLoading(true);
        try {
            const response = await customerApi.verifyOtp({ phone: formData.phone, otp: formData.otp });
            const { token, customer } = response.data.result;
            login({ ...customer, token, role: 'customer' });
            toast.success('Successfully Logged In!');
            navigate(redirectTo, { replace: true });
        } catch (error) {
            const apiMessage = error?.response?.data?.message;
            toast.error(apiMessage || 'Invalid OTP');
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <div className="customer-panel min-h-screen w-full relative flex items-center justify-center font-['Outfit',_sans-serif] overflow-hidden">

            {/* Dynamic Atmospheric Background */}
            <div 
                className="absolute inset-0 z-0 bg-cover bg-center bg-no-repeat transition-all duration-1000"
                style={{ backgroundImage: `url(${BgImage})` }}
            >
                <motion.div
                    animate={{ backgroundColor: activeCategory.color }}
                    transition={{ duration: 1.5 }}
                    className="absolute inset-0 opacity-80 "
                />
            </div>

            {/* Animated Blurred Blobs */}
            <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
                <motion.div
                    animate={{
                        backgroundColor: activeCategory.theme,
                        x: [0, 50, 0],
                        y: [0, 30, 0],
                        scale: [1, 1.2, 1]
                    }}
                    transition={{
                        backgroundColor: { duration: 1.5 },
                        x: { duration: 8, repeat: Infinity, ease: "easeInOut" },
                        y: { duration: 10, repeat: Infinity, ease: "easeInOut" },
                        scale: { duration: 12, repeat: Infinity, ease: "easeInOut" }
                    }}
                    className="absolute -top-24 -left-24 w-96 h-96 rounded-full blur-[100px] opacity-20"
                />
                <motion.div
                    animate={{
                        backgroundColor: activeCategory.theme,
                        x: [0, -40, 0],
                        y: [0, -60, 0],
                        scale: [1, 1.1, 1]
                    }}
                    transition={{
                        backgroundColor: { duration: 1.5 },
                        x: { duration: 9, repeat: Infinity, ease: "easeInOut" },
                        y: { duration: 7, repeat: Infinity, ease: "easeInOut" },
                        scale: { duration: 15, repeat: Infinity, ease: "easeInOut" }
                    }}
                    className="absolute -bottom-24 -right-24 w-[500px] h-[500px] rounded-full blur-[120px] opacity-30"
                />
            </div>

            {/* Premium Centered Card Container */}
            <div className="w-[92%] max-w-[400px] h-[85vh] max-h-[780px] bg-white relative z-10 overflow-hidden rounded-[40px] border border-[#1a6e2e]/20 flex flex-col transition-colors duration-1000">

                {/* Scrollable Content Container */}
                <div className="h-full overflow-y-auto no-scrollbar pb-20">

                    {/* Header: Immersive Category Visuals */}
                    <motion.div
                        animate={{ backgroundColor: activeCategory.theme }}
                        transition={{ duration: 1 }}
                        className="relative h-[35%] w-full overflow-hidden"
                    >
                        <AnimatePresence mode="wait">
                            <motion.div
                                key={carouselIndex}
                                initial={{ opacity: 0, scale: 1.1 }}
                                animate={{ opacity: 1, scale: 1 }}
                                exit={{ opacity: 0, scale: 1.05 }}
                                transition={{ duration: 0.8 }}
                                className="absolute inset-0"
                            >
                                <img
                                    src={activeCategory.img}
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                    alt="banner"
                                />
                                <div className="absolute inset-0 bg-[#1a6e2e]/20" />
                            </motion.div>
                        </AnimatePresence>

                        {/* Top Branding Bar */}
                        <div className="absolute top-8 left-0 w-full px-6 flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <div className="w-10 h-10 bg-white/20  rounded-xl flex items-center justify-center border border-white/30">
                                    <ShoppingBag size={20} className="text-white" />
                                </div>
                                <span className="text-white font-black tracking-tighter text-xl">{appName.toUpperCase()}</span>
                            </div>
                        </div>

                        {/* Centered App Message */}
                        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-8 text-white pt-10">
                            <motion.h2
                                key={carouselIndex}
                                initial={{ opacity: 0, y: 10 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="text-2xl font-black tracking-tight leading-none mb-2"
                            >
                                {activeCategory.title.toUpperCase()} INSIDE
                            </motion.h2>
                            <p className="text-[12px] font-bold uppercase tracking-[4px] opacity-70">Everything delivered fast</p>
                        </div>

                        {/* S-Curve Divider */}
                        <div className="absolute -bottom-1 left-0 w-full leading-[0]">
                            <svg viewBox="0 0 1440 320" preserveAspectRatio="none" className="w-full h-24">
                                <path
                                    fill="#ffffff"
                                    d="M0,224L40,213.3C80,203,160,181,240,186.7C320,192,400,224,480,240C560,256,640,256,720,234.7C800,213,880,171,960,165.3C1040,160,1120,192,1200,208C1280,224,1360,224,1400,224L1440,224L1440,320L1400,320C1360,320,1280,320,1200,320C1120,320,1040,320,960,320C880,320,800,320,720,320C640,320,560,320,480,320C400,320,320,320,240,320C160,320,80,320,40,320L0,320Z"
                                />
                            </svg>
                        </div>
                    </motion.div>

                    {/* Rectangular Brand Logo Carousel Control */}
                    <div className="relative -mt-10 flex justify-center z-20">
                        <div className="w-36 h-24 rounded-2xl bg-white border border-[#1a6e2e]/20 flex items-center justify-center overflow-hidden transition-shadow duration-1000">
                            <AnimatePresence mode="wait">
                                    <motion.div
                                        key={carouselIndex}
                                        initial={{ opacity: 0, scale: 0.5, rotate: -20 }}
                                        animate={{ opacity: 1, scale: 1, rotate: 0 }}
                                        exit={{ opacity: 0, scale: 1.5, rotate: 20 }}
                                        className="w-full h-full flex items-center justify-center p-2"
                                        style={{ color: activeCategory.text }}
                                    >
                                        {logoUrl ? (
                                            <img
                                                src={logoUrl}
                                                alt={`${appName} logo`}
                                                loading="lazy"
                                                className="w-full h-full object-contain"
                                                style={{ filter: "url(#logo-all-green)" }}
                                            />
                                        ) : (
                                            <div className="w-full h-full flex items-center justify-center rounded-xl" style={{ backgroundColor: activeCategory.color }}>
                                                {activeCategory.icon}
                                            </div>
                                        )}
                                    </motion.div>
                            </AnimatePresence>
                        </div>
                    </div>


                    {/* Authentication Form Block */}
                    <div className="px-6 pt-6 pb-10">
                        <AnimatePresence mode="wait">
                            {!showOtp ? (
                                <motion.div
                                    key="main-form"
                                    initial={{ opacity: 0, y: 20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, x: -20 }}
                                    className="space-y-5"
                                >
                                    {/* App Style Tab Switcher */}
                                    <div className="flex bg-gray-50 rounded-2xl p-1.5 border border-gray-100">
                                        <button
                                            onClick={() => setIsLogin(true)}
                                            className={`flex-1 py-3 text-xs font-black uppercase tracking-widest rounded-xl transition-all ${isLogin ? 'bg-white border border-[#1a6e2e]/20' : 'text-gray-400'}`}
                                            style={{ color: isLogin ? activeCategory.theme : undefined }}
                                        >
                                            Login
                                        </button>
                                        <button
                                            onClick={() => setIsLogin(false)}
                                            className={`flex-1 py-3 text-xs font-black uppercase tracking-widest rounded-xl transition-all ${!isLogin ? 'bg-white border border-[#1a6e2e]/20' : 'text-gray-400'}`}
                                            style={{ color: !isLogin ? activeCategory.theme : undefined }}
                                        >
                                            Sign Up
                                        </button>
                                    </div>

                                    <div className="space-y-2 text-center">
                                        <h3 className="text-xl font-black text-gray-900 tracking-tight">
                                            {isLogin ? 'Welcome Back!' : 'Create Account'}
                                        </h3>
                                        <p className="text-[12.5px] font-bold text-gray-400 uppercase tracking-widest leading-none">
                                            OTP will be sent for verification
                                        </p>
                                    </div>

                                    <form onSubmit={handleSendOtp} className="space-y-4">
                                        {!isLogin && (
                                            <div className="relative group">
                                                <div className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-300 transition-colors" style={{ color: 'inherit' }}>
                                                    <User size={18} className="group-focus-within:text-[var(--theme-color)]" style={{ color: 'inherit' }} />
                                                </div>
                                                <input
                                                    required
                                                    name="name"
                                                    placeholder="Full Name"
                                                    className="w-full bg-gray-50 border border-gray-100 rounded-2xl pl-12 pr-4 py-4 text-sm font-bold text-gray-800 outline-none focus:bg-white transition-all"
                                                    style={{ '--theme-color': activeCategory.theme }}
                                                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                                                    onFocus={(e) => e.target.style.borderColor = activeCategory.theme}
                                                    onBlur={(e) => e.target.style.borderColor = '#F3F4F6'}
                                                />
                                            </div>
                                        )}
                                        <div className="relative group">
                                            <div className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-300 transition-colors">
                                                <Phone size={18} />
                                            </div>
                                            <div className="absolute left-11 top-1/2 -translate-y-1/2 font-black text-sm text-gray-400 border-r border-gray-200 pr-2">
                                                +91
                                            </div>
                                            <input
                                                required
                                                name="phone"
                                                maxLength={10}
                                                placeholder="Mobile Number"
                                                className="w-full bg-gray-50 border border-gray-100 rounded-2xl pl-20 pr-4 py-4 text-sm font-bold text-gray-800 outline-none focus:bg-white transition-all"
                                                onChange={(e) => setFormData({ ...formData, phone: e.target.value.replace(/\D/g, '') })}
                                                onFocus={(e) => e.target.style.borderColor = activeCategory.theme}
                                                onBlur={(e) => e.target.style.borderColor = '#F3F4F6'}
                                            />
                                        </div>

                                        <button
                                            type="submit"
                                            disabled={isLoading}
                                            className="w-full text-white py-5 rounded-[24px] text-xs font-black tracking-[4px] flex items-center justify-center gap-3 active:scale-95 transition-all uppercase"
                                            style={{ backgroundColor: activeCategory.theme }}
                                        >
                                            {isLoading ? 'Verifying...' : 'Continue'}
                                            <ChevronRight size={18} />
                                        </button>
                                    </form>

                                    {/* Legal Agreement Footer */}
                                    <div className="pt-2 flex flex-col items-center gap-1">
                                        <p className="text-[11px] text-gray-400 font-bold uppercase tracking-widest text-center">
                                            By continuing, you agree to our
                                        </p>
                                        <div className="flex items-center gap-1.5 underline decoration-gray-200 underline-offset-4">
                                            <button 
                                                onClick={() => navigate('/terms')}
                                                className="text-[12px] font-black uppercase tracking-widest hover:text-gray-900 transition-colors"
                                                style={{ color: activeCategory.theme }}
                                            >
                                                Terms & Condition
                                            </button>
                                            <span className="text-[10.5px] text-gray-300">•</span>
                                            <button 
                                                onClick={() => navigate('/privacy')}
                                                className="text-[12px] font-black uppercase tracking-widest hover:text-gray-900 transition-colors"
                                                style={{ color: activeCategory.theme }}
                                            >
                                                Privacy Policy
                                            </button>
                                        </div>
                                    </div>
                                </motion.div>
                            ) : (
                                <motion.div
                                    key="otp-view"
                                    initial={{ opacity: 0, x: 20 }}
                                    animate={{ opacity: 1, x: 0 }}
                                    className="space-y-10"
                                >
                                    <div className="flex items-center gap-4">
                                        <button
                                            onClick={() => setShowOtp(false)}
                                            className="w-10 h-10 bg-gray-50 border border-gray-100 rounded-full flex items-center justify-center text-gray-400"
                                        >
                                            <ChevronLeft size={20} />
                                        </button>
                                        <div>
                                            <h3 className="text-xl font-black text-gray-900 tracking-tight">Verify Device</h3>
                                            <p className="text-[12px] font-black tracking-widest text-gray-400 uppercase">+91 {formData.phone}</p>
                                        </div>
                                    </div>

                                    <form onSubmit={handleVerifyOtp} className="space-y-10">
                                        <OtpBoxes
                                            value={formData.otp}
                                            onChange={(v) => setFormData({ ...formData, otp: v })}
                                            autoFocus
                                            activeBorderColor={activeCategory.theme}
                                            boxStyle={{ color: activeCategory.theme }}
                                            boxClassName="w-14 h-16 bg-white border-2 border-[#1a6e2e]/20 rounded-3xl text-center text-2xl font-black transition-colors"
                                        />

                                        <div className="space-y-4">
                                            <button
                                                type="submit"
                                                disabled={isLoading}
                                                className="w-full bg-gray-900 text-white py-5 rounded-[24px] text-xs font-black tracking-[4px] flex items-center justify-center gap-3 uppercase active:scale-95 transition-all"
                                            >
                                                {isLoading ? 'Authenticating...' : `Enter ${appName}`}
                                            </button>
                                            <div className="flex justify-center">
                                                <button
                                                    type="button"
                                                    disabled={timer > 0}
                                                    onClick={handleSendOtp}
                                                    className={`text-[12px] font-black uppercase tracking-widest ${timer > 0 ? 'text-gray-300' : 'underline'}`}
                                                    style={{ color: timer > 0 ? undefined : activeCategory.theme }}
                                                >
                                                    {timer > 0 ? `Resend Code in ${timer}s` : 'Resend Now'}
                                                </button>
                                            </div>
                                        </div>
                                    </form>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>

                </div>
            </div>

            {/* Desktop Message */}
            <div className="hidden md:block absolute bottom-10 right-10 text-white/20 text-xs font-bold uppercase tracking-[4px]">
                Adaptive Theme Simulator
            </div>

            {/* SVG Filter for Logo All Green */}
            <svg className="sr-only" width="0" height="0" style={{ position: 'absolute', width: 0, height: 0 }}>
                <defs>
                    <filter id="logo-all-green">
                        <feColorMatrix type="matrix" values="-0.6 0.6 0.64 0 0   0 0.65 0.25 0 0   0 0.25 -0.05 0 0   0 0 0 1 0" />
                    </filter>
                </defs>
            </svg>
        </div>
    );
};

export default CustomerAuth;


