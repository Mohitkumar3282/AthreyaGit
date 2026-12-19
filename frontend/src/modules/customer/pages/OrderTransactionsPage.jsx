import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ArrowUpRight, ArrowDownLeft, ReceiptIndianRupee } from 'lucide-react';
import { customerApi } from '../services/customerApi';

const getOrderTotal = (order) =>
    order.pricing?.total ?? order.paymentBreakdown?.grandTotal ?? order.pricing?.payableAmount ?? 0;

const describeOrder = (order) => {
    const isCod = (order.paymentMode || order.payment?.method || '').toUpperCase() !== 'ONLINE';
    const paymentStatus = String(order.paymentStatus || '').toUpperCase();
    const method = isCod ? 'Cash on Delivery' : 'Online';
    if (paymentStatus === 'REFUNDED') return { title: 'Refund', method, kind: 'refund', sign: '+' };
    // A cancelled order only took money when it was paid online before.
    if (order.status === 'cancelled' && (isCod || paymentStatus !== 'PAID')) {
        return { title: 'Cancelled Order', method: 'Not charged', kind: 'cancelled', sign: '' };
    }
    return { title: 'Order Payment', method, kind: 'payment', sign: '-' };
};

const OrderTransactionsPage = () => {
    const navigate = useNavigate();
    const [orders, setOrders] = useState([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const fetchOrders = async () => {
            try {
                const res = await customerApi.getMyOrders();
                // Handle both paginated (result.items) and legacy (results) formats
                const orderData = res.data.result?.items || res.data.results || [];
                setOrders(orderData);
            } catch (error) {
                console.error('Failed to fetch orders for transaction history:', error);
            } finally {
                setLoading(false);
            }
        };

        fetchOrders();
    }, []);

    return (
        <div className="min-h-screen bg-slate-50 pb-24 font-sans">
            <div className="sticky top-0 z-30 bg-slate-50/95  px-4 pt-4 pb-3 border-b border-slate-200/60 mb-4 flex items-center gap-2">
                <button
                    onClick={() => navigate(-1)}
                    className="w-10 h-10 flex items-center justify-center hover:bg-slate-200/70 rounded-full transition-colors -ml-1"
                >
                    <ChevronLeft size={22} className="text-slate-800" />
                </button>
                <h1 className="text-xl font-semibold text-slate-900 tracking-tight">Order Transactions</h1>
            </div>

            <div className="max-w-2xl mx-auto px-4 pt-1 relative z-20">
                <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                    <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
                        <div>
                            <h3 className="text-base font-semibold text-slate-800">Transaction History</h3>
                            <p className="text-[12.5px] text-slate-500">
                                Based on your recent orders
                            </p>
                        </div>
                        <ReceiptIndianRupee className="h-5 w-5 text-slate-400" />
                    </div>

                    {loading ? (
                        <div className="py-10 flex items-center justify-center text-xs text-slate-400 font-semibold">
                            Loading transactions...
                        </div>
                    ) : orders.length === 0 ? (
                        <div className="py-10 flex flex-col items-center justify-center text-center px-6">
                            <p className="text-sm font-semibold text-slate-500 mb-1">
                                No transactions yet
                            </p>
                            <p className="text-[12.5px] text-slate-400">
                                Place an order to see your payment history here.
                            </p>
                        </div>
                    ) : (
                        <div className="divide-y divide-slate-100">
                            {orders.map((order) => {
                                const { title, method, kind, sign } = describeOrder(order);
                                const isRefund = kind === 'refund';
                                const amount = Number(getOrderTotal(order)).toLocaleString('en-IN');
                                const createdAt = order.createdAt ? new Date(order.createdAt) : null;

                                return (
                                    <div
                                        key={order._id}
                                        className="px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50 transition-colors"
                                    >
                                        <div className="flex items-center gap-4 min-w-0">
                                            <div
                                                className={`h-10 w-10 shrink-0 rounded-lg flex items-center justify-center ${
                                                    isRefund
                                                        ? 'bg-amber-50 text-amber-600'
                                                        : 'bg-slate-100 text-slate-700'
                                                }`}
                                            >
                                                {isRefund ? (
                                                    <ArrowUpRight size={19} />
                                                ) : (
                                                    <ArrowDownLeft size={19} />
                                                )}
                                            </div>
                                            <div className="min-w-0">
                                                <h4 className="font-semibold text-slate-800 text-sm">
                                                    {title}
                                                </h4>
                                                <p className="text-[12.5px] text-slate-500">
                                                    #{String(order.orderId || order._id || '').slice(-8).toUpperCase()} • {method}
                                                </p>
                                                {createdAt && (
                                                    <p className="text-[12.5px] text-slate-500 mt-0.5">
                                                        {createdAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })},{' '}
                                                        {createdAt.toLocaleTimeString('en-IN', {
                                                            hour: '2-digit',
                                                            minute: '2-digit',
                                                        })}
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                        <div
                                            className={`shrink-0 whitespace-nowrap text-sm font-semibold ${
                                                isRefund
                                                    ? 'text-amber-600'
                                                    : kind === 'cancelled'
                                                        ? 'text-slate-400 line-through'
                                                        : 'text-slate-900'
                                            }`}
                                        >
                                            {`${sign}₹${amount}`}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default OrderTransactionsPage;

