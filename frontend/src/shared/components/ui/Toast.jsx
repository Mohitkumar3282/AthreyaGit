import React, { createContext, useContext, useEffect, useState } from 'react';
import { Toaster } from '@/components/ui/sonner';
import { toast } from 'sonner';



const ToastContext = createContext(undefined);

export const ToastProvider = ({ children }) => {
    // Layouts that mount their own <Toaster> (the rider app shows toasts at
    // the top so they never cover its bottom slide buttons) hide this global
    // one while mounted — otherwise every toast appeared twice.
    const [ownToasterCount, setOwnToasterCount] = useState(0);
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
                <Toaster position="bottom-right" richColors closeButton />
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
