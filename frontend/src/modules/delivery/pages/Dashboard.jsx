import React, { useState, useEffect } from "react";
import {
  Bell,
  Star,
  TrendingUp,
  Package,
  MapPin,
  CheckCircle,
  XCircle,
  IndianRupee,
  AlertCircle,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import Button from "@/shared/components/ui/Button";
import Card from "@/shared/components/ui/Card";

import { useAuth } from "@core/context/AuthContext";
import { deliveryApi } from "../services/deliveryApi";
import { getOrderTypeLabel } from "@/shared/utils/orderType";
import IncentivesCard from "../components/IncentivesCard";

const Dashboard = () => {
  const navigate = useNavigate();
  const { user, refreshUser } = useAuth();
  const [isOnline, setIsOnline] = useState(user?.isOnline || false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [activeTab, setActiveTab] = useState("delivery"); // 'delivery' or 'return'
  const [availableOrders, setAvailableOrders] = useState([]);
  // Orders this rider has accepted and not finished (can be more than one).
  const [myActiveOrders, setMyActiveOrders] = useState([]);
  const [earnings, setEarnings] = useState({
    today: 0,
    deliveries: 0,
    incentives: 0,
    cashCollected: 0,
  });

  // Sync isOnline with user profile from context
  useEffect(() => {
    if (user) {
      setIsOnline(user.isOnline);
    }
  }, [user]);

  const fetchStats = async () => {
    try {
      const response = await deliveryApi.getStats();
      if (response.data.success) {
        console.log("Stats Fetched:", response.data.result);
        setEarnings((prev) => ({
          ...prev,
          ...response.data.result,
        }));
      }
    } catch (error) {
      console.error("Failed to fetch statistics:", error);
    }
  };

  const fetchNotifications = async () => {
    try {
      const response = await deliveryApi.getNotifications();
      if (response.data.success && response.data.result) {
        setUnreadCount(response.data.result.unreadCount || 0);
      }
    } catch (error) {
      console.error("Failed to fetch notifications");
    }
  };

  const fetchAvailableOrders = async () => {
    try {
      const response = await deliveryApi.getAvailableOrders({ type: activeTab });
      if (response.data.success) {
        const orders = response.data.results || response.data.result || [];
        setAvailableOrders(orders);
      }
    } catch (error) {
      console.error("Failed to fetch available orders:", error);
    }
  };

  useEffect(() => {
    fetchStats();
    fetchNotifications();
    if (isOnline) fetchAvailableOrders();
  }, [isOnline, activeTab]);

  // Keep the rider's accepted orders visible so a second accepted order is
  // never "lost" after leaving its page.
  useEffect(() => {
    let cancelled = false;
    const loadActive = async () => {
      try {
        const res = await deliveryApi.getOrderHistory({ status: "active" });
        const list = res.data?.results ?? res.data?.result ?? [];
        if (!cancelled) setMyActiveOrders(Array.isArray(list) ? list : []);
      } catch {
        /* keep the last known list */
      }
    };
    loadActive();
    const timer = setInterval(loadActive, 30000);
    const onVisible = () => {
      if (document.visibilityState === "visible") loadActive();
    };
    document.addEventListener("visibilitychange", onVisible);
    // Accepted on another phone (or any request withdrawn): reload right away
    // so this phone shows the accepted order without waiting 30 s.
    const onOrdersChanged = () => {
      loadActive();
      fetchAvailableOrders();
    };
    window.addEventListener("delivery:orders:changed", onOrdersChanged);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("delivery:orders:changed", onOrdersChanged);
    };
  }, []);

  const activeOrderStepLabel = (order) => {
    const ws = String(order.workflowStatus || "").toUpperCase();
    if (ws === "OUT_FOR_DELIVERY" || order.status === "out_for_delivery") return "Out for delivery";
    if (ws === "PICKUP_READY") return "At pickup";
    return "Go to pickup";
  };

  const handleOnlineToggle = async () => {
    const newStatus = !isOnline;
    try {
      await deliveryApi.updateProfile({ isOnline: newStatus });
      await refreshUser(); // Refresh global auth state
      setIsOnline(newStatus);
      if (newStatus) {
        toast.success("You are now ONLINE. Finding orders...");
      } else {
        toast.info("You are now OFFLINE. No new orders.");
      }
    } catch (error) {
      toast.error("Failed to update status");
    }
  };

  const handleAcceptReturn = async (orderId) => {
    try {
      const response = await deliveryApi.acceptReturnPickup(orderId);
      if (response.data.success) {
        toast.success("Return pickup accepted!");
        fetchAvailableOrders();
        // Option: navigate to details
        navigate(`/delivery/order-details/${orderId}`);
      }
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to accept return");
    }
  };

  return (
    <div className="bg-gray-50/50 min-h-screen pb-24 relative overflow-hidden font-sans">
      {/* Header */}
      <header className="bg-white/80 backdrop-blur-md border-b border-gray-100 px-6 pt-12 pb-4 flex justify-between items-center sticky top-0 z-30 transition-all duration-300">
        <div className="flex items-center space-x-3">
          <div
            className="w-12 h-12 rounded-full overflow-hidden border-2 border-primary ring-2 ring-primary/20 shadow-sm cursor-pointer"
            onClick={() => navigate("/delivery/profile")}>
            <img
              src="https://api.dicebear.com/7.x/avataaars/svg?seed=Felix"
              alt="Profile"
              className="w-full h-full object-cover"
            />
          </div>
          <div
            onClick={() => navigate("/delivery/profile")}
            className="cursor-pointer">
            <h2 className="ds-h2 leading-tight">
              {user?.name || "Delivery Partner"}
            </h2>
            <div className="flex items-center text-[16px] font-medium">
              <span className="flex items-center bg-yellow-50 text-yellow-600 px-1.5 py-0.5 rounded border border-yellow-100">
                <Star size={12} fill="currentColor" className="mr-1" />
                {Number(user?.rating) > 0 ? Number(user.rating).toFixed(1) : "New"}
              </span>
              {(user?._id || user?.id) && (
                <>
                  <span className="text-gray-300 mx-2">•</span>
                  <span className="ds-caption text-gray-700">
                    ID: {String(user._id || user.id).slice(-6).toUpperCase()}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
        <div
          className="relative p-2.5 bg-gray-50 border border-gray-100 rounded-full hover:bg-gray-100 transition-colors cursor-pointer group"
          onClick={() => navigate("/delivery/notifications")}>
          <Bell
            size={20}
            className="text-gray-600 group-hover:text-primary transition-colors"
          />
          {unreadCount > 0 && (
            <span className="absolute top-2 right-2.5 w-2 h-2 bg-red-500 border-2 border-white rounded-full animate-pulse"></span>
          )}
        </div>
      </header>

      {/* Online/Offline Toggle */}
      <div className="px-6 py-6">
        <div className="bg-white rounded-3xl p-4 shadow-sm border border-gray-100 group">
          <div className="flex items-center justify-between mb-3 px-1">
            <span className="text-[13.5px] font-black text-gray-600 uppercase tracking-[0.2em]">Service Status</span>
            <div className="flex items-center gap-1.5">
              <div className={cn(
                "w-1.5 h-1.5 rounded-full animate-pulse",
                isOnline ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]" : "bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.5)]"
              )} />
              <span className={cn(
                "text-[14px] font-bold uppercase tracking-wider",
                isOnline ? "text-emerald-600" : "text-rose-600"
              )}>
                {isOnline ? "Receiving Orders" : "Currently Offline"}
              </span>
            </div>
          </div>

          <div
            className="relative w-full h-14 bg-slate-100/90 rounded-2xl flex items-center p-1.5 cursor-pointer shadow-inner overflow-hidden border border-slate-200"
            onClick={handleOnlineToggle}
          >
            {/* Background Labels - visible on the side not covered by the slider */}
            <div className="absolute inset-0 flex w-full">
              {/* Left slot (visible when knob is on the right, prompting to go offline) */}
              <div className="w-1/2 flex items-center justify-center px-2">
                <span className={cn(
                  "text-[14px] font-black tracking-wider uppercase select-none transition-all duration-300 flex items-center gap-1.5",
                  isOnline ? "opacity-100 text-slate-600 hover:text-rose-600" : "opacity-0 pointer-events-none"
                )}>
                  <XCircle size={14} className="text-rose-500" /> Go Offline
                </span>
              </div>
              {/* Right slot (visible when knob is on the left, prompting to go online) */}
              <div className="w-1/2 flex items-center justify-center px-2">
                <span className={cn(
                  "text-[14px] font-black tracking-wider uppercase select-none transition-all duration-300 flex items-center gap-1.5",
                  !isOnline ? "opacity-100 text-emerald-700 font-extrabold" : "opacity-0 pointer-events-none"
                )}>
                  <CheckCircle size={14} className="text-emerald-600" /> Go Online
                </span>
              </div>
            </div>

            <motion.div
              drag="x"
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.1}
              onDragEnd={(_, info) => {
                const swipePower = info.offset.x;
                if (swipePower > 40 && !isOnline) {
                  handleOnlineToggle();
                } else if (swipePower < -40 && isOnline) {
                  handleOnlineToggle();
                }
              }}
              whileTap={{ scale: 0.98 }}
              className={cn(
                "w-1/2 h-full rounded-xl shadow-md flex items-center justify-center gap-2 z-10 border transition-all duration-300 cursor-grab active:cursor-grabbing",
                isOnline 
                  ? "bg-gradient-to-r from-emerald-600 to-teal-600 border-emerald-700 text-white shadow-emerald-500/20" 
                  : "bg-gradient-to-r from-slate-800 to-slate-900 border-slate-950 text-white shadow-slate-900/20"
              )}
              animate={{ x: isOnline ? "100%" : "0%" }}
              transition={{ type: "spring", stiffness: 400, damping: 30 }}
            >
              <motion.div initial={false}>
                {isOnline ? <CheckCircle size={18} strokeWidth={2.5} /> : <XCircle size={18} strokeWidth={2.5} />}
              </motion.div>
              <span className="text-[14px] font-black uppercase tracking-widest select-none">
                {isOnline ? "ONLINE" : "OFFLINE"}
              </span>
            </motion.div>
          </div>
        </div>
      </div>

      <IncentivesCard isOnline={isOnline} />

      {/* Tabs */}
      <div className="px-6 mb-2">
        <div className="bg-gray-100 p-1.5 rounded-2xl flex gap-1 border border-gray-200">
          <button
            onClick={() => setActiveTab("delivery")}
            className={cn(
              "flex-1 py-3 px-4 rounded-xl text-center text-[14px] font-black transition-all duration-300 uppercase tracking-widest",
              activeTab === "delivery"
                ? "bg-white text-primary shadow-sm ring-1 ring-black/5"
                : "text-gray-700 hover:text-gray-700 hover:bg-gray-200/50"
            )}
          >
            Deliveries
          </button>
          <button
            onClick={() => setActiveTab("return")}
            className={cn(
              "flex-1 py-3 px-4 rounded-xl text-center text-[14px] font-black transition-all duration-300 uppercase tracking-widest",
              activeTab === "return"
                ? "bg-white text-primary shadow-sm ring-1 ring-black/5"
                : "text-gray-700 hover:text-gray-700 hover:bg-gray-200/50"
            )}
          >
            Returns
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="px-6 space-y-6">
        {/* Earnings Card */}
        <Card className="bg-white shadow-sm border border-gray-100 overflow-hidden relative">
          {/* Background Decoration */}
          <div className="absolute -right-6 -top-6 w-24 h-24 bg-primary/5 rounded-full blur-2xl"></div>

          <div className="flex justify-between items-center mb-4 relative z-10">
            <h3 className="ds-caption font-bold tracking-wider">
              Today's Earnings
            </h3>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate("/delivery/earnings")}
              className="text-primary hover:text-primary/80 hover:bg-primary/5 h-8 px-3 text-[14px] font-bold rounded-full">
              View Details
            </Button>
          </div>

          <div className="flex items-baseline mb-6 relative z-10">
            <span className="text-2xl font-bold text-gray-600 mr-1">₹</span>
            <span className="text-4xl font-extrabold text-gray-900 tracking-tight">
              {earnings.today}
            </span>
            <span className="ml-3 text-brand-600 text-[14px] font-bold flex items-center bg-brand-50 border border-brand-100 px-2 py-1 rounded-full">
              <TrendingUp size={12} className="mr-1" /> +12%
            </span>
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-gray-50 pt-4 relative z-10">
            <div className="text-center group cursor-pointer">
              <div className="flex justify-center mb-2 text-brand-600 bg-brand-50 group-hover:bg-brand-100 transition-colors w-10 h-10 rounded-full items-center mx-auto">
                <Package size={18} />
              </div>
              <p className="ds-caption mb-0.5">Orders</p>
              <p className="font-bold text-gray-900">{earnings.deliveries}</p>
            </div>
            <div className="text-center border-l border-r border-gray-50 group cursor-pointer">
              <div className="flex justify-center mb-2 text-amber-500 bg-amber-50 group-hover:bg-amber-100 transition-colors w-10 h-10 rounded-full items-center mx-auto">
                <Star size={18} />
              </div>
              <p className="ds-caption mb-0.5">Incentives</p>
              <p className="font-bold text-gray-900">₹{earnings.incentives}</p>
            </div>
            <div
              className="text-center group cursor-pointer"
              role="button"
              tabIndex={0}
              onClick={() => navigate("/delivery/cod-cash")}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") navigate("/delivery/cod-cash");
              }}
            >
              <div className="flex justify-center mb-2 text-brand-600 bg-brand-50 group-hover:bg-brand-100 transition-colors w-10 h-10 rounded-full items-center mx-auto">
                <IndianRupee size={18} />
              </div>
              <p className="ds-caption mb-0.5">COD Cash</p>
              <p className="font-bold text-gray-900">
                ₹{earnings.cashCollected}
              </p>
            </div>
          </div>
        </Card>

        {/* Rider's accepted, unfinished orders */}
        {myActiveOrders.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-[16px] font-bold text-gray-800">
              Your active orders ({myActiveOrders.length})
            </h3>
            {myActiveOrders.map((order) => {
              const isExpress = order.orderType === "custom_pickup";
              const pickup = isExpress
                ? order.pickupAddress?.address || "Pickup point"
                : order.seller?.shopName || "Store";
              return (
                <button
                  type="button"
                  key={order._id || order.orderId}
                  onClick={() => navigate(`/delivery/order-details/${encodeURIComponent(String(order.orderId))}`)}
                  className="w-full text-left bg-white rounded-2xl p-4 border-2 border-primary/30 shadow-sm flex items-center gap-3 active:scale-[0.99] transition"
                >
                  <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                    <Package className="text-primary" size={20} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-black uppercase tracking-wider text-primary">
                      {activeOrderStepLabel(order)}
                    </p>
                    <p className="font-bold text-gray-900 truncate">
                      #{String(order.orderId).slice(-8)}
                      <span className="text-[13px] text-gray-600"> · {getOrderTypeLabel(order)}</span>
                    </p>
                    <p className="text-[13px] text-gray-600 truncate">
                      {pickup} → {order.address?.address || "Customer"}
                    </p>
                  </div>
                  <span className="text-[13px] font-bold text-primary shrink-0">Open ›</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Active Order / Status */}
        <AnimatePresence mode="wait">
          {!isOnline ? (
            <motion.div
              key="offline"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="bg-white rounded-2xl p-8 text-center shadow-sm border border-gray-100">
              <div className="w-20 h-20 bg-gray-50 rounded-full flex items-center justify-center mx-auto mb-6 border border-gray-100">
                <AlertCircle size={32} className="text-gray-600" />
              </div>
              <h3 className="ds-h3 mb-2">You are Offline</h3>
              <p className="text-[16px] text-gray-700 max-w-[250px] mx-auto">
                Go online to start receiving delivery requests and earning
                money.
              </p>
            </motion.div>
          ) : activeTab === 'delivery' ? (
            availableOrders.length > 0 ? (
              <motion.div
                key="waiting"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-white rounded-2xl p-6 border-2 border-primary/25 shadow-md shadow-primary/5 text-center">
                <div className="flex justify-center mb-3">
                  <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
                    <Package className="text-primary" size={24} />
                  </div>
                </div>
                <h3 className="ds-h3 text-gray-900 mb-1">
                  {availableOrders.length === 1
                    ? "1 order waiting"
                    : `${availableOrders.length} orders waiting`}
                </h3>
                <p className="text-[16px] text-gray-600 leading-relaxed px-1">
                  A fullscreen alert will open with <strong>Accept</strong> and{" "}
                  <strong>Reject</strong>. Use that to respond before the timer
                  ends.
                </p>
                <div className="mt-4 flex items-center justify-center gap-2 text-[13.5px] font-bold text-gray-600 uppercase tracking-wider">
                  <span className="w-2 h-2 bg-brand-500 rounded-full animate-pulse" />
                  Listening for assignments
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="searching"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="bg-white rounded-2xl p-8 text-center border-2 border-dashed border-gray-200 relative overflow-hidden">
                <div className="absolute inset-0 bg-gradient-to-tr from-brand-50/50 to-purple-50/50 opacity-50"></div>
                <div className="relative z-10">
                  <div className="relative w-24 h-24 mx-auto mb-6">
                    <div className="absolute inset-0 bg-brand-100 rounded-full animate-ping opacity-20"></div>
                    <div className="absolute inset-2 bg-brand-100 rounded-full animate-ping opacity-40 delay-150"></div>
                    <div className="relative w-full h-full bg-brand-50 rounded-full flex items-center justify-center border border-brand-100 shadow-sm">
                      <MapPin size={36} className="text-brand-600" />
                    </div>
                  </div>
                  <h3 className="ds-h3 mb-2 text-gray-800">
                    Finding Orders Nearby...
                  </h3>
                  <p className="text-[16px] text-gray-700 max-w-[220px] mx-auto mb-6">
                    We're looking for delivery requests in your area. Stay
                    online!
                  </p>
                </div>
              </motion.div>
            )
          ) : (
            <motion.div
              key="returns-list"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="space-y-4"
            >
              <div className="bg-slate-900 text-white rounded-3xl p-4 shadow-md flex items-center justify-between gap-3">
                <div>
                  <h4 className="text-[14px] font-black uppercase tracking-wider text-slate-600">Assigned Pickups</h4>
                  <p className="text-[14px] font-bold text-slate-200 mt-0.5">Check return tasks assigned directly to you.</p>
                </div>
                <Button 
                  onClick={() => navigate("/delivery/return-tasks")}
                  className="bg-white text-slate-900 hover:bg-slate-100 text-[13.5px] font-black tracking-widest px-4 py-2.5 rounded-xl uppercase shrink-0"
                >
                  View Tasks
                </Button>
              </div>

              <div className="flex justify-between items-center mb-1">
                <h3 className="text-[16px] font-bold text-gray-800 tracking-tight">Available Return Pickups</h3>
                <span className="text-[13.5px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full uppercase italic">Open for Acceptance</span>
              </div>
              {availableOrders.length > 0 ? (
                availableOrders.map((order) => (
                  <Card key={order._id} className="p-4 border-2 border-primary/5 hover:border-primary/20 transition-all shadow-sm">
                    <div className="flex justify-between items-start mb-4">
                      <div>
                        <span className="text-[13.5px] font-black text-primary/60 uppercase tracking-widest mb-1 block">Return Task</span>
                        <h4 className="font-bold text-gray-900">#{order.orderId}</h4>
                      </div>
                      <div className="text-right">
                        <span className="block font-black text-brand-600 text-lg">₹{order.returnDeliveryCommission || 0}</span>
                        <span className="text-[13.5px] font-bold text-gray-600 uppercase tracking-tighter">Commission</span>
                      </div>
                    </div>
                    
                    <div className="space-y-2 mb-5">
                      <div className="flex items-center text-[14px] text-gray-600">
                        <MapPin size={12} className="mr-2 text-gray-600" />
                        <span className="truncate">{order.seller?.shopName || "Store"}</span>
                      </div>
                      <div className="flex items-center text-[14px] text-gray-700 font-medium">
                        <Package size={12} className="mr-2 text-gray-600" />
                        <span>Pickup from Customer & Return to Store</span>
                      </div>
                    </div>

                    <div className="flex gap-2">
                       <Button 
                        variant="primary" 
                        size="sm" 
                        className="flex-1 font-black text-[13.5px] tracking-widest uppercase h-10 shadow-lg shadow-primary/20"
                        onClick={() => handleAcceptReturn(order.orderId)}
                      >
                        Accept Pickup
                      </Button>
                      <Button 
                        variant="ghost" 
                        size="sm" 
                        className="px-4 text-[13.5px] font-black uppercase tracking-widest text-gray-600 hover:text-gray-600 hover:bg-gray-100 h-10"
                        onClick={() => navigate(`/delivery/order-details/${order.orderId}`)}
                      >
                        View
                      </Button>
                    </div>
                  </Card>
                ))
              ) : (
                <div className="bg-white rounded-2xl p-10 text-center border-2 border-dashed border-gray-100 flex flex-col items-center">
                  <div className="w-14 h-14 bg-gray-50 rounded-full flex items-center justify-center mb-4 border border-gray-100 opacity-60">
                    <Package size={20} className="text-gray-600" />
                  </div>
                  <h4 className="text-[16px] font-bold text-gray-800 mb-1">No returns nearby</h4>
                  <p className="text-[14px] text-gray-600">Keep checking back for new return tasks.</p>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};

export default Dashboard;
