import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ShoppingBag,
  Store,
  Check,
  Pencil,
  Home,
  MapPin,
  ChevronRight,
  ChevronDown,
  Clock,
  IndianRupee,
  Wallet,
  Search,
  X,
  Loader2,
  Navigation,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import MapPicker from "@/shared/components/MapPicker";
import { customerApi } from "../../services/customerApi";

const DEFAULT_COORDS = { lat: 17.7833, lng: 80.85 };
const WEIGHT_OPTIONS = ["Up to 1 kg", "1-3 kg", "3-5 kg", "5-10 kg", "10-25 kg", "25 kg+"];

const calculateHaversineKm = (lat1, lon1, lat2, lon2) => {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return 2.0;
  }
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
};

const parseItemsSummary = (text) => {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\d+[.)\-\s]+/, "").trim())
    .filter(Boolean);
  return {
    count: lines.length,
    preview: lines.map((l) => l.replace(/\s*[-–—]\s*/g, " ")).join(", "),
  };
};

const formatCompactEta = (fareQuote, distanceKm) => {
  const raw = fareQuote?.eta?.label;
  if (raw) {
    return String(raw)
      .replace(/\s*mins$/i, " min")
      .replace(/\s*[-–]\s*/g, "–");
  }
  const low = Math.max(5, Math.round((Number(distanceKm) || 2.0) * 4.5));
  const high = low + 8;
  return `${low}–${high} min`;
};

const TopGreenWave = () => (
  <svg
    viewBox="0 0 400 72"
    preserveAspectRatio="none"
    aria-hidden="true"
    className="absolute top-0 right-0 w-full h-[76px] pointer-events-none select-none z-0"
  >
    <path
      d="M150,0 C205,22 255,54 335,44 C368,40 388,30 400,20 L400,0 Z"
      fill="#86efac"
      fillOpacity="0.55"
    />
    <path
      d="M210,0 C260,18 308,42 365,30 C382,26 392,20 400,14 L400,0 Z"
      fill="#22c55e"
      fillOpacity="0.55"
    />
  </svg>
);

const BottomGreenWave = () => (
  <svg
    viewBox="0 0 400 32"
    preserveAspectRatio="none"
    aria-hidden="true"
    className="w-full h-7 block shrink-0 pointer-events-none select-none"
  >
    <path
      d="M0,18 C85,2 175,30 275,14 C330,5 370,7 400,16 L400,32 L0,32 Z"
      fill="#4ade80"
      fillOpacity="0.48"
    />
    <path
      d="M0,24 C105,6 205,32 308,14 C355,6 382,10 400,18 L400,32 L0,32 Z"
      fill="#16a34a"
    />
  </svg>
);

const ShopOrderFlow = ({
  navigate,
  shops = [],
  loadingShops = false,
  allAddresses = [],
  currentLocation,
  settings,
  user,
}) => {
  // Step 1: Select Shop / Other Shop + Items List
  // Step 2: Review summary, distance/time/fee, payment method & Confirm Order
  const [step, setStep] = useState(1);

  // Shop selection mode: "listed" | "other"
  const [shopMode, setShopMode] = useState("listed");
  const [selectedShopId, setSelectedShopId] = useState("");
  const [customShopName, setCustomShopName] = useState("");
  const [customShopLocation, setCustomShopLocation] = useState("");

  // Items details
  const [itemsText, setItemsText] = useState("");
  const [itemsCountOverride, setItemsCountOverride] = useState("");
  const [weight, setWeight] = useState("Up to 1 kg");
  const [instructions, setInstructions] = useState("");
  const [showItemOptions, setShowItemOptions] = useState(false);

  // Delivery address
  const [selectedAddressId, setSelectedAddressId] = useState("");
  const [mapAddress, setMapAddress] = useState(null);

  // Payment & submit
  const [paymentMode, setPaymentMode] = useState("COD");
  const [showPaymentMenu, setShowPaymentMenu] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Sheets & search
  const [showShopPicker, setShowShopPicker] = useState(false);
  const [shopSearch, setShopSearch] = useState("");
  const [showAddressPicker, setShowAddressPicker] = useState(false);
  const [showMapAddressPicker, setShowMapAddressPicker] = useState(false);

  // Fare quote
  const [fareQuote, setFareQuote] = useState(null);
  const [isQuoting, setIsQuoting] = useState(false);
  const hasAutoSelectedShopRef = useRef(false);

  const onlinePaymentOn = settings?.onlineEnabled !== false;
  useEffect(() => {
    if (!onlinePaymentOn && paymentMode === "ONLINE") {
      setPaymentMode("COD");
    }
  }, [onlinePaymentOn, paymentMode]);

  // Auto-select first open shop once loaded
  useEffect(() => {
    if (hasAutoSelectedShopRef.current) return;
    if (Array.isArray(shops) && shops.length > 0 && !selectedShopId) {
      hasAutoSelectedShopRef.current = true;
      const firstOpen = shops.find((s) => s.isOpen !== false) || shops[0];
      setSelectedShopId(firstOpen._id || firstOpen.id);
    }
  }, [shops, selectedShopId]);

  const addressOptions = useMemo(() => {
    const customMap = mapAddress
      ? [
          {
            _id: "shop_order_map_drop",
            id: "shop_order_map_drop",
            label: "Selected on Map",
            name: user?.name || "Customer",
            phone: user?.phone || user?.phoneNumber || "",
            fullAddress: mapAddress.address,
            address: mapAddress.address,
            city: mapAddress.city || "Aswapuram",
            location: { lat: mapAddress.lat, lng: mapAddress.lng },
          },
        ]
      : [];
    return [...customMap, ...allAddresses];
  }, [allAddresses, mapAddress, user]);

  // Default to first available delivery address
  useEffect(() => {
    if (!selectedAddressId && addressOptions.length > 0) {
      setSelectedAddressId(addressOptions[0]._id || addressOptions[0].id);
    }
  }, [addressOptions, selectedAddressId]);

  const selectedShop = useMemo(
    () =>
      shopMode === "listed"
        ? shops.find((s) => (s._id || s.id) === selectedShopId) || null
        : null,
    [shopMode, shops, selectedShopId],
  );

  const selectedAddress = useMemo(
    () =>
      addressOptions.find((a) => (a._id || a.id) === selectedAddressId) ||
      addressOptions[0] ||
      null,
    [addressOptions, selectedAddressId],
  );

  const selectedShopClosedMsg =
    selectedShop?.isOpen === false
      ? selectedShop.closedMessage || "This shop is closed right now."
      : "";

  const displayShopName =
    shopMode === "listed"
      ? selectedShop?.shopName || "Select a shop"
      : customShopName.trim() || "Other Local Shop";

  const displayShopLocality =
    shopMode === "listed"
      ? selectedShop?.locality || selectedShop?.address || "Aswapuram"
      : customShopLocation.trim() || "Aswapuram";

  const parsedItems = useMemo(() => parseItemsSummary(itemsText), [itemsText]);
  const derivedItemsCount = useMemo(() => {
    const manual = String(itemsCountOverride || "").trim();
    if (manual) return manual;
    return parsedItems.count > 0 ? String(parsedItems.count) : "1";
  }, [itemsCountOverride, parsedItems.count]);

  const filteredShops = useMemo(() => {
    const q = shopSearch.trim().toLowerCase();
    if (!q) return shops;
    return shops.filter(
      (s) =>
        String(s.shopName || "").toLowerCase().includes(q) ||
        String(s.locality || s.address || "").toLowerCase().includes(q),
    );
  }, [shops, shopSearch]);

  // Coordinates for quote & fallback distance
  const quotePickupCoords = useMemo(() => {
    const c = selectedShop?.location?.coordinates;
    if (Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])) {
      return { lat: c[1], lng: c[0] };
    }
    if (Number.isFinite(currentLocation?.latitude) && Number.isFinite(currentLocation?.longitude)) {
      return { lat: currentLocation.latitude, lng: currentLocation.longitude };
    }
    return DEFAULT_COORDS;
  }, [selectedShop, currentLocation?.latitude, currentLocation?.longitude]);

  const quoteDropCoords = useMemo(() => {
    const loc = selectedAddress?.location;
    if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lng))) {
      return { lat: Number(loc.lat), lng: Number(loc.lng) };
    }
    return DEFAULT_COORDS;
  }, [selectedAddress]);

  const quoteKey =
    step === 2 && selectedAddress
      ? `${shopMode}|${selectedShop?._id || ""}|${quotePickupCoords.lat},${quotePickupCoords.lng}|${quoteDropCoords.lat},${quoteDropCoords.lng}|${weight}`
      : "";

  useEffect(() => {
    if (!quoteKey) {
      setFareQuote(null);
      return undefined;
    }
    let cancelled = false;
    setIsQuoting(true);
    const timer = setTimeout(async () => {
      try {
        const res = await customerApi.quoteExpressFare({
          service: "shop_to_home",
          pickupAddress: { location: quotePickupCoords },
          address: { location: quoteDropCoords },
          sellerId: shopMode === "listed" ? selectedShop?._id || selectedShop?.id : undefined,
          weight,
        });
        if (!cancelled && res.data?.success) {
          setFareQuote(res.data.result);
        }
      } catch {
        if (!cancelled) setFareQuote(null);
      } finally {
        if (!cancelled) setIsQuoting(false);
      }
    }, 280);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);

  const serviceUnavailable = fareQuote?.serviceEnabled === false;
  const outsideRadius = fareQuote?.withinRadius === false;

  const fallbackDistance = useMemo(
    () =>
      calculateHaversineKm(
        quotePickupCoords.lat,
        quotePickupCoords.lng,
        quoteDropCoords.lat,
        quoteDropCoords.lng,
      ),
    [quotePickupCoords, quoteDropCoords],
  );

  const displayDistanceKm = fareQuote?.distanceKm ?? fallbackDistance;
  const displayTimeLabel = formatCompactEta(fareQuote, displayDistanceKm);
  const feeAmount = Number(fareQuote?.fare?.total);
  const displayFeeLabel = Number.isFinite(feeAmount)
    ? `₹${Math.round(feeAmount)}`
    : isQuoting
      ? "…"
      : "—";

  const handleNext = () => {
    if (shopMode === "listed") {
      if (!selectedShop) {
        toast.error("Please select a shop to continue");
        setShowShopPicker(true);
        return;
      }
      if (selectedShop.isOpen === false) {
        toast.error(
          `${selectedShop.closedMessage || "This shop is closed right now."} Please choose another shop.`,
        );
        return;
      }
    } else if (!customShopName.trim()) {
      toast.error("Please enter the shop name");
      return;
    }

    if (!itemsText.trim()) {
      toast.error("Please enter your items list");
      return;
    }

    setStep(2);
  };

  const handleConfirmOrder = async () => {
    const shopTitle =
      shopMode === "listed" ? selectedShop?.shopName || "" : customShopName.trim();
    if (!shopTitle) {
      toast.error("Please select a store or enter shop name");
      setStep(1);
      return;
    }
    if (shopMode === "listed" && selectedShop?.isOpen === false) {
      toast.error(
        `${selectedShop.closedMessage || "This shop is closed right now."} Please choose another shop.`,
      );
      setStep(1);
      return;
    }
    if (!itemsText.trim()) {
      toast.error("Please enter the shopping items");
      setStep(1);
      return;
    }
    if (!selectedAddress) {
      toast.error("Please select your delivery address");
      setShowAddressPicker(true);
      return;
    }
    if (serviceUnavailable) {
      toast.error("Shop delivery is temporarily unavailable right now.");
      return;
    }
    if (outsideRadius) {
      toast.error(
        `Outside service area (maximum ${fareQuote?.maxDistanceKm || ""} km). Please choose a closer address.`,
      );
      return;
    }

    setSubmitting(true);
    const toastId = toast.loading("Confirming your Athreya Express shop order...");

    try {
      const dropAddressData = {
        name: selectedAddress.name || user?.name || "Customer",
        phone: selectedAddress.phone || user?.phone || user?.phoneNumber || "",
        address: selectedAddress.fullAddress || selectedAddress.address,
        city: selectedAddress.city || "Aswapuram",
        location: selectedAddress.location || DEFAULT_COORDS,
      };

      const parcelDetailsText =
        `🏪 [SHOP TO HOME PICKUP]\n` +
        `🏪 Shop: ${shopTitle} (${displayShopLocality})\n` +
        `🛒 Items List: ${itemsText.trim()}${instructions.trim() ? ` | Instructions: ${instructions.trim()}` : ""}\n` +
        `🔢 Items: ${derivedItemsCount || "—"} | ⚖️ Weight: ${weight}\n` +
        `📥 Deliver to: ${dropAddressData.address}`;

      const payload = {
        sellerId: shopMode === "listed" ? selectedShop?._id || selectedShop?.id : undefined,
        pickupAddress: {
          name: shopTitle,
          phone: selectedShop?.phone || "",
          address: displayShopLocality,
          location: quotePickupCoords,
        },
        parcelDetails: parcelDetailsText,
        pickupType: "prepaid",
        billAmount: 0,
        address: dropAddressData,
        paymentMode,
        expressService: "shop_to_home",
        expressMeta: {
          shopName: shopTitle,
          shopLocality: shopMode === "listed" ? selectedShop?.locality || "" : customShopLocation.trim(),
          weight,
          itemsCount: derivedItemsCount,
        },
      };

      const res = await customerApi.placeCustomPickupOrder(payload);
      if (res.data?.success) {
        const orderObj = res.data.result?.order;
        const orderId = orderObj?.orderId;

        if (paymentMode === "ONLINE" && orderId) {
          try {
            const paymentRes = await customerApi.createPaymentOrder({
              orderRef: orderId,
              orderId,
            });
            if (paymentRes.data?.success && paymentRes.data.result?.redirectUrl) {
              window.location.href = paymentRes.data.result.redirectUrl;
              return;
            }
          } catch {
            toast.error("Order created. Please pay from order details page.", { id: toastId });
            navigate(`/orders/${orderId}`);
            return;
          }
        }

        toast.success("⚡ Shop order placed! Rider being assigned...", { id: toastId });
        navigate(`/orders/${orderId || ""}`);
      } else {
        throw new Error(res.data?.message || "Failed to place order");
      }
    } catch (err) {
      toast.error(
        err?.response?.data?.message || err?.message || "Failed to place order. Please try again.",
        { id: toastId },
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-white overflow-hidden font-sans">
      <TopGreenWave />

      {/* Top Bar with Floating Back Arrow */}
      <div className="relative z-10 flex items-center px-4 pt-4 pb-1 shrink-0 max-w-lg w-full mx-auto">
        <button
          type="button"
          onClick={() => (step === 2 ? setStep(1) : navigate("/"))}
          aria-label="Go back"
          className="h-11 w-11 rounded-full bg-white text-slate-900 shadow-[0_3px_12px_rgba(15,23,42,0.09)] border border-slate-100 flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
        >
          <ArrowLeft className="h-5 w-5" strokeWidth={2.5} />
        </button>
      </div>

      {/* Main Scrollable Body */}
      <div className="relative z-10 flex-1 overflow-y-auto px-4 pt-2 pb-4">
        <div className="max-w-lg mx-auto">
          {/* Header Title */}
          <div className="flex flex-col items-center text-center mb-5">
            <div className="flex items-center justify-center gap-2.5">
              <ShoppingBag
                className="h-8 w-8 text-[#16a34a] shrink-0"
                strokeWidth={2.4}
              />
              <h1 className="text-[28px] sm:text-[30px] font-black tracking-tight text-slate-950 leading-tight">
                Shop Order
              </h1>
            </div>
            {step === 1 && (
              <p className="mt-2 text-[14.5px] font-medium text-slate-700">
                Order from local shops &amp; get it delivered
              </p>
            )}
          </div>

          {/* ===================================================
              STEP 1: SELECT SHOP / OTHER SHOP + ITEMS LIST
          =================================================== */}
          {step === 1 && (
            <div className="space-y-4">
              {/* Two Big Toggle Cards */}
              <div className="grid grid-cols-2 gap-3">
                {/* Select Shop (Listed) */}
                <button
                  type="button"
                  onClick={() => setShopMode("listed")}
                  className={`relative rounded-[20px] px-3 py-5 flex flex-col items-center justify-center text-center transition-all cursor-pointer active:scale-[0.98] ${
                    shopMode === "listed"
                      ? "bg-gradient-to-b from-[#17b848] to-[#007a28] text-white shadow-[0_10px_24px_rgba(0,122,40,0.28)] border border-transparent"
                      : "bg-white text-slate-900 border border-slate-200/90 shadow-[0_3px_12px_rgba(15,23,42,0.04)] hover:border-emerald-300"
                  }`}
                >
                  <span
                    className={`absolute top-2.5 right-2.5 h-6 w-6 rounded-full flex items-center justify-center ${
                      shopMode === "listed"
                        ? "bg-white text-[#16a34a]"
                        : "border-2 border-slate-900 bg-white"
                    }`}
                  >
                    {shopMode === "listed" && <Check className="h-3.5 w-3.5" strokeWidth={3.5} />}
                  </span>

                  <Store
                    className={`h-9 w-9 mb-2 ${
                      shopMode === "listed" ? "text-white" : "text-slate-900"
                    }`}
                    strokeWidth={2.2}
                  />
                  <div className="text-[17px] font-black leading-tight">
                    Select Shop
                  </div>
                  <div
                    className={`mt-1 text-[12px] font-semibold leading-snug max-w-[140px] ${
                      shopMode === "listed" ? "text-emerald-50" : "text-slate-600"
                    }`}
                  >
                    From Athreya Listed Shops
                  </div>
                </button>

                {/* Other Shop (Custom) */}
                <button
                  type="button"
                  onClick={() => setShopMode("other")}
                  className={`relative rounded-[20px] px-3 py-5 flex flex-col items-center justify-center text-center transition-all cursor-pointer active:scale-[0.98] ${
                    shopMode === "other"
                      ? "bg-gradient-to-b from-[#17b848] to-[#007a28] text-white shadow-[0_10px_24px_rgba(0,122,40,0.28)] border border-transparent"
                      : "bg-white text-slate-900 border border-slate-200/90 shadow-[0_3px_12px_rgba(15,23,42,0.04)] hover:border-emerald-300"
                  }`}
                >
                  <span
                    className={`absolute top-2.5 right-2.5 h-6 w-6 rounded-full flex items-center justify-center ${
                      shopMode === "other"
                        ? "bg-white text-[#16a34a]"
                        : "border-2 border-slate-900 bg-white"
                    }`}
                  >
                    {shopMode === "other" && <Check className="h-3.5 w-3.5" strokeWidth={3.5} />}
                  </span>

                  <Store
                    className={`h-9 w-9 mb-2 ${
                      shopMode === "other" ? "text-white" : "text-slate-900"
                    }`}
                    strokeWidth={2.2}
                  />
                  <div className="text-[17px] font-black leading-tight">
                    Other Shop
                  </div>
                  <div
                    className={`mt-1 text-[12px] font-semibold leading-snug max-w-[140px] ${
                      shopMode === "other" ? "text-emerald-50" : "text-slate-600"
                    }`}
                  >
                    Order from Any Local Shop
                  </div>
                </button>
              </div>

              {/* Shop Picker / Custom Shop Inputs */}
              {shopMode === "listed" ? (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setShowShopPicker(true)}
                    className="w-full flex items-center gap-3 rounded-[18px] bg-white border border-slate-200/90 shadow-[0_3px_12px_rgba(15,23,42,0.05)] px-3.5 py-2.5 text-left hover:border-emerald-400 transition-colors cursor-pointer"
                  >
                    <div className="h-9 w-9 rounded-xl bg-emerald-50 flex items-center justify-center shrink-0">
                      <Store className="h-5 w-5 text-[#16a34a]" strokeWidth={2.2} />
                    </div>
                    <div className="min-w-0 flex-1">
                      {loadingShops ? (
                        <div className="flex items-center gap-2 text-[13.5px] font-semibold text-slate-500">
                          <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                          <span>Loading shops…</span>
                        </div>
                      ) : selectedShop ? (
                        <>
                          <div className="text-[15px] font-black text-slate-900 truncate flex items-center gap-2">
                            <span className="truncate">{selectedShop.shopName}</span>
                            <span
                              className={`text-[10.5px] font-black uppercase px-1.5 py-0.5 rounded-full shrink-0 ${
                                selectedShop.isOpen === false
                                  ? "bg-rose-100 text-rose-700"
                                  : "bg-emerald-100 text-emerald-700"
                              }`}
                            >
                              {selectedShop.isOpen === false ? "Closed" : "Open"}
                            </span>
                          </div>
                          <div className="text-[12.5px] font-medium text-slate-500 truncate">
                            {selectedShop.locality || selectedShop.address || "Aswapuram"}
                          </div>
                        </>
                      ) : (
                        <div className="text-[14.5px] font-bold text-slate-600">
                          Tap to choose a shop
                        </div>
                      )}
                    </div>
                    <ChevronDown className="h-5 w-5 text-slate-600 shrink-0" />
                  </button>

                  {selectedShopClosedMsg && (
                    <div
                      role="alert"
                      className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] font-bold text-rose-700"
                    >
                      {selectedShopClosedMsg} Please choose another shop or switch to Other Shop.
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={customShopName}
                    onChange={(e) => setCustomShopName(e.target.value)}
                    placeholder="Shop Name (e.g. Sri Balaji Kirana) *"
                    className="w-full h-11 rounded-[14px] border border-slate-200 bg-white px-3.5 text-[14px] font-semibold text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a] focus:ring-2 focus:ring-emerald-100"
                  />
                  <input
                    type="text"
                    value={customShopLocation}
                    onChange={(e) => setCustomShopLocation(e.target.value)}
                    placeholder="Shop Street / Area (e.g. Market Road)"
                    className="w-full h-11 rounded-[14px] border border-slate-200 bg-white px-3.5 text-[14px] font-semibold text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a] focus:ring-2 focus:ring-emerald-100"
                  />
                </div>
              )}

              {/* Items List Card */}
              <div className="rounded-[22px] bg-white border border-slate-200/80 shadow-[0_4px_18px_rgba(15,23,42,0.06)] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Pencil className="h-5 w-5 text-[#16a34a]" strokeWidth={2.4} />
                    <h2 className="text-[18px] font-black text-slate-950 tracking-tight">
                      Items List
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowItemOptions((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[12px] font-bold text-slate-500 hover:text-[#16a34a] cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>{showItemOptions ? "Hide" : "Weight / Note"}</span>
                  </button>
                </div>

                <textarea
                  rows={4}
                  value={itemsText}
                  onChange={(e) => setItemsText(e.target.value)}
                  placeholder={"1. Sugar – 2 kg\n2. Oil – 1 L\n3. Atta – 5 kg"}
                  className="w-full rounded-[16px] border border-slate-200 bg-white px-3.5 py-3 text-[15px] font-semibold text-slate-900 leading-relaxed placeholder:text-slate-400 outline-none focus:border-[#16a34a] focus:ring-2 focus:ring-emerald-100 resize-none"
                />

                {showItemOptions && (
                  <div className="pt-1 space-y-2.5 border-t border-slate-100">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11.5px] font-bold text-slate-600 mb-1">
                          No. of Items
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={itemsCountOverride}
                          onChange={(e) => setItemsCountOverride(e.target.value)}
                          placeholder={parsedItems.count > 0 ? String(parsedItems.count) : "Auto"}
                          className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-[13.5px] font-bold text-slate-900 outline-none focus:border-[#16a34a]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11.5px] font-bold text-slate-600 mb-1">
                          Approx. Weight
                        </label>
                        <select
                          value={weight}
                          onChange={(e) => setWeight(e.target.value)}
                          className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-[13.5px] font-bold text-slate-900 outline-none focus:border-[#16a34a]"
                        >
                          {WEIGHT_OPTIONS.map((w) => (
                            <option key={w} value={w}>
                              {w}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <input
                      type="text"
                      value={instructions}
                      onChange={(e) => setInstructions(e.target.value)}
                      placeholder="Special instructions (optional)…"
                      className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-[13.5px] text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a]"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ===================================================
              STEP 2: SUMMARY, FEE, PAYMENT & CONFIRM
          =================================================== */}
          {step === 2 && (
            <div className="space-y-3">
              {/* 1. Selected Shop Card */}
              <button
                type="button"
                onClick={() => setStep(1)}
                className="w-full flex items-center gap-3 rounded-[18px] bg-white border border-slate-200/80 shadow-[0_3px_12px_rgba(15,23,42,0.05)] px-3.5 py-3 text-left hover:border-emerald-300 transition-colors cursor-pointer"
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 shrink-0">
                  <Store className="h-7 w-7 text-[#16a34a]" strokeWidth={2.2} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[17px] font-black text-slate-950 truncate leading-tight">
                    {displayShopName}
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-[13.5px] font-semibold text-slate-700 truncate">
                    <MapPin className="h-4 w-4 text-[#16a34a] fill-[#16a34a]/20 shrink-0" />
                    <span className="truncate">{displayShopLocality}</span>
                  </div>
                </div>
                <span className="h-7 w-7 rounded-full bg-[#16a34a] text-white flex items-center justify-center shrink-0">
                  <Check className="h-4 w-4" strokeWidth={3.2} />
                </span>
              </button>

              {/* 2. Deliver to (Your Address) Card */}
              <button
                type="button"
                onClick={() => setShowAddressPicker(true)}
                className="w-full flex items-center gap-3 rounded-[18px] bg-[#effbf1] border border-[#cdeed2] shadow-[0_2px_10px_rgba(22,163,74,0.06)] px-3.5 py-3 text-left hover:border-[#86efac] transition-colors cursor-pointer"
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/80 shrink-0">
                  <Home className="h-7 w-7 text-[#16a34a]" strokeWidth={2.2} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[15.5px] font-black text-slate-950 leading-tight">
                    Deliver to (Your Address)
                  </div>
                  <div className="mt-0.5 text-[13px] font-medium text-slate-700 truncate">
                    {selectedAddress
                      ? selectedAddress.fullAddress || selectedAddress.address
                      : "Tap to select delivery address"}
                  </div>
                </div>
                <ChevronRight className="h-5 w-5 text-slate-900 shrink-0" strokeWidth={2.6} />
              </button>

              {/* 3. Items Summary Card */}
              <button
                type="button"
                onClick={() => setStep(1)}
                className="w-full flex items-center gap-3 rounded-[18px] bg-white border border-slate-200/80 shadow-[0_3px_12px_rgba(15,23,42,0.05)] px-3.5 py-3 text-left hover:border-emerald-300 transition-colors cursor-pointer"
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 shrink-0">
                  <Pencil className="h-6 w-6 text-[#16a34a]" strokeWidth={2.4} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[16px] font-black text-slate-950 leading-tight">
                    Items: {derivedItemsCount}
                  </div>
                  <div className="mt-0.5 text-[13px] font-medium text-slate-700 truncate">
                    {parsedItems.preview || itemsText.trim()}
                  </div>
                </div>
                <span className="h-7 w-7 rounded-full bg-[#16a34a] text-white flex items-center justify-center shrink-0">
                  <Check className="h-4 w-4" strokeWidth={3.2} />
                </span>
              </button>

              {/* 4. Metrics Bar (Distance / Time / Delivery Fee) */}
              <div className="grid grid-cols-3 rounded-[20px] bg-[#eaf9ec] border border-[#cdeed2] py-3 px-1">
                <div className="flex flex-col items-center justify-center px-2 border-r border-[#c8eacc]">
                  <MapPin
                    className="h-6 w-6 text-[#16a34a] fill-[#16a34a]/20 mb-1"
                    strokeWidth={2.2}
                  />
                  <div className="text-[16.5px] font-black text-slate-950 leading-tight whitespace-nowrap">
                    {Number(displayDistanceKm).toFixed(1)} km
                  </div>
                  <div className="text-[12px] font-semibold text-slate-600 mt-0.5">
                    Distance
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center px-2 border-r border-[#c8eacc]">
                  <Clock className="h-6 w-6 text-[#eab308] mb-1" strokeWidth={2.4} />
                  <div className="text-[15.5px] font-black text-slate-950 leading-tight whitespace-nowrap">
                    {displayTimeLabel}
                  </div>
                  <div className="text-[12px] font-semibold text-slate-600 mt-0.5">
                    Time
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center px-2">
                  <IndianRupee className="h-6 w-6 text-[#eab308] mb-1" strokeWidth={2.6} />
                  <div className="text-[16.5px] font-black text-slate-950 leading-tight whitespace-nowrap">
                    {displayFeeLabel}
                  </div>
                  <div className="text-[12px] font-semibold text-slate-600 mt-0.5">
                    Delivery Fee
                  </div>
                </div>
              </div>

              {/* Service / Radius Alerts */}
              {serviceUnavailable && (
                <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-[13px] font-bold text-rose-700">
                  Shop delivery is temporarily unavailable. Please try another service.
                </div>
              )}

              {outsideRadius && (
                <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-[13px] font-bold text-rose-700">
                  Outside service area (maximum {fareQuote?.maxDistanceKm} km). Choose a closer address.
                </div>
              )}

              {/* 5. Payment Method Selector */}
              <div>
                <button
                  type="button"
                  onClick={() => onlinePaymentOn && setShowPaymentMenu((prev) => !prev)}
                  className="w-full flex items-center gap-3 rounded-[18px] bg-white border border-slate-200/90 shadow-[0_3px_12px_rgba(15,23,42,0.05)] px-3.5 py-3 text-left hover:border-emerald-300 transition-colors cursor-pointer"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 shrink-0">
                    <Wallet className="h-6 w-6 text-[#16a34a]" strokeWidth={2.2} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[16px] font-black text-slate-950 leading-tight">
                      Payment Method
                    </div>
                    <div className="text-[13.5px] font-medium text-slate-700 mt-0.5">
                      {paymentMode === "ONLINE" ? "Online Payment" : "Cash to Rider (COD)"}
                    </div>
                  </div>
                  <ChevronDown
                    className={`h-5 w-5 text-slate-900 shrink-0 transition-transform duration-200 ${
                      showPaymentMenu ? "rotate-180" : ""
                    }`}
                    strokeWidth={2.5}
                  />
                </button>

                {showPaymentMenu && onlinePaymentOn && (
                  <div className="mt-1.5 rounded-2xl bg-white border border-slate-200 shadow-lg overflow-hidden divide-y divide-slate-100">
                    {[
                      {
                        id: "COD",
                        title: "Cash to Rider (COD)",
                        desc: "Pay delivery fee when items arrive",
                      },
                      {
                        id: "ONLINE",
                        title: "Online Payment",
                        desc: "UPI, card or netbanking",
                      },
                    ].map((opt) => {
                      const active = paymentMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setPaymentMode(opt.id);
                            setShowPaymentMenu(false);
                          }}
                          className={`w-full flex items-center justify-between px-3.5 py-2.5 text-left cursor-pointer ${
                            active ? "bg-emerald-50/70" : "hover:bg-slate-50"
                          }`}
                        >
                          <div>
                            <div className="text-[14px] font-bold text-slate-900">{opt.title}</div>
                            <div className="text-[12px] text-slate-500">{opt.desc}</div>
                          </div>
                          {active && (
                            <span className="h-5 w-5 rounded-full bg-[#16a34a] text-white flex items-center justify-center shrink-0">
                              <Check className="h-3 w-3" strokeWidth={3} />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Sticky CTA + Green Wave */}
      <div className="relative z-20 bg-white pt-2 shrink-0">
        <div className="max-w-lg mx-auto px-4 pb-2.5">
          {step === 1 ? (
            <button
              type="button"
              onClick={handleNext}
              className="w-full h-[54px] rounded-full bg-gradient-to-b from-[#ffe23b] to-[#ffd000] hover:from-[#ffd91a] hover:to-[#f5c400] text-slate-950 font-black text-[18px] flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(255,208,0,0.42)] active:scale-[0.98] transition-all cursor-pointer"
            >
              <span>Next</span>
              <ArrowRight className="h-5 w-5 text-slate-950" strokeWidth={2.8} />
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting || serviceUnavailable || outsideRadius}
              onClick={handleConfirmOrder}
              className="w-full h-[54px] rounded-full bg-gradient-to-b from-[#ffe23b] to-[#ffd000] hover:from-[#ffd91a] hover:to-[#f5c400] disabled:opacity-60 text-slate-950 font-black text-[18px] flex items-center justify-center gap-2.5 shadow-[0_8px_20px_rgba(255,208,0,0.42)] active:scale-[0.98] transition-all cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin text-slate-950" />
                  <span>Confirming Order…</span>
                </>
              ) : (
                <>
                  <Check className="h-5 w-5 text-slate-950" strokeWidth={3.2} />
                  <span>Confirm Order</span>
                </>
              )}
            </button>
          )}
        </div>
        <BottomGreenWave />
      </div>

      {/* ===================================================
          SHOP PICKER SHEET
      =================================================== */}
      {showShopPicker && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-black/40 backdrop-blur-[1px]"
          onClick={() => setShowShopPicker(false)}
        >
          <div
            className="w-full max-w-lg mx-auto bg-white rounded-t-[28px] p-4 pb-6 shadow-2xl space-y-3 max-h-[82dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Store className="h-5 w-5 text-[#16a34a]" />
                <h2 className="text-[16.5px] font-black text-slate-900">Select Shop</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowShopPicker(false)}
                className="h-8 w-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={shopSearch}
                onChange={(e) => setShopSearch(e.target.value)}
                placeholder="Search shops in Aswapuram…"
                className="w-full h-11 rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-3 text-[14px] font-medium text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a]"
              />
            </div>

            <div className="overflow-y-auto divide-y divide-slate-100 flex-1">
              {loadingShops ? (
                <div className="py-8 flex items-center justify-center gap-2 text-slate-500 text-[14px]">
                  <Loader2 className="h-5 w-5 animate-spin text-[#16a34a]" />
                  Loading shops…
                </div>
              ) : filteredShops.length === 0 ? (
                <div className="py-8 text-center text-[13.5px] text-slate-500 space-y-2">
                  <p>No listed shops match your search.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setShopMode("other");
                      setShowShopPicker(false);
                      if (shopSearch.trim()) setCustomShopName(shopSearch.trim());
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-4 py-1.5 text-[13px] font-bold text-emerald-800 cursor-pointer"
                  >
                    Order from &ldquo;{shopSearch.trim() || "Other Shop"}&rdquo;
                  </button>
                </div>
              ) : (
                filteredShops.map((shop) => {
                  const id = shop._id || shop.id;
                  const active = id === selectedShopId;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setSelectedShopId(id);
                        setShopMode("listed");
                        setShowShopPicker(false);
                      }}
                      className={`w-full py-3 px-2 flex items-center gap-3 text-left rounded-xl transition-colors cursor-pointer ${
                        active ? "bg-emerald-50/80" : "hover:bg-slate-50"
                      }`}
                    >
                      <div
                        className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 ${
                          active ? "bg-[#16a34a] text-white" : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        <Store className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[14.5px] font-black text-slate-900 truncate">
                            {shop.shopName}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                              shop.isOpen === false
                                ? "bg-rose-100 text-rose-700"
                                : "bg-emerald-100 text-emerald-700"
                            }`}
                          >
                            {shop.isOpen === false ? "Closed" : "Open"}
                          </span>
                        </div>
                        <p className="text-[12.5px] text-slate-500 truncate mt-0.5">
                          {shop.locality || shop.address || "Aswapuram"}
                        </p>
                      </div>
                      {active && (
                        <span className="h-6 w-6 rounded-full bg-[#16a34a] text-white flex items-center justify-center shrink-0">
                          <Check className="h-3.5 w-3.5" strokeWidth={3} />
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================
          ADDRESS PICKER SHEET
      =================================================== */}
      {showAddressPicker && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-black/40 backdrop-blur-[1px]"
          onClick={() => setShowAddressPicker(false)}
        >
          <div
            className="w-full max-w-lg mx-auto bg-white rounded-t-[28px] p-4 pb-6 shadow-2xl space-y-3 max-h-[82dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Home className="h-5 w-5 text-[#16a34a]" />
                <h2 className="text-[16.5px] font-black text-slate-900">Deliver to</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowAddressPicker(false)}
                className="h-8 w-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setShowAddressPicker(false);
                setShowMapAddressPicker(true);
              }}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-50 border border-emerald-200 py-2.5 text-[13.5px] font-bold text-emerald-800 hover:bg-emerald-100 transition-colors cursor-pointer"
            >
              <MapPin className="h-4 w-4 text-[#16a34a]" />
              Select Delivery Address on Map
            </button>

            <div className="overflow-y-auto divide-y divide-slate-100 flex-1">
              {addressOptions.map((addr) => {
                const id = addr._id || addr.id;
                const active = id === selectedAddressId;
                const isCurrent = id === "current_location_temp";
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setSelectedAddressId(id);
                      setShowAddressPicker(false);
                    }}
                    className={`w-full py-3 px-2 flex items-start gap-3 text-left rounded-xl transition-colors cursor-pointer ${
                      active ? "bg-emerald-50/80" : "hover:bg-slate-50"
                    }`}
                  >
                    <div
                      className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                        active ? "bg-[#16a34a] text-white" : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {isCurrent ? <Navigation className="h-4 w-4" /> : <Home className="h-4 w-4" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] font-black text-slate-900 truncate">
                        {addr.label || addr.name || "Saved Address"}
                      </div>
                      <div className="text-[12.5px] text-slate-600 line-clamp-2 mt-0.5">
                        {addr.fullAddress || addr.address}
                      </div>
                    </div>
                    {active && (
                      <span className="h-6 w-6 rounded-full bg-[#16a34a] text-white flex items-center justify-center shrink-0 mt-1">
                        <Check className="h-3.5 w-3.5" strokeWidth={3} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Map picker for delivery address */}
      <MapPicker
        isOpen={showMapAddressPicker}
        onClose={() => setShowMapAddressPicker(false)}
        mode="point"
        title="Select Delivery Address"
        searchPlaceholder="Search delivery address…"
        confirmLabel="Deliver Here"
        initialLocation={
          selectedAddress?.location?.lat
            ? { lat: selectedAddress.location.lat, lng: selectedAddress.location.lng }
            : currentLocation?.latitude
              ? { lat: currentLocation.latitude, lng: currentLocation.longitude }
              : DEFAULT_COORDS
        }
        onConfirm={(result) => {
          setMapAddress(result);
          setSelectedAddressId("shop_order_map_drop");
        }}
      />
    </div>
  );
};

export default ShopOrderFlow;
