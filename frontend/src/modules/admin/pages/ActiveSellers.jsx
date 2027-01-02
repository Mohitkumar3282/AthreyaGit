import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Card from "@shared/components/ui/Card";
import Badge from "@shared/components/ui/Badge";
import Pagination from "@shared/components/ui/Pagination";
import {
  HiOutlineBuildingOffice2,
  HiOutlineMagnifyingGlass,
  HiOutlineFunnel,
  HiOutlineEnvelope,
  HiOutlinePhone,
  HiOutlineCalendarDays,
  HiOutlineArrowTrendingUp,
  HiOutlineMapPin,
  HiOutlineXMark,
  HiOutlineEye,
  HiOutlineClock,
  HiOutlineArrowPath,
  HiOutlineDocumentText,
  HiOutlineCheckCircle,
  HiOutlineXCircle,
  HiOutlineEllipsisVertical,
  HiOutlineTrash,
  HiOutlineBanknotes,
} from "react-icons/hi2";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import { adminApi } from "../services/adminApi";

const SORT_OPTIONS = [
  { value: "recent", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "name_asc", label: "Shop name A-Z" },
  { value: "name_desc", label: "Shop name Z-A" },
  { value: "revenue_desc", label: "Highest revenue" },
  { value: "orders_desc", label: "Most orders" },
  { value: "products_desc", label: "Most products" },
];

const currency = (value) =>
  `Rs. ${Number(value || 0).toLocaleString("en-IN", {
    maximumFractionDigits: 0,
  })}`;

const safeNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const statClass = {
  blue: "bg-brand-50 text-brand-600",
  emerald: "bg-brand-50 text-brand-600",
  amber: "bg-amber-50 text-amber-600",
  rose: "bg-rose-50 text-rose-600",
};

const emptyStats = {
  totalActiveSellers: 0,
  totalOrders: 0,
  totalRevenue: 0,
  newThisMonth: 0,
  highVolume: 0,
  averageRevenuePerSeller: 0,
  averageOrdersPerSeller: 0,
};

const normalizeSeller = (seller) => {
  const joinedAt = seller.joinedAt || seller.createdAt || null;

  return {
    ...seller,
    totalOrders: safeNumber(seller.totalOrders),
    deliveredOrders: safeNumber(seller.deliveredOrders),
    pendingOrders: safeNumber(seller.pendingOrders),
    totalRevenue: safeNumber(seller.totalRevenue),
    productCount: safeNumber(seller.productCount),
    avgOrderValue: safeNumber(seller.avgOrderValue),
    fulfillmentRate: safeNumber(seller.fulfillmentRate),
    serviceRadius: safeNumber(seller.serviceRadius) || 5,
    joinedDate: joinedAt
      ? new Date(joinedAt).toLocaleDateString("en-GB", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        })
      : "N/A",
    lastOrderLabel: seller.lastOrderAt
      ? new Date(seller.lastOrderAt).toLocaleDateString("en-GB", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        })
      : "No orders yet",
    location: seller.location || "Location not set",
    avatar:
      seller.avatar ||
      `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(
        seller.shopName || seller.ownerName || seller.email || "seller",
      )}`,
  };
};

const ActiveSellers = () => {
  const requestSeq = useRef(0);

  const [sellers, setSellers] = useState([]);
  const [stats, setStats] = useState(emptyStats);
  const [categories, setCategories] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [sortBy, setSortBy] = useState("recent");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [lastSyncAt, setLastSyncAt] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [selectedSeller, setSelectedSeller] = useState(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [activeDropdownId, setActiveDropdownId] = useState(null);
  // Screen position of the open actions menu. The menu is drawn on <body>
  // (portal) with fixed positioning, because the table's scroll container
  // cut it off — on the last rows only "Approve Seller" was visible.
  const [dropdownPos, setDropdownPos] = useState(null);

  const openDropdown = (event, id) => {
    if (activeDropdownId === id) {
      setActiveDropdownId(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const MENU_HEIGHT = 340;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < MENU_HEIGHT + 16 && rect.top > spaceBelow;
    setDropdownPos({
      right: Math.max(8, window.innerWidth - rect.right),
      ...(openUp
        ? { bottom: window.innerHeight - rect.top + 8 }
        : { top: rect.bottom + 8 }),
    });
    setActiveDropdownId(id);
  };

  useEffect(() => {
    if (!activeDropdownId) return undefined;
    const handleOutsideClick = (e) => {
      if (!e.target.closest(".actions-dropdown-container")) {
        setActiveDropdownId(null);
      }
    };
    // A fixed menu would drift away from its row on scroll — just close it.
    const close = () => setActiveDropdownId(null);
    document.addEventListener("mousedown", handleOutsideClick);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [activeDropdownId]);

  const handleApproveShop = async (sellerId) => {
    try {
      await adminApi.approveSeller(sellerId);
      toast.success('Seller approved successfully');
      setRefreshTick(val => val + 1);
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to approve seller");
    }
  };

  const handleSetPlatformCharges = async (seller) => {
    const c = seller.commission || { mode: "default" };
    const current =
      c.mode === "percentage" ? `${c.percentage}% commission`
      : c.mode === "monthly_fee" ? `₹${c.monthlyFee} monthly fee`
      : "category default commission";
    const choice = window.prompt(
      `Platform charges for ${seller.shopName}
Current: ${current}

Type:
  "p" = percentage commission on every order
  "m" = fixed monthly fee
  "d" = default (category commission)`,
    );
    if (choice === null) return;
    const key = choice.trim().toLowerCase();
    let payload;
    if (key === "p") {
      const pct = Number(window.prompt("Commission percentage (0-100):", c.percentage || ""));
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) return toast.error("Enter a percentage between 0 and 100");
      payload = { mode: "percentage", percentage: pct };
    } else if (key === "m") {
      const fee = Number(window.prompt("Monthly platform fee (₹):", c.monthlyFee || ""));
      if (!Number.isFinite(fee) || fee < 0) return toast.error("Enter a valid amount");
      payload = { mode: "monthly_fee", monthlyFee: fee };
    } else if (key === "d") {
      payload = { mode: "default" };
    } else {
      return toast.error('Type "p", "m" or "d"');
    }
    try {
      await adminApi.updateSellerCommission(seller.id || seller._id, payload);
      toast.success("Platform charges updated");
      setRefreshTick(val => val + 1);
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to update platform charges");
    }
  };

  const handleSetShopTimings = async (seller) => {
    const current = seller.storeTimings || "9:00 AM - 10:00 PM";
    const [curOpen, curClose] = current.split(/s*(?:-|–|—|to)s*/i);
    const open = window.prompt(`Opening time for ${seller.shopName} (e.g. 7:00 AM):`, curOpen || "9:00 AM");
    if (open === null) return;
    const close = window.prompt("Closing time (e.g. 11:00 AM):", curClose || "10:00 PM");
    if (close === null) return;
    try {
      await adminApi.updateSeller(seller.id || seller._id, { storeTimings: `${open.trim()} - ${close.trim()}` });
      toast.success("Shop timings saved. The shop now opens and closes automatically.");
      setRefreshTick(val => val + 1);
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to save timings");
    }
  };

  const handleDeleteSeller = async (seller) => {
    if (!window.confirm(`Permanently delete "${seller.shopName || seller.name}" and all their products? This cannot be undone.`)) return;
    try {
      await adminApi.deleteSeller(seller.id || seller._id);
      toast.success("Seller deleted permanently");
      setRefreshTick(val => val + 1);
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to delete seller");
    }
  };

  const handleUpdateStatusRow = async (seller, newStatus) => {
    const actionText = newStatus ? "Activate" : "Deactivate";
    if (!window.confirm(`Are you sure you want to ${actionText.toLowerCase()} this seller?`)) return;

    try {
      await adminApi.updateSeller(seller.id || seller._id, { isActive: newStatus });
      toast.success(`Seller ${actionText.toLowerCase()}d successfully`);
      setRefreshTick(val => val + 1);
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to update seller status");
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
      setPage(1);
    }, 300);

    return () => clearTimeout(timer);
  }, [searchTerm]);

  useEffect(() => {
    setPage(1);
  }, [categoryFilter, sortBy, pageSize]);

  useEffect(() => {
    const currentSeq = ++requestSeq.current;

    const loadSellers = async () => {
      setLoading(true);
      setError("");

      try {
        const response = await adminApi.getActiveSellers({
          q: debouncedSearch || undefined,
          category: categoryFilter !== "all" ? categoryFilter : undefined,
          sort: sortBy,
          page,
          limit: pageSize,
        });

        if (currentSeq !== requestSeq.current) return;

        const payload = response.data?.result || {};
        const items = Array.isArray(payload.items) ? payload.items : [];
        const normalizedItems = items.map(normalizeSeller);

        setSellers(normalizedItems);
        setStats({
          ...emptyStats,
          ...payload.stats,
        });
        setCategories(
          Array.isArray(payload.filters?.categories) ? payload.filters.categories : [],
        );
        setTotal(safeNumber(payload.total) || normalizedItems.length);
        setTotalPages(safeNumber(payload.totalPages) || 1);
        setLastSyncAt(new Date());

        if (safeNumber(payload.totalPages) > 0 && page > payload.totalPages) {
          setPage(payload.totalPages);
        }
      } catch (err) {
        if (currentSeq !== requestSeq.current) return;
        console.error("Failed to load active sellers", err);
        const message =
          err.response?.data?.message || "Failed to load active sellers";
        setError(message);
        toast.error(message);
      } finally {
        if (currentSeq === requestSeq.current) {
          setLoading(false);
        }
      }
    };

    loadSellers();
  }, [debouncedSearch, categoryFilter, sortBy, page, pageSize, refreshTick]);

  const summaryCards = useMemo(
    () => [
      {
        label: "Active Sellers",
        value: stats.totalActiveSellers.toLocaleString("en-IN"),
        icon: HiOutlineBuildingOffice2,
        color: "blue",
        note: "Verified and live",
      },
      {
        label: "Gross Revenue",
        value: currency(stats.totalRevenue),
        icon: HiOutlineArrowTrendingUp,
        color: "emerald",
        note: "Delivered order value",
      },
      {
        label: "Total Orders",
        value: stats.totalOrders.toLocaleString("en-IN"),
        icon: HiOutlineDocumentText,
        color: "amber",
        note: "Lifetime order volume",
      },
      {
        label: "New This Month",
        value: stats.newThisMonth.toLocaleString("en-IN"),
        icon: HiOutlineCalendarDays,
        color: "rose",
        note: "Recently approved",
      },
    ],
    [stats],
  );

  const handleToggleStatus = async () => {
    if (!selectedSeller) return;
    
    const newStatus = !selectedSeller.isActive;
    const actionText = newStatus ? "Activate" : "Deactivate";
    if (!window.confirm(`Are you sure you want to ${actionText.toLowerCase()} this seller?`)) return;

    setIsUpdatingStatus(true);
    try {
      await adminApi.updateSeller(selectedSeller.id || selectedSeller._id, { isActive: newStatus });
      toast.success(`Seller ${actionText.toLowerCase()}d successfully`);
      setSelectedSeller(null);
      setRefreshTick(val => val + 1);
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to update seller status");
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleToggleOnline = async () => {
    if (!selectedSeller) return;
    const goOnline = selectedSeller.manuallyClosed === true;
    const actionText = goOnline ? "switch this shop Online" : "switch this shop Offline (hidden from customers)";
    if (!window.confirm(`Are you sure you want to ${actionText}?`)) return;

    setIsUpdatingStatus(true);
    try {
      await adminApi.updateSeller(selectedSeller.id || selectedSeller._id, {
        manuallyClosed: !goOnline,
      });
      toast.success(goOnline ? "Shop is now Online and visible to customers" : "Shop switched Offline");
      setSelectedSeller((prev) =>
        prev ? { ...prev, manuallyClosed: !goOnline, isOpenNow: goOnline } : null,
      );
      setRefreshTick((val) => val + 1);
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to update shop online status");
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  return (
    <div className="ds-section-spacing animate-in fade-in slide-in-from-bottom-2 duration-700 pb-16">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="ds-h1 flex items-center gap-2">
            Active Sellers
            <Badge
              variant="success"
              className="admin-tiny px-1.5 py-0 font-bold uppercase tracking-wider"
            >
              Live
            </Badge>
          </h1>
          <p className="ds-description mt-0.5">
            Review every verified seller, their performance, and current store health.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 bg-slate-50 px-4 py-2 rounded-xl ring-1 ring-slate-100">
            <HiOutlineClock className="h-4 w-4 text-slate-500" />
            <span className="text-[10px] font-bold text-slate-600 uppercase tracking-widest">
              {lastSyncAt
                ? `Synced ${lastSyncAt.toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}`
                : "Sync pending"}
            </span>
          </div>
          <button
            onClick={() => setRefreshTick((value) => value + 1)}
            className="flex items-center gap-2 px-4 py-2.5 bg-slate-900 text-white rounded-xl text-xs font-bold shadow-xl hover:bg-slate-800 transition-all"
          >
            <HiOutlineArrowPath className={cn("h-4 w-4", loading && "animate-spin")} />
            Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {summaryCards.map((card) => (
          <Card key={card.label} className="border-none shadow-sm ring-1 ring-slate-100 p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="ds-label">{card.label}</p>
                <h4 className="ds-stat-medium mt-1">{card.value}</h4>
                <p className="text-[10px] font-semibold text-slate-400 mt-1 uppercase tracking-widest">
                  {card.note}
                </p>
              </div>
              <div
                className={cn(
                  "h-12 w-12 rounded-2xl flex items-center justify-center",
                  statClass[card.color],
                )}
              >
                <card.icon className="h-6 w-6" />
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Card className="border-none shadow-xl ring-1 ring-slate-100 p-4 bg-white/80 backdrop-blur-xl">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <HiOutlineMagnifyingGlass className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Search by store name, owner, email, phone or location..."
              className="w-full pl-11 pr-4 py-3 bg-slate-50 border-none rounded-2xl text-xs font-semibold outline-none ring-1 ring-transparent focus:ring-primary/20"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 w-full lg:w-auto">
            <select
              value={categoryFilter}
              onChange={(event) => setCategoryFilter(event.target.value)}
              className="px-4 py-3 bg-white ring-1 ring-slate-200 rounded-2xl text-xs font-bold text-slate-700 outline-none cursor-pointer"
            >
              <option value="all">All categories</option>
              {categories.map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>

            <select
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value)}
              className="px-4 py-3 bg-white ring-1 ring-slate-200 rounded-2xl text-xs font-bold text-slate-700 outline-none cursor-pointer"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>

            <button
              onClick={() => setRefreshTick((value) => value + 1)}
              className="flex items-center justify-center gap-2 px-4 py-3 bg-white ring-1 ring-slate-200 rounded-2xl text-xs font-bold text-slate-600 hover:bg-slate-50 transition-all"
            >
              <HiOutlineFunnel className="h-4 w-4" />
              Filter
            </button>
          </div>
        </div>
      </Card>

      <Card className="border-none shadow-xl ring-1 ring-slate-100 overflow-hidden rounded-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/50 border-b border-slate-100">
                <th className="ds-table-header-cell px-6 w-[30%]">Store Entity</th>
                <th className="ds-table-header-cell px-6 w-[15%]">Performance</th>
                <th className="ds-table-header-cell px-6 w-[15%]">Business Intel</th>
                <th className="ds-table-header-cell px-6 w-[10%]">Status</th>
                <th className="ds-table-header-cell px-6 text-left w-[30%]">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {loading ? (
                <tr>
                  <td colSpan="5" className="px-6 py-24 text-center">
                    <div className="flex flex-col items-center justify-center gap-3">
                      <HiOutlineArrowPath className="h-8 w-8 text-slate-300 animate-spin" />
                      <p className="text-slate-500 font-bold text-sm">
                        Loading active sellers...
                      </p>
                    </div>
                  </td>
                </tr>
              ) : error ? (
                <tr>
                  <td colSpan="5" className="px-6 py-24 text-center">
                    <div className="flex flex-col items-center justify-center gap-3">
                      <div className="h-16 w-16 rounded-full bg-rose-50 flex items-center justify-center">
                        <HiOutlineXMark className="h-8 w-8 text-rose-400" />
                      </div>
                      <p className="text-sm font-bold text-slate-600">{error}</p>
                      <button
                        onClick={() => setRefreshTick((value) => value + 1)}
                        className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold"
                      >
                        Retry
                      </button>
                    </div>
                  </td>
                </tr>
              ) : sellers.length > 0 ? (
                sellers.map((seller) => (
                  <tr key={seller.id} className="hover:bg-slate-50/30 transition-colors">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-4">
                        <div className="h-12 w-12 rounded-2xl overflow-hidden bg-slate-100 ring-2 ring-slate-100 flex items-center justify-center">
                          <img
                            src={seller.avatar}
                            alt={seller.shopName}
                            className="h-full w-full object-cover"
                            onError={(event) => {
                              event.currentTarget.style.display = "none";
                            }}
                          />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-slate-900">
                            {seller.shopName}
                          </p>
                          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                            <span className="text-[10px] font-semibold text-slate-400">
                              {seller.ownerName}
                            </span>
                            <span className="h-1 w-1 rounded-full bg-slate-300" />
                            <span className="text-[10px] font-bold text-primary uppercase tracking-widest">
                              {seller.category || "General"}
                            </span>
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="px-6 py-4">
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-3">
                          <span className="text-xs font-bold text-slate-900">
                            {(seller.totalOrders || 0).toLocaleString("en-IN")} Orders
                          </span>
                          <span className="text-[10px] font-bold text-brand-600">
                            {currency(seller.totalRevenue)}
                          </span>
                        </div>
                        <div className="w-32 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-brand-500 rounded-full"
                            style={{
                              width: `${Math.min(100, seller.fulfillmentRate || 0)}%`,
                            }}
                          />
                        </div>
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                          {(seller.fulfillmentRate || 0)}% fulfillment
                        </p>
                      </div>
                    </td>

                    <td className="px-6 py-4">
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-2 text-slate-700">
                          <HiOutlineDocumentText className="h-3.5 w-3.5 text-slate-400" />
                          <span className="text-[10px] font-bold">
                            {(seller.productCount || 0).toLocaleString("en-IN")} products
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-slate-700">
                          <HiOutlineMapPin className="h-3.5 w-3.5 text-slate-400" />
                          <span className="text-[10px] font-bold truncate max-w-[260px]">
                            {seller.location || "Location not set"}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-slate-400">
                          <HiOutlineCalendarDays className="h-3.5 w-3.5" />
                          <span className="text-[10px] font-bold">
                            Joined {seller.joinedDate || "N/A"}
                          </span>
                        </div>
                      </div>
                    </td>

                    <td className="px-6 py-4">
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center flex-wrap gap-1.5">
                          <Badge
                            variant={seller.isActive ? "success" : "default"}
                            className="w-fit text-[8px] font-black uppercase tracking-widest"
                          >
                            {seller.isActive ? "Active" : "Inactive"}
                          </Badge>
                          {seller.manuallyClosed ? (
                            <Badge
                              variant="danger"
                              className="w-fit text-[8px] font-black uppercase tracking-widest bg-rose-100 text-rose-700 border border-rose-200"
                            >
                              Offline (Hidden)
                            </Badge>
                          ) : seller.isOpenNow === false ? (
                            <Badge
                              variant="default"
                              className="w-fit text-[8px] font-black uppercase tracking-widest bg-amber-100 text-amber-700 border border-amber-200"
                            >
                              Closed (Hours)
                            </Badge>
                          ) : (
                            <Badge
                              variant="success"
                              className="w-fit text-[8px] font-black uppercase tracking-widest bg-emerald-100 text-emerald-700 border border-emerald-200"
                            >
                              Online
                            </Badge>
                          )}
                        </div>
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                          Last order: {seller.lastOrderLabel || "No orders yet"}
                        </span>
                      </div>
                    </td>

                    <td className="px-6 py-4 text-left">
                      <div className="actions-dropdown-container relative inline-block text-left">
                        <button
                          onClick={(event) => openDropdown(event, seller.id || seller._id)}
                          className="p-2 hover:bg-slate-100 rounded-xl transition-all border border-slate-200/60 text-slate-500 hover:text-slate-700 shadow-sm bg-white"
                          title="Actions"
                        >
                          <HiOutlineEllipsisVertical className="h-5 w-5" />
                        </button>

                        {createPortal(
                        <AnimatePresence>
                          {activeDropdownId === (seller.id || seller._id) && dropdownPos && (
                            <motion.div
                              initial={{ opacity: 0, scale: 0.95 }}
                              animate={{ opacity: 1, scale: 1 }}
                              exit={{ opacity: 0, scale: 0.95 }}
                              transition={{ duration: 0.12 }}
                              style={dropdownPos}
                              className="actions-dropdown-container fixed w-52 max-h-[80vh] overflow-y-auto bg-white border border-slate-100 rounded-2xl shadow-2xl z-[110] p-1.5 flex flex-col gap-0.5"
                            >
                              {!seller.isVerified && (
                                <button
                                  onClick={() => {
                                    handleApproveShop(seller.id || seller._id);
                                    setActiveDropdownId(null);
                                  }}
                                  className="w-full px-3 py-2.5 text-left text-xs font-bold text-emerald-600 hover:bg-emerald-50 rounded-xl transition-all flex items-center gap-2"
                                >
                                  <HiOutlineCheckCircle className="h-4 w-4 text-emerald-500" />
                                  Approve Seller
                                </button>
                              )}
                              {seller.isActive ? (
                                <button
                                  onClick={() => {
                                    handleUpdateStatusRow(seller, false);
                                    setActiveDropdownId(null);
                                  }}
                                  className="w-full px-3 py-2.5 text-left text-xs font-bold text-rose-600 hover:bg-rose-50 rounded-xl transition-all flex items-center gap-2"
                                >
                                  <HiOutlineXCircle className="h-4 w-4 text-rose-500" />
                                  Deactivate Seller
                                </button>
                              ) : (
                                <button
                                  onClick={() => {
                                    handleUpdateStatusRow(seller, true);
                                    setActiveDropdownId(null);
                                  }}
                                  className="w-full px-3 py-2.5 text-left text-xs font-bold text-blue-600 hover:bg-blue-50 rounded-xl transition-all flex items-center gap-2"
                                >
                                  <HiOutlineCheckCircle className="h-4 w-4 text-blue-500" />
                                  Activate Seller
                                </button>
                              )}
                              <div className="h-px bg-slate-100 my-0.5" />
                              <button
                                onClick={() => {
                                  setSelectedSeller(seller);
                                  setActiveDropdownId(null);
                                }}
                                className="w-full px-3 py-2.5 text-left text-xs font-bold text-slate-700 hover:bg-slate-50 rounded-xl transition-all flex items-center gap-2"
                              >
                                <HiOutlineEye className="h-4 w-4 text-slate-400" />
                                View Details
                              </button>
                              <button
                                onClick={() => {
                                  handleSetShopTimings(seller);
                                  setActiveDropdownId(null);
                                }}
                                className="w-full px-3 py-2.5 text-left text-xs font-bold text-indigo-700 hover:bg-indigo-50 rounded-xl transition-all flex items-center gap-2"
                              >
                                <HiOutlineClock className="h-4 w-4 text-indigo-500" />
                                Shop Timings ({seller.storeTimings || "not set"})
                              </button>
                              <button
                                onClick={() => {
                                  handleSetPlatformCharges(seller);
                                  setActiveDropdownId(null);
                                }}
                                className="w-full px-3 py-2.5 text-left text-xs font-bold text-amber-700 hover:bg-amber-50 rounded-xl transition-all flex items-center gap-2"
                              >
                                <HiOutlineBanknotes className="h-4 w-4 text-amber-500" />
                                Platform Charges
                              </button>
                              <button
                                onClick={() => {
                                  handleDeleteSeller(seller);
                                  setActiveDropdownId(null);
                                }}
                                className="w-full px-3 py-2.5 text-left text-xs font-bold text-rose-700 hover:bg-rose-50 rounded-xl transition-all flex items-center gap-2"
                              >
                                <HiOutlineTrash className="h-4 w-4 text-rose-500" />
                                Delete Seller
                              </button>
                            </motion.div>
                          )}
                        </AnimatePresence>,
                        document.body,
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan="5" className="px-6 py-24 text-center">
                    <div className="flex flex-col items-center justify-center gap-3">
                      <div className="h-16 w-16 bg-slate-50 rounded-full flex items-center justify-center">
                        <HiOutlineBuildingOffice2 className="h-8 w-8 text-slate-200" />
                      </div>
                      <p className="text-slate-500 font-bold text-sm">
                        No active sellers found.
                      </p>
                      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                        Try a different search or filter.
                      </p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mt-4">
        <Pagination
          page={page}
          totalPages={totalPages}
          total={total}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          loading={loading}
        />
      </div>

      <AnimatePresence>
        {selectedSeller && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/75 backdrop-blur-md"
              onClick={() => setSelectedSeller(null)}
            />

            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 24 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 24 }}
              className="relative z-10 w-full max-w-4xl bg-white rounded-3xl shadow-2xl overflow-hidden"
            >
              <div className="flex items-start justify-between p-5 border-b border-slate-100">
                <div className="flex items-center gap-4">
                  <div className="h-16 w-16 rounded-2xl overflow-hidden bg-slate-100 ring-4 ring-white shadow-lg">
                    <img
                      src={selectedSeller.avatar}
                      alt={selectedSeller.shopName}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div>
                    <h3 className="text-2xl font-black text-slate-900">
                      {selectedSeller.shopName}
                    </h3>
                    <p className="text-sm font-semibold text-slate-500">
                      Owned by {selectedSeller.ownerName}
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      <Badge
                        variant={selectedSeller.isActive ? "success" : "default"}
                        className="text-[8px] font-black uppercase tracking-widest"
                      >
                        {selectedSeller.isActive ? "Active" : "Inactive"}
                      </Badge>
                      <Badge
                        variant={selectedSeller.manuallyClosed ? "danger" : "success"}
                        className={cn(
                          "text-[8px] font-black uppercase tracking-widest border",
                          selectedSeller.manuallyClosed
                            ? "bg-rose-100 text-rose-700 border-rose-200"
                            : "bg-emerald-100 text-emerald-700 border-emerald-200",
                        )}
                      >
                        {selectedSeller.manuallyClosed ? "Offline (Hidden)" : "Online"}
                      </Badge>
                      <Badge
                        variant="primary"
                        className="text-[8px] font-black uppercase tracking-widest"
                      >
                        {selectedSeller.category || "General"}
                      </Badge>
                    </div>
                  </div>
                </div>

                <button
                  onClick={() => setSelectedSeller(null)}
                  className="p-2 hover:bg-slate-100 rounded-full transition-colors"
                >
                  <HiOutlineXMark className="h-6 w-6 text-slate-400" />
                </button>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12">
                <div className="lg:col-span-4 bg-slate-50 p-5 border-r border-slate-100">
                  <div className="space-y-5">
                    <div className="space-y-3">
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.2em]">
                        Contact
                      </p>
                      <div className="space-y-3">
                        <div className="flex items-center gap-3 text-slate-700">
                          <HiOutlineEnvelope className="h-4 w-4 text-slate-400" />
                          <span className="text-xs font-semibold break-all">
                            {selectedSeller.email || "N/A"}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-slate-700">
                          <HiOutlinePhone className="h-4 w-4 text-slate-400" />
                          <span className="text-xs font-semibold">
                            {selectedSeller.phone || "N/A"}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 text-slate-700">
                          <HiOutlineMapPin className="h-4 w-4 text-slate-400" />
                          <span className="text-xs font-semibold leading-relaxed">
                            {selectedSeller.location || "Location not set"}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.2em]">
                        Store Health
                      </p>
                      <div className="p-4 bg-white rounded-2xl ring-1 ring-slate-100">
                        <div className="flex items-center justify-between text-xs font-bold text-slate-600">
                          <span>Verification</span>
                          <span className="text-brand-600">Verified</span>
                        </div>
                        <div className="flex items-center justify-between text-xs font-bold text-slate-600 mt-3">
                          <span>Joined</span>
                          <span>{selectedSeller.joinedDate || "N/A"}</span>
                        </div>
                        <div className="flex items-center justify-between text-xs font-bold text-slate-600 mt-3">
                          <span>Service radius</span>
                          <span>{selectedSeller.serviceRadius || 5} km</span>
                        </div>
                        <div className="flex items-center justify-between text-xs font-bold text-slate-600 mt-3">
                          <span>Last order</span>
                          <span>{selectedSeller.lastOrderLabel || "No orders yet"}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-8 p-5 bg-white">
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mb-6">
                    {[
                      {
                        label: "Orders",
                        value: (selectedSeller.totalOrders || 0).toLocaleString("en-IN"),
                      },
                      { label: "Revenue", value: currency(selectedSeller.totalRevenue) },
                      {
                        label: "Products",
                        value: (selectedSeller.productCount || 0).toLocaleString("en-IN"),
                      },
                      {
                        label: "Delivered",
                        value: (selectedSeller.deliveredOrders || 0).toLocaleString("en-IN"),
                      },
                      {
                        label: "Pending",
                        value: (selectedSeller.pendingOrders || 0).toLocaleString("en-IN"),
                      },
                      {
                        label: "Fulfillment",
                        value: `${selectedSeller.fulfillmentRate || 0}%`,
                      },
                    ].map((item) => (
                      <div
                        key={item.label}
                        className="p-4 rounded-2xl bg-slate-50 border border-slate-100"
                      >
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">
                          {item.label}
                        </p>
                        <p className="text-lg font-black text-slate-900">{item.value}</p>
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-4 rounded-2xl bg-brand-50 border border-brand-100">
                      <p className="text-[10px] font-black text-brand-600 uppercase tracking-widest mb-1">
                        Performance
                      </p>
                      <p className="text-sm font-semibold text-slate-700 leading-relaxed">
                        {(selectedSeller.fulfillmentRate || 0)}% of the orders for this seller have been completed successfully.
                      </p>
                    </div>
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-100">
                      <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1">
                        Average order value
                      </p>
                      <p className="text-sm font-semibold text-slate-700 leading-relaxed">
                        {currency(selectedSeller.avgOrderValue)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-6 flex items-center justify-end gap-3 flex-wrap">
                    <button
                      onClick={handleToggleOnline}
                      disabled={isUpdatingStatus}
                      className={cn(
                        "px-4 py-2.5 border rounded-xl text-xs font-bold transition-all shadow-sm",
                        selectedSeller.manuallyClosed
                          ? "bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700"
                          : "bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100",
                      )}
                    >
                      {isUpdatingStatus
                        ? "Updating..."
                        : selectedSeller.manuallyClosed
                          ? "Bring Shop Online"
                          : "Switch Offline"}
                    </button>
                    <button
                      onClick={handleToggleStatus}
                      disabled={isUpdatingStatus}
                      className={cn("px-4 py-2.5 border rounded-xl text-xs font-bold transition-all shadow-sm", selectedSeller.isActive ? "bg-rose-50 text-rose-600 border-rose-100 hover:bg-rose-100" : "bg-emerald-50 text-emerald-600 border-emerald-100 hover:bg-emerald-100")}
                    >
                      {isUpdatingStatus ? "Updating..." : selectedSeller.isActive ? "Deactivate Shop" : "Activate Shop"}
                    </button>
                    <button
                      onClick={() => setSelectedSeller(null)}
                      className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-xl text-xs font-bold hover:bg-slate-200 transition-all"
                    >
                      Close
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default ActiveSellers;
