import React, { useEffect, useState } from 'react';
import { useRouteError, useNavigate, isRouteErrorResponse } from 'react-router-dom';
import { ShoppingBag, RefreshCw, Home, AlertCircle } from 'lucide-react';
import { useSettings } from '@core/context/SettingsContext';
import { isChunkLoadError, reloadForNewVersion } from '@core/utils/chunkReload';

const RootErrorBoundary = () => {
    const error = useRouteError();
    const navigate = useNavigate();
    const { settings } = useSettings();
    const appName = settings?.appName || 'App';
    const isStaleBuild = isChunkLoadError(error);
    console.error('Route Error:', error);

    const [reloadBlocked, setReloadBlocked] = useState(false);

    // A page file failed to load (new deploy or weak network); reload to get it.
    useEffect(() => {
        if (!isStaleBuild) return undefined;
        // Reloading while offline would leave the browser's own error page.
        const timer = setTimeout(() => {
            setReloadBlocked(!navigator.onLine || !reloadForNewVersion());
        }, 0);

        const retry = () => window.location.reload();
        window.addEventListener('online', retry);
        return () => {
            clearTimeout(timer);
            window.removeEventListener('online', retry);
        };
    }, [isStaleBuild]);

    if (isStaleBuild) {
        return (
            <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4 text-center font-outfit">
                {reloadBlocked ? (
                    <>
                        <p className="text-gray-600 mb-4">Couldn't load this page. Please check your internet connection.</p>
                        <button
                            onClick={() => window.location.reload()}
                            className="bg-primary text-white font-semibold py-3 px-8 rounded-xl"
                        >
                            Try Again
                        </button>
                    </>
                ) : (
                    <div role="status" aria-label="Loading" className="w-10 h-10 rounded-full border-4 border-gray-200 border-t-primary animate-spin" />
                )}
            </div>
        );
    }

    let errorMessage = "An unexpected error occurred.";
    let errorStatus = 500;

    if (isRouteErrorResponse(error)) {
        errorStatus = error.status;
        errorMessage = error.statusText || error.data?.message || errorMessage;
    } else if (error instanceof Error) {
        errorMessage = error.message;
    }

    return (
        <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4 font-outfit">
            <div className="max-w-md w-full bg-white rounded-3xl shadow-xl p-8 text-center border border-gray-100">
                <div className="w-20 h-20 bg-red-50 rounded-full flex items-center justify-center mx-auto mb-6">
                    <AlertCircle className="w-10 h-10 text-red-500" />
                </div>

                <h1 className="text-3xl font-bold text-gray-900 mb-2">Oops!</h1>
                <p className="text-gray-500 mb-6"> {errorMessage} </p>

                <div className="space-y-3">
                    <button
                        onClick={() => window.location.reload()}
                        className="w-full bg-primary hover:opacity-90 text-white font-semibold py-3 px-6 rounded-xl transition-all flex items-center justify-center gap-2 shadow-lg"
                    >
                        <RefreshCw className="w-5 h-5" />
                        Refresh Page
                    </button>

                    <button
                        onClick={() => navigate('/')}
                        className="w-full bg-white border-2 border-gray-100 hover:border-gray-200 text-gray-700 font-semibold py-3 px-6 rounded-xl transition-all flex items-center justify-center gap-2"
                    >
                        <Home className="w-5 h-5" />
                        Back to Home
                    </button>
                </div>

                <div className="mt-8 pt-6 border-t border-gray-100">
                    <p className="text-xs text-gray-400">
                        Error ID: {errorStatus} - {new Date().toLocaleTimeString()}
                    </p>
                </div>
            </div>

            <div className="mt-8 flex items-center gap-2 text-primary font-semibold">
                <ShoppingBag className="w-6 h-6" />
                <span className="text-xl tracking-tight">{appName}</span>
            </div>
        </div>
    );
};

export default RootErrorBoundary;
