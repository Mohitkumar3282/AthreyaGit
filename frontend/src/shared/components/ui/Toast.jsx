import React, { createContext, useContext, useEffect, useState } from 'react';
import { Toaster } from '@/components/ui/sonner';
import { toast } from 'sonner';



const ToastContext = createContext(undefined);

export const ToastProvider = ({ children }) => {
    // Layouts that mount their own <Toaster> (the rider app shows toasts at
    // the top so they never cover its bottom slide buttons) hide this global
    // one while mounted — otherwise every toast appeared twice.
    const [ownToasterCount, setOwnToasterCount] = useState(0);
    // On phones a bottom toast sat on top of the "Slide to Order" bar and
    // blocked it for a few seconds — show toasts at the top there instead.
    const [isPhone, setIsPhone] = useState(
        () => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1023px)').matches,
    );
    useEffect(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return undefined;
        const mq = window.matchMedia('(max-width: 1023px)');
        const onChange = () => setIsPhone(mq.matches);
        mq.addEventListener?.('change', onChange);
        return () => mq.removeEventListener?.('change', onChange);
    }, []);
    const showToast = (message, type = 'info') => {
        switch (type) {
            case 'success':
                toast.success(message);
                break;
            case 'error':
                toast.error(message);
                break;
            case 'warning':
                toast.warning(message);
                break;
            case 'info':
            default:
                toast.info(message);
                break;
        }
    };


    return (
        <ToastContext.Provider value={{ showToast, setOwnToasterCount }}>
            {children}
            {ownToasterCount === 0 && (
                <Toaster position={isPhone ? 'top-center' : 'bottom-right'} richColors closeButton />
            )}
        </ToastContext.Provider>
    );
};

export const useToast = () => {
    const context = useContext(ToastContext);
    if (!context) throw new Error('useToast must be used within a ToastProvider');
    return context;
};


/** Call from a layout that renders its own <Toaster> to hide the global one. */
export const useOwnToaster = () => {
    const context = useContext(ToastContext);
    const setCount = context?.setOwnToasterCount;
    useEffect(() => {
        if (!setCount) return undefined;
        setCount((n) => n + 1);
        return () => setCount((n) => Math.max(0, n - 1));
    }, [setCount]);
};
