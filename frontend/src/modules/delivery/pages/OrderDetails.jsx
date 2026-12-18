import React, { useState, useEffect, useMemo, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useAuth } from "@/core/context/AuthContext";
import {
  Phone,
  MessageSquare,
  ChevronDown,
  ChevronRight,
  Navigation,
  Package,
  CheckCircle,
  Store,
  User,
  AlertTriangle,
  ShieldCheck,
  Camera,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import Button from "@/shared/components/ui/Button";
import Card from "@/shared/components/ui/Card";
import { toast } from "sonner";
import { deliveryApi } from "../services/deliveryApi";
import { getOrderTypeLabel } from "@/shared/utils/orderType";
import { Loader2 } from "lucide-react";
import DeliveryTrackingMap from "../components/DeliveryTrackingMap";
import DeliverySlideButton from "../components/DeliverySlideButton";
import OtpInput from "../components/OtpInput";
import ReturnPickupProofUpload from "../components/ReturnPickupProofUpload";
import {
  getCachedDeliveryPartnerLocation,
  getCurrentPositionWithCache,
} from "../utils/deliveryLastLocation";
import { createSocketTokenReader } from "@core/utils/authStorage";
import { STORAGE_KEYS } from "@core/utils/storage";
import { computeRiderEta } from "@/shared/utils/eta";
import {
  getOrderSocket,
  joinOrderRoom,
  leaveOrderRoom,
  onOrderStatusUpdate,
} from "@/core/services/orderSocket";

// Athreya Express orders (orderType "custom_pickup") have no seller shop to
// pick up from — the rider goes to the address the customer typed instead.
const getPickupLocation = (order) => {
  if (order?.orderType === "custom_pickup") {
    const loc = order?.pickupAddress?.location;
    return typeof loc?.lat === "number" && typeof loc?.lng === "number"
      ? loc
      : null;
  }
  const sellerCoords = order?.seller?.location?.coordinates;
  return Array.isArray(sellerCoords) && sellerCoords.length >= 2
    ? { lat: sellerCoords[1], lng: sellerCoords[0] }
    : null;
};

const getPublicStatusStage = (internalStep) => {
  if (internalStep >= 4) return 3;
  if (internalStep >= 3) return 2;
  return 1;
};

// Maps return backend status → 5-step UI
// Step 1: Accepted, navigate to customer
// Step 2: At customer, upload proof + customer OTP
// Step 3: In transit, navigate to seller
// Step 4: At seller, request seller OTP
// Step 5: Completed
const orderOfReturn = (s) => {
  if (!s || s === "none") return 1;
  const lower = s.toLowerCase();
  if (["returned", "qc_passed", "qc_failed", "refund_completed"].includes(lower)) return 5;
  if (lower === "return_drop_pending") return 4;
  if (lower === "return_in_transit") return 3;
  if (lower === "return_pickup_assigned") return 1;
  return 1; // return_approved also = 1
};

const PUBLIC_STATUS_STEPS = [
  { id: 1, label: "Confirmed" },
  { id: 2, label: "Out for Delivery" },
  { id: 3, label: "Delivered" },
];

const getPersistedRiderStep = (order) => {
  if (!order) return 1;

  // Handle Return Flow Steps (5-step UI)
  if (order.returnStatus && order.returnStatus !== "none") {
    const rs = order.returnStatus.toLowerCase();
    if (["returned", "qc_passed", "qc_failed", "refund_completed"].includes(rs)) return 5;
    if (rs === "return_drop_pending") return 4;
    if (rs === "return_in_transit") return 3;
    if (rs === "return_pickup_assigned" || rs === "return_approved") return 1;
  }

  const workflowStatus = String(order.workflowStatus || "").toUpperCase();
  const legacyStatus = String(order.status || "").toLowerCase();
  const riderStep = Number(order.deliveryRiderStep) || 0;

  if (
    riderStep >= 4 ||
    workflowStatus === "DELIVERED" ||
    legacyStatus === "delivered"
  ) {
    return 4;
  }

  if (
    riderStep >= 3 ||
    workflowStatus === "OUT_FOR_DELIVERY" ||
    legacyStatus === "out_for_delivery" ||
    order.outForDeliveryAt
  ) {
    return 3;
  }

  if (
    riderStep >= 2 ||
    workflowStatus === "PICKUP_READY" ||
    legacyStatus === "packed" ||
    order.pickupReadyAt
  ) {
    return 2;
  }

  return 1;
};

const mergeOrderUpdates = (prev, updated) => {
  if (!prev) return updated;
  if (!updated) return prev;

  const merged = { ...prev, ...updated };

  // If prev has populated objects, but updated has raw strings/IDs, preserve the populated objects from prev
  const populateFields = ["customer", "seller", "deliveryBoy", "returnDeliveryBoy"];
  for (const field of populateFields) {
    if (
      prev[field] &&
      typeof prev[field] === "object" &&
      updated[field] &&
      (typeof updated[field] === "string" || typeof updated[field] === "number")
    ) {
      merged[field] = prev[field];
    }
  }

  // Preserve items details if prev items is populated but updated has raw product strings
  if (
    prev.items &&
    prev.items.length > 0 &&
    updated.items &&
    updated.items.length > 0
  ) {
    const prevFirstItem = prev.items[0];
    const updatedFirstItem = updated.items[0];
    if (
      prevFirstItem &&
      prevFirstItem.product &&
      typeof prevFirstItem.product === "object" &&
      updatedFirstItem &&
      updatedFirstItem.product &&
      (typeof updatedFirstItem.product === "string" || typeof updatedFirstItem.product === "number")
    ) {
      merged.items = prev.items;
    }
  }

  return merged;
};

const OrderDetails = () => {
  const { orderId } = useParams();
  const { user } = useAuth();
  const [accepting, setAccepting] = useState(false);
  const navigate = useNavigate();
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState(1); // Internal rider flow: 1 pickup, 2 at store, 3 delivery, 4 delivered
  const [itemsExpanded, setItemsExpanded] = useState(false);
  const [isSlideComplete, setIsSlideComplete] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [showOtpInput, setShowOtpInput] = useState(false);
  const [showDropOtpInput, setShowDropOtpInput] = useState(false);
  const [showPickupOtpInput, setShowPickupOtpInput] = useState(false); // Athreya Express: OTP from sender at pickup
  const [pickupProofSubmitted, setPickupProofSubmitted] = useState(false);
  const [routeStats, setRouteStats] = useState(null);
  // Full-screen in-app navigation map (replaces opening Google Maps).
  const [isNavMapOpen, setIsNavMapOpen] = useState(false);
  const [clockTick, setClockTick] = useState(Date.now());
  const [shopBillImage, setShopBillImage] = useState("");
  const [isUploadingBill, setIsUploadingBill] = useState(false);
  const billFileInputRef = useRef(null);

  useEffect(() => {
    if (order?.shopBillImage) {
      setShopBillImage(order.shopBillImage);
    }
  }, [order]);

  const handleBillImageSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingBill(true);
    try {
      const { default: axiosInstance } = await import("@core/api/axios");
      const uploadForm = new FormData();
      uploadForm.append("file", file);
      const uploadRes = await axiosInstance.post("/media/upload", uploadForm, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      const url =
        uploadRes.data?.result?.url ||
        uploadRes.data?.data?.url ||
        uploadRes.data?.url;

      if (!url) {
        throw new Error("Invalid upload response");
      }

      await deliveryApi.uploadBillImage(order.orderId, url);
      setShopBillImage(url);
      setOrder((prev) => prev ? { ...prev, shopBillImage: url } : prev);
      toast.success("Shop bill photo uploaded successfully!");
    } catch (err) {
      console.error("Upload bill error", err);
      toast.error("Failed to upload bill photo: " + (err.message || "Unknown error"));
    } finally {
      setIsUploadingBill(false);
      if (billFileInputRef.current) billFileInputRef.current.value = "";
    }
  };

  const isReturn = order?.returnStatus && order.returnStatus !== "none";
  const isExpress = order?.orderType === "custom_pickup";
  // Shop to Home / Cargo to Home: the parcel comes from a shop or cargo office,
  // so the rider uploads a photo of the bill instead of asking the customer
  // for a pickup OTP.
  const usesBillPickup =
    isExpress && ["shop_to_home", "cargo_to_home"].includes(order?.expressService);
  const needsBillPhoto = !isExpress || usesBillPickup;

  // A delivery OTP was already sent to the customer (e.g. the app reloaded):
  // go straight back to the OTP entry boxes instead of asking the rider to
  // generate a new code, which would replace the one the customer has.
  useEffect(() => {
    if (!isReturn && step === 3 && order?.deliveryOtpPending) {
      setShowOtpInput(true);
    }
  }, [isReturn, step, order?.deliveryOtpPending]);

  useEffect(() => {
    const fetchOrderDetails = async () => {
      try {
        const response = await deliveryApi.getOrderDetails(orderId);
        const ord = response.data.result;
        setOrder(ord);

        setStep(getPersistedRiderStep(ord));
      } catch (error) {
        toast.error("Failed to fetch order details");
        navigate("/delivery/dashboard");
      } finally {
        setLoading(false);
      }
    };

    if (orderId) {
      fetchOrderDetails();
    }
  }, [orderId, navigate]);

  useEffect(() => {
    const iv = setInterval(() => setClockTick(Date.now()), 30000);
    return () => clearInterval(iv);
  }, []);

  // Listen for order:status:update — immediately hide map when delivered
  useEffect(() => {
    if (!orderId) return undefined;
    const getToken = createSocketTokenReader(STORAGE_KEYS.AUTH_DELIVERY);
    getOrderSocket(getToken);
    joinOrderRoom(orderId, getToken);

    const off = onOrderStatusUpdate(getToken, (payload) => {
      const ws = String(payload?.workflowStatus || "").toUpperCase();
      if (ws === "DELIVERED") {
        setStep(4);
        setOrder((prev) => prev ? { ...prev, status: "delivered", workflowStatus: "DELIVERED" } : prev);
      }
      if (ws === "CANCELLED") {
        // Customer / seller / admin cancelled while the rider was on it.
        setOrder((prev) => prev ? { ...prev, status: "cancelled", workflowStatus: "CANCELLED" } : prev);
        toast.error("This order was cancelled. You don't need to continue it.");
      }
    });

    return () => {
      off();
      leaveOrderRoom(orderId, getToken);
    };
  }, [orderId]);

  const steps = useMemo(() => {

    if (isReturn) {
      return [
        {
          id: 1,
          label: "Task Accepted",
          action: "NAVIGATE TO CUSTOMER",
          color: "bg-brand-500",
          bg: "bg-brand-50",
          text: "text-brand-600",
        },
        {
          id: 2,
          label: "At Customer",
          action: "UPLOAD PROOF & OTP",
          color: "bg-orange-500",
          bg: "bg-orange-50",
          text: "text-orange-600",
        },
        {
          id: 3,
          label: "In Transit",
          action: "NAVIGATE TO SELLER",
          color: "bg-purple-600",
          bg: "bg-purple-50",
          text: "text-purple-600",
        },
        {
          id: 4,
          label: "At Seller",
          action: "SELLER OTP VERIFY",
          color: "bg-green-600",
          bg: "bg-green-50",
          text: "text-green-600",
        },
        {
          id: 5,
          label: "Completed",
          action: "DONE",
          color: "bg-brand-700",
          bg: "bg-brand-50",
          text: "text-brand-700",
        },
      ];
    }

    return [
      {
        id: 1,
        label: isExpress ? "Navigate to Pickup" : "Navigate to Store",
        action: isExpress ? "ARRIVED AT PICKUP" : "ARRIVED AT STORE",
        color: "bg-black ",
        bg: "bg-brand-50",
        text: "text-brand-600",
      },
      {
        id: 2,
        label: isExpress ? "At Pickup Point" : "At Store",
        action: isExpress && !usesBillPickup ? "VERIFY PICKUP OTP" : "PICKED UP ORDER",
        color: "bg-orange-500",
        bg: "bg-orange-50",
        text: "text-orange-600",
      },
      {
        id: 3,
        label: "Start Delivery",
        action: "START DELIVERY",
        color: "bg-black ",
        bg: "bg-brand-50",
        text: "text-brand-600",
      },
      {
        id: 4,
        label: "Delivering",
        action: "DELIVERED",
        color: "bg-brand-700",
        bg: "bg-brand-50",
        text: "text-brand-700",
      },
    ];
  }, [order?.returnStatus, isExpress, usesBillPickup]);

  // For return flow: 5 steps map to 3 public stages
  // Steps 1-2 = Stage 1 (Return Assigned)
  // Steps 3-4 = Stage 2 (Out for Pickup)
  // Step 5    = Stage 3 (Return Received)
  const publicStatusStage = isReturn
    ? step >= 5 ? 3 : step >= 3 ? 2 : 1
    : getPublicStatusStage(step);
  const cachedRiderLocation = getCachedDeliveryPartnerLocation(30 * 60 * 1000);
  const destinationLocation = order?.address?.location;

  const summary = useMemo(() => {
    if (!order) {
      return {
        arrivalTimeText: "--",
        arrivingInText: "--",
        totalDistanceText: "—",
      };
    }

    if (publicStatusStage === 3) {
      return {
        arrivalTimeText: "Arrived",
        arrivingInText: isReturn ? "Return Complete" : "Delivered",
        totalDistanceText: "0 km",
      };
    }

    const riderLocation = routeStats?.rider || cachedRiderLocation;
    const sellerLocation = getPickupLocation(order);
    // Return: steps 1-2 navigate to customer, steps 3-4 navigate to seller
    const targetLocation = isReturn
      ? step <= 2
        ? destinationLocation
        : sellerLocation
      : step <= 2
        ? sellerLocation
        : destinationLocation;

    // A routed duration only describes the leg it was requested for. Ignore a
    // snapshot from the previous leg while the new one is still loading.
    const expectedPhase = step <= 2 ? "pickup" : "delivery";
    const route =
      routeStats && (!routeStats.phase || routeStats.phase === expectedPhase)
        ? {
            duration: routeStats.routeDurationSeconds,
            distanceMeters: routeStats.routeDistanceMeters,
            origin: routeStats.routeOrigin,
          }
        : null;

    // Live: counts down as the rider's GPS moves, instead of re-quoting the
    // duration from when the route was fetched (up to 10 min ago).
    return computeRiderEta({
      rider: riderLocation,
      dest: targetLocation,
      route,
      now: Date.now(),
    });
  }, [
    cachedRiderLocation,
    clockTick,
    destinationLocation,
    isReturn,
    order,
    publicStatusStage,
    routeStats,
    step,
  ]);

  const handleNextStep = async () => {
    const currentStep = steps[step - 1];

    try {
      // Return pickup flow: slide button only advances UI steps (1→2, 3→4)
      // OTP flows handle actual status transitions
      if (order?.returnStatus && order.returnStatus !== "none") {
        if (step === 1) {
          // Accepted → Arrived at Customer: just advance UI to show proof upload
          setStep(2);
          setIsSlideComplete(false);
          setDragX(0);
          window.scrollTo({ top: 0, behavior: "smooth" });
          toast.success("Mark: Arrived at customer. Upload proof to continue.");
          return;
        } else if (step === 3) {
          // In transit → Arrived at Seller: advance UI to show seller OTP
          setStep(4);
          setIsSlideComplete(false);
          setDragX(0);
          window.scrollTo({ top: 0, behavior: "smooth" });
          toast.success("Mark: Arrived at seller. Request OTP to complete.");
          return;
        } else {
          // Steps 2 and 4 are handled by OTP flows, not the slide button
          return;
        }
      } else {
        const location = await new Promise((resolve, reject) => {
          getCurrentPositionWithCache(resolve, reject, {
            // Store-arrival / pickup checks compare against the shop, so a
            // position minutes old (rider was still riding) must not be used.
            maxCacheAgeMs: 30 * 1000,
          });
        });

        if (step === 1) {
          const res = await deliveryApi.markArrivedAtStore(order.orderId, {
            lat: location.lat,
            lng: location.lng,
          });
          const updated = res.data.result;
          setOrder((prev) => mergeOrderUpdates(prev, updated));
          setStep(2);
          toast.success(`${currentStep.action} Confirmed!`);
        } else if (step === 2) {
          if (needsBillPhoto && !shopBillImage) {
            toast.error("Please upload the bill photo first.");
            setIsSlideComplete(false);
            setDragX(0);
            return;
          }
          const res = await deliveryApi.confirmPickup(order.orderId, {
            lat: location.lat,
            lng: location.lng,
          });
          const updated = res.data.result;
          setOrder((prev) => mergeOrderUpdates(prev, updated));
          setStep(3);
          toast.success(`${currentStep.action} Confirmed!`);
        } else if (step === 3) {
          setStep(4);
          toast.success(`${currentStep.action} Confirmed!`);
        } else {
          navigate(`/delivery/confirm-delivery/${order.orderId}`);
        }

        setIsSlideComplete(false);
        setDragX(0);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch (error) {
      console.error("Failed to update status", error);
      toast.error(
        error?.response?.data?.message || error?.message || "Failed to update status",
      );
      // Bring the slider back so the rider can try again.
      setIsSlideComplete(false);
      setDragX(0);
    }
  };

  // Navigation stays inside the app: open the live route map full-screen
  // instead of handing the rider off to the Google Maps app (they couldn't
  // find their way back to the order from there).
  const handleNavigate = () => {
    setIsNavMapOpen(true);
  };

  const handleRiderCancelOrder = async () => {
    const reason = window.prompt(
      "Why are you cancelling this order? This is recorded against your account.",
    );
    if (!reason || !reason.trim()) return;

    try {
      await deliveryApi.riderCancelOrder(orderId, { reason: reason.trim() });
      toast.success("Order cancelled — another rider will be found");
      navigate("/delivery/dashboard");
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to cancel order");
    }
  };

  const containerVariants = {
    hidden: { opacity: 0, y: 20 },
    visible: { opacity: 1, y: 0, transition: { duration: 0.4 } },
  };

  const handleOtpGenerated = (data) => {
    console.log("OTP generated successfully:", data);
    setShowOtpInput(true);
    toast.success("OTP sent to customer!");
  };

  const handleOtpGenerationError = (error) => {
    console.error("Failed to generate OTP:", error);
  };

  const handleOtpValidationSuccess = (data) => {
    let updatedOrder = data?.result || data?.data?.result;
    if (updatedOrder && updatedOrder.order) {
      updatedOrder = updatedOrder.order;
    }

    setShowOtpInput(false);
    setPickupProofSubmitted(false);
    setIsSlideComplete(false);
    setDragX(0);

    if (isReturn) {
      // Return pickup OTP → navigate to seller for drop-off
      setStep(3);
      if (updatedOrder) setOrder((prev) => mergeOrderUpdates(prev, updatedOrder));
      window.scrollTo({ top: 0, behavior: "smooth" });
      toast.success("✅ Pickup verified! Navigate to seller for drop-off.");
    } else {
      // Standard delivery OTP → order is delivered, hide map immediately
      setStep(4);
      if (updatedOrder) {
        setOrder((prev) => mergeOrderUpdates(prev, { ...updatedOrder, status: "delivered", workflowStatus: "DELIVERED" }));
      } else {
        setOrder((prev) => prev ? { ...prev, status: "delivered", workflowStatus: "DELIVERED" } : prev);
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
      toast.success("✅ Order delivered successfully!");
    }
  };

  const handleOtpValidationError = (error) => {
    console.error("OTP validation error:", error);
  };

  // Athreya Express: sender hands over the parcel only after reading the
  // rider a 4-digit code from their app.
  const handlePickupOtpGenerated = () => {
    setShowPickupOtpInput(true);
    toast.success("OTP sent to sender!");
  };

  const handlePickupOtpGenerationError = (error) => {
    console.error("Failed to generate pickup OTP:", error);
  };

  const handlePickupOtpValidationSuccess = (data) => {
    let updatedOrder = data?.result || data?.data?.result;
    if (updatedOrder && updatedOrder.order) {
      updatedOrder = updatedOrder.order;
    }

    setShowPickupOtpInput(false);
    setIsSlideComplete(false);
    setDragX(0);
    setStep(3);
    if (updatedOrder) setOrder((prev) => mergeOrderUpdates(prev, updatedOrder));
    window.scrollTo({ top: 0, behavior: "smooth" });
    toast.success("✅ Pickup verified! Head to the drop location.");
  };

  const handlePickupOtpValidationError = (error) => {
    console.error("Pickup OTP validation error:", error);
  };

  const handleAcceptReturn = async () => {
    try {
      setAccepting(true);
      const res = await deliveryApi.acceptReturnPickup(order.orderId);
      const updated = res.data.result;
      setOrder((prev) => mergeOrderUpdates(prev, updated));
      toast.success("Return pickup task accepted!");
      setStep(1);
    } catch (error) {
      console.error("Failed to accept return pickup", error);
      toast.error(error.response?.data?.message || "Failed to accept task");
    } finally {
      setAccepting(false);
    }
  };

  // Check if current rider is assigned to this return
  const isAssignedRider = useMemo(() => {
    if (!order || !user) return false;
    if (!isReturn) return true; // Standard orders are handled differently/already assigned to someone

    const returnRiderId = order.returnDeliveryBoy?._id || order.returnDeliveryBoy;
    return String(returnRiderId) === String(user._id);
  }, [order, user, isReturn]);

  const isReturnWaitAccept = useMemo(() => {
    if (!order) return false;
    const isReturn = order.returnStatus && order.returnStatus !== "none";
    return isReturn && !order.returnDeliveryBoy;
  }, [order]);

  // Determine current phase for map
  // Return: steps 1-2 = navigate to customer (pickup), steps 3-4 = navigate to seller (delivery)
  const currentPhase = isReturn ? (step <= 2 ? "pickup" : "delivery") : step <= 2 ? "pickup" : "delivery";

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white">
        <Loader2 className="animate-spin text-primary" size={48} />
      </div>
    );
  }

  if (!order) return null;

  const orderShortId =
    typeof order.orderId === "string" ? order.orderId.slice(-8) : order.orderId;

  // Cancelled (by the customer, the shop or admin): nothing left to do — show
  // that plainly instead of pickup / delivery steps that would only fail.
  const isCancelledOrder =
    !isReturn &&
    (String(order.workflowStatus || "").toUpperCase() === "CANCELLED" ||
      String(order.status || "").toLowerCase() === "cancelled");
  if (isCancelledOrder) {
    const by = String(order.cancelledBy || "").toLowerCase();
    const byText =
      by === "customer" ? "by the customer" : by === "seller" ? "by the shop" : by === "admin" ? "by admin" : "";
    const reason = order.cancelReason || order.cancellationReason || "";
    return (
      <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white font-sans">
        <div className="bg-white/85 backdrop-blur-md sticky top-0 z-30 px-4 py-3 flex items-center border-b border-slate-100">
          <Button variant="ghost" size="icon" onClick={() => navigate(-1)} className="mr-2">
            <ChevronDown className="rotate-90 text-slate-800" size={24} />
          </Button>
          <div className="min-w-0">
            <h1 className="text-base font-bold text-slate-800">Order #{orderShortId}</h1>
            <p className="text-[13px] font-bold text-primary">{isReturn ? "Return Pickup" : getOrderTypeLabel(order)}</p>
          </div>
        </div>
        <div className="p-4 max-w-2xl mx-auto">
          <Card className="p-6 rounded-3xl border border-rose-100 bg-rose-50 text-center space-y-3">
            <AlertTriangle className="mx-auto text-rose-600" size={40} />
            <h2 className="text-lg font-black text-rose-700">Order cancelled {byText}</h2>
            {reason && <p className="text-[15px] text-rose-800">Reason: {reason}</p>}
            <p className="text-[14px] text-slate-700">
              You don't need to pick up or deliver this order. It stays in your Order History under "Cancelled".
            </p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center pt-2">
              <button
                onClick={() => navigate("/delivery/dashboard", { replace: true })}
                className="px-5 py-3 rounded-2xl bg-slate-900 text-white font-bold"
              >
                Back to Dashboard
              </button>
              <button
                onClick={() => navigate("/delivery/history")}
                className="px-5 py-3 rounded-2xl bg-white border border-slate-200 text-slate-800 font-bold"
              >
                Order History
              </button>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white pb-28 font-sans">
      {/* Header */}
      <div className="bg-white/85 backdrop-blur-md sticky top-0 z-30 px-4 py-3 flex items-center justify-between border-b border-slate-100">
        <div className="flex items-center">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => navigate(-1)}
            className="mr-2"
          >
            <ChevronDown className="rotate-90 text-slate-800" size={24} />
          </Button>
          <div className="min-w-0">
            <h1 className="text-base font-bold text-slate-800">Order #{orderShortId}</h1>
            <p className="text-[13px] font-bold text-primary">{isReturn ? "Return Pickup" : getOrderTypeLabel(order)}</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
        {!isReturn && isAssignedRider && step <= 2 && (
          <button
            onClick={handleRiderCancelOrder}
            className="text-[13.5px] font-bold text-rose-600 uppercase tracking-wide hover:underline"
          >
            Cancel Order
          </button>
        )}
        <div className="flex flex-col items-end">
          <span
            className={`text-[14px] font-bold px-3 py-1.5 rounded-full uppercase tracking-wide ${publicStatusStage === 1
                ? "bg-brand-100 text-brand-700"
                : publicStatusStage === 2
                  ? "bg-amber-100 text-amber-700"
                  : "bg-brand-100 text-brand-700"
              }`}
          >
            {isReturn ? (
              publicStatusStage === 1 ? "Return Assigned" :
                publicStatusStage === 2 ? "Out for Pickup" :
                  "Return Received"
            ) : (
              publicStatusStage === 1 ? "Confirmed" :
                publicStatusStage === 2 ? "Out for Delivery" :
                  "Delivered"
            )}
          </span>
          {(order.payment?.method?.toLowerCase() === "cash" ||
            order.payment?.method?.toLowerCase() === "cod") &&
            !isReturn &&
            step < 4 && (
              <span className={`mt-1 text-white text-[13.5px] font-black px-2 py-0.5 rounded shadow-sm animate-pulse bg-orange-600`}>
                COLLECT CASH: ₹{Math.max(0, (order.pricing?.total || 0) - (order.pricing?.walletAmount || 0))}
              </span>
            )}
        </div>
        </div>
      </div>

      <div className="max-w-2xl mx-auto px-4 py-4 space-y-4">
        {/* Acceptance Guard for Returns */}
        <AnimatePresence>
          {isReturnWaitAccept && (
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 1.1 }}
              className="bg-black  rounded-[32px] p-8 text-white shadow-xl relative overflow-hidden mb-6"
            >
              <div className="absolute -top-10 -right-10 w-40 h-40 bg-white/10 rounded-full blur-3xl" />
              <div className="absolute -bottom-10 -left-10 w-40 h-40 bg-brand-400/20 rounded-full blur-3xl" />

              <div className="relative z-10 flex flex-col items-center text-center space-y-6">
                <div className="w-16 h-16 bg-white/20 rounded-2xl flex items-center justify-center backdrop-blur-md">
                  <Package className="text-white" size={32} />
                </div>
                <div>
                  <h2 className="text-2xl font-black mb-1 uppercase tracking-tight text-white">
                    New Return Task
                  </h2>
                  <p className="text-brand-100 text-[16px] font-medium leading-relaxed">
                    Pick up product from customer and deliver back to seller.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-4 w-full pt-4">
                  <div className="bg-white/10 rounded-2xl p-4 backdrop-blur-sm border border-white/10">
                    <p className="text-[13.5px] uppercase font-bold text-brand-200 mb-1">
                      Earnings
                    </p>
                    <p className="text-xl font-black text-white">
                      ₹{order.returnDeliveryCommission || 0}
                    </p>
                  </div>
                  <div className="bg-white/10 rounded-2xl p-4 backdrop-blur-sm border border-white/10">
                    <p className="text-[13.5px] uppercase font-bold text-brand-200 mb-1">
                      Distance
                    </p>
                    <p className="text-xl font-black text-white">
                      {summary.totalDistanceText}
                    </p>
                  </div>
                </div>

                {/* Product Detail List */}
                <div className="w-full space-y-3 pt-2">
                  <p className="text-[13.5px] uppercase font-bold text-brand-200 text-left px-1">
                    Items to pick up
                  </p>
                  <div className="space-y-2 max-h-40 overflow-y-auto pr-1 custom-scrollbar-dark text-left">
                    {(order.returnItems || order.items)?.map((item, i) => (
                      <div key={i} className="flex items-center gap-3 bg-white/10 p-2 rounded-xl border border-white/5">
                        <div className="h-12 w-12 rounded-lg bg-white overflow-hidden flex-shrink-0">
                          <img
                            src={item.image || (item.product?.mainImage) || "/placeholder.png"}
                            alt={item.name}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-[16px] font-bold text-white truncate">{item.name}</p>
                          <p className="text-[13.5px] text-brand-200 font-medium">Qty: {item.quantity}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                  {order.returnReason && (
                    <div className="bg-brand-900/30 rounded-xl p-3 border border-brand-400/20 text-left">
                      <p className="text-[13.5px] uppercase font-bold text-brand-200 mb-1">Reason for return</p>
                      <p className="text-[14px] text-white leading-relaxed line-clamp-2">{order.returnReason}</p>
                      {order.returnReasonDetail && (
                        <p className="text-[13.5px] text-brand-100 italic mt-1 line-clamp-2">"{order.returnReasonDetail}"</p>
                      )}

                      {order.returnImages?.length > 0 && (
                        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
                          {order.returnImages.map((img, idx) => (
                            <img key={idx} src={img} alt={`Return Proof ${idx}`} className="w-10 h-10 rounded-lg object-cover border border-white/20 shrink-0" />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="w-full pt-4">
                  <Button
                    loading={accepting}
                    onClick={handleAcceptReturn}
                    className="w-full bg-white text-brand-700 hover:bg-slate-50 h-14 rounded-2xl font-black text-lg shadow-lg border-none"
                  >
                    ACCEPT TASK
                  </Button>
                </div>
              </div>
            </motion.div>
          )}

          {isReturn && order.returnDeliveryBoy && !isAssignedRider && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="bg-red-50 rounded-2xl p-4 border border-red-100 flex items-center text-red-700 mb-6"
            >
              <AlertTriangle className="mr-3" size={20} />
              <p className="font-bold text-[16px]">
                This task has been accepted by another partner.
              </p>
            </motion.div>
          )}
        </AnimatePresence>


        {/* Map Section - Hidden when completed */}
        {(isReturn ? step < 5 : step < 4) && (!isReturn || isAssignedRider) && !isNavMapOpen && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="rounded-3xl overflow-hidden shadow-lg border border-slate-200/50 bg-white"
          >
            <div className="h-[340px] sm:h-[420px]">
              <DeliveryTrackingMap
                orderId={orderId}
                phase={currentPhase}
                order={order}
                onRouteStatsChange={setRouteStats}
                onNavigate={handleNavigate}
              />
            </div>
          </motion.div>
        )}

        {/* Full-screen in-app navigation. Only one map instance is mounted at a
            time, so GPS tracking / location posts never run twice. */}
        {isNavMapOpen && (
          <div className="fixed inset-0 z-[700] flex flex-col bg-white">
            <div className="flex items-center gap-3 border-b border-slate-200 bg-white px-3 py-3 shadow-sm">
              <button
                type="button"
                onClick={() => setIsNavMapOpen(false)}
                className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white"
              >
                ‹ Back to order
              </button>
              <p className="truncate text-sm font-bold text-slate-700">
                Order #{String(order?.orderId || orderId).slice(-8)}
              </p>
            </div>
            <div className="relative flex-1">
              <DeliveryTrackingMap
                orderId={orderId}
                phase={currentPhase}
                order={order}
                onRouteStatsChange={setRouteStats}
                mode="navigate"
              />
            </div>
          </div>
        )}

        {publicStatusStage === 3 ? (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-emerald-50 rounded-3xl p-4 shadow-sm border border-emerald-200 flex items-center gap-3"
          >
            <div className="h-11 w-11 bg-emerald-100 rounded-xl flex items-center justify-center text-emerald-600">
              <CheckCircle size={22} />
            </div>
            <div>
              <p className="text-xl font-black text-emerald-800 leading-tight">
                {isReturn ? "Return completed" : "Order delivered"}
              </p>
              <p className="text-[14px] font-semibold text-emerald-700">
                {(order.deliveredAt || order.delivered_at) ? new Date(order.deliveredAt || order.delivered_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}
              </p>
            </div>
          </motion.div>
        ) : (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-[#FFF8E8] rounded-3xl p-4 shadow-sm border border-[#F4D98B] flex items-center justify-between gap-4"
          >
            <div className="flex items-center gap-3">
              <div className="h-11 w-11 bg-[#F6E7BF] rounded-xl flex items-center justify-center text-[#C87400]">
                <Navigation size={20} />
              </div>
              <div>
                <p className="text-[14px] font-bold text-[#C85D00] uppercase tracking-wider">
                  Estimated Time
                </p>
                <p className="text-xl font-black text-[#8B3F00] leading-none">
                  {summary.arrivalTimeText}
                </p>
              </div>
            </div>
            <div className="text-right flex flex-col items-end gap-2">
              <div>
                <p className="text-[14px] font-bold text-[#C85D00] uppercase tracking-wider">
                  Arriving in
                </p>
                <p className="text-xl font-black text-[#8B3F00] leading-none">
                  {summary.arrivingInText}
                </p>
              </div>
              <div className="inline-flex items-center rounded-full bg-white/80 px-3 py-1.5 text-[14px] font-bold text-[#C87400] ring-1 ring-[#F4D98B]">
                Total distance: {summary.totalDistanceText}
              </div>
            </div>
          </motion.div>
        )}

        <Card className="bg-white rounded-3xl p-6 shadow-sm border border-slate-100">
          <div className="flex justify-between items-center px-2 mb-2 relative">
            <div className="absolute top-1/2 left-0 w-full h-1 bg-slate-100 -z-10 rounded-full" />
            <motion.div
              className="absolute top-1/2 left-0 h-1 bg-brand-500 -z-10 rounded-full"
              initial={{ width: "0%" }}
              animate={{
                width: `${((publicStatusStage - 1) / (PUBLIC_STATUS_STEPS.length - 1)) * 100}%`,
              }}
              transition={{ duration: 0.5, ease: "easeInOut" }}
            />
            {PUBLIC_STATUS_STEPS.map(({ id, label }) => (
              <motion.div
                key={id}
                initial={false}
                animate={{
                  scale: id === publicStatusStage ? 1.15 : 1,
                  backgroundColor: id <= publicStatusStage ? "var(--primary)" : "#ffffff",
                  borderColor: id <= publicStatusStage ? "var(--primary)" : "#e5e7eb",
                  color: id <= publicStatusStage ? "#ffffff" : "#9ca3af",
                }}
                className="w-8 h-8 rounded-full flex items-center justify-center text-[14px] font-bold border-2 z-10 shadow-sm"
                aria-label={label}
              >
                {id < publicStatusStage ? <CheckCircle size={16} /> : id}
              </motion.div>
            ))}
          </div>
          <div className="flex justify-between mt-2 text-[14px] text-slate-700 font-medium px-1">
            {PUBLIC_STATUS_STEPS.map(({ id, label }) => (
              <span key={id} className="text-center">
                {label}
              </span>
            ))}
          </div>
        </Card>

        <AnimatePresence mode="wait">
          {/* Customer pickup card: show at return steps 1-2, standard delivery steps 1-2 */}
          {(isReturn ? (step === 1 || step === 2) : step <= 2) && (
            <motion.div
              key="pickup"
              variants={containerVariants}
              initial="hidden"
              animate="visible"
              exit={{ opacity: 0, height: 0 }}
            >
              <Card className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
                <div className="p-4 border-b border-gray-100 bg-orange-50/50 flex items-center justify-between">
                  <div className="flex items-center">
                    <div className="p-2 bg-white rounded-full shadow-sm mr-3">
                      {isReturn || isExpress ? (
                        <User className="text-orange-600" size={20} />
                      ) : (
                        <Store className="text-orange-600" size={20} />
                      )}
                    </div>
                    <div>
                      <h2 className="font-bold text-gray-800">
                        {isReturn ? "Customer Pickup" : "Pickup Location"}
                      </h2>
                      <p className="text-[14px] text-orange-600 font-medium">
                        {isReturn ? "Customer Address" : isExpress ? "Athreya Express Pickup" : "Store Location"}
                      </p>
                    </div>
                  </div>
                  {(isReturn ? order.address?.phone : isExpress ? order.pickupAddress?.phone : order.seller?.phone) && (
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-9 w-9"
                      onClick={() =>
                        (window.location.href = `tel:${isReturn ? order.address?.phone : isExpress ? order.pickupAddress?.phone : order.seller?.phone}`)
                      }
                    >
                      <Phone size={18} />
                    </Button>
                  )}
                </div>
                <div className="p-4">
                  <h3 className="font-bold text-lg mb-1">
                    {isReturn
                      ? order.address?.name || "Customer"
                      : isExpress
                        ? order.pickupAddress?.name || "Pickup Contact"
                        : order.seller?.shopName || "Seller Store"}
                  </h3>
                  <p className="text-gray-700 text-[16px] mb-4 leading-relaxed">
                    {isReturn
                      ? order.address?.address || "Address not available"
                      : isExpress
                        ? order.pickupAddress?.address || "Address not available"
                        : order.seller?.address || "Address not available"}
                  </p>
                  <Button onClick={handleNavigate} className="w-full" variant="outline">
                    <Navigation size={18} className="mr-2" />{" "}
                    {isReturn ? "Navigate to Customer" : isExpress ? "Navigate to Pickup" : "Navigate to Store"}
                  </Button>
                </div>
              </Card>

              {/* Upload Shop Bill section */}
              {!isReturn && step === 2 && needsBillPhoto && (
                <div className="mt-4 bg-white border border-gray-200 rounded-3xl p-5 space-y-4 shadow-sm text-left">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-purple-100 rounded-xl flex items-center justify-center">
                      <Camera className="w-5 h-5 text-purple-700" />
                    </div>
                    <div>
                      <h4 className="font-bold text-gray-900 text-[16px]">
                        {order.expressService === "cargo_to_home" ? "Upload Cargo Bill" : "Upload Shop Bill"}
                      </h4>
                      <p className="text-[14px] text-gray-700">
                        {order.expressService === "cargo_to_home"
                          ? "A photo of the cargo bill / receipt is required"
                          : "A photo of the original merchant bill is required"}
                      </p>
                    </div>
                  </div>

                  {shopBillImage ? (
                    <div className="space-y-3">
                      <div className="relative aspect-video max-w-xs rounded-xl overflow-hidden border border-gray-200">
                        <img src={shopBillImage} alt="Shop Bill" className="w-full h-full object-cover" />
                      </div>
                      <button
                        onClick={() => billFileInputRef.current?.click()}
                        disabled={isUploadingBill}
                        className="text-[14px] font-bold text-purple-700 flex items-center gap-1 hover:underline"
                      >
                        {isUploadingBill ? "Uploading..." : "Change Photo"}
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => billFileInputRef.current?.click()}
                      disabled={isUploadingBill}
                      className="w-full py-6 border-2 border-dashed border-gray-300 rounded-2xl flex flex-col items-center justify-center bg-gray-50 hover:bg-gray-100 transition-colors"
                    >
                      {isUploadingBill ? (
                        <Loader2 className="w-6 h-6 text-purple-700 animate-spin" />
                      ) : (
                        <>
                          <Camera className="w-8 h-8 text-gray-600 mb-2" />
                          <span className="text-[16px] font-bold text-gray-700">
                            {order.expressService === "cargo_to_home" ? "Take Photo of Cargo Bill" : "Take Photo of Shop Bill"}
                          </span>
                          <span className="text-[14px] text-gray-600 mt-1">Image required to proceed</span>
                        </>
                      )}
                    </button>
                  )}
                  <input
                    ref={billFileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleBillImageSelect}
                    className="hidden"
                  />
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence mode="wait">
          {/* Seller card: return steps 3-4, standard delivery steps 3-4 */}
          {(isReturn ? (step === 3 || step === 4) : step >= 3) && step < (isReturn ? 5 : 5) && (
            <motion.div
              key="customer"
              variants={containerVariants}
              initial="hidden"
              animate="visible"
            >
              <Card className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
                <div className="p-4 border-b border-gray-100 bg-brand-50/50 flex items-center justify-between">
                  <div className="flex items-center">
                    <div className="p-2 bg-white rounded-full shadow-sm mr-3">
                      {isReturn ? (
                        <Store className="text-brand-600" size={20} />
                      ) : (
                        <User className="text-brand-600" size={20} />
                      )}
                    </div>
                    <div>
                      <h2 className="font-bold text-gray-800">
                        {isReturn ? "Return Drop" : "Customer Details"}
                      </h2>
                      <div className="flex items-center space-x-2 mt-0.5">
                        <p
                          className={`text-[13.5px] font-bold px-1.5 py-0.5 rounded border ${order.payment?.method?.toLowerCase() === "cash" ||
                              order.payment?.method?.toLowerCase() === "cod"
                              ? "bg-orange-50 text-orange-700 border-orange-200"
                              : "bg-brand-50 text-brand-700 border-brand-200"
                            }`}
                        >
                          {order.payment?.method?.toUpperCase() || "PENDING"}
                        </p>
                        <p className="text-[13.5px] text-gray-600 font-medium">Bill: Rs.{order.pricing?.total}</p>
                      </div>
                    </div>
                  </div>
                  <div className="flex space-x-2">
                    <Button variant="outline" size="icon" className="h-9 w-9">
                      <MessageSquare size={18} />
                    </Button>
                    {(isReturn ? order.seller?.phone : order.address?.phone) && (
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-9 w-9"
                        onClick={() =>
                          (window.location.href = `tel:${isReturn ? order.seller?.phone : order.address?.phone}`)
                        }
                      >
                        <Phone size={18} />
                      </Button>
                    )}
                  </div>
                </div>
                <div className="p-4">
                  <h3 className="font-bold text-lg mb-1">
                    {isReturn
                      ? order.seller?.shopName || "Seller Store"
                      : order.address?.name || "Customer"}
                  </h3>
                  <p className="text-gray-700 text-[16px] mb-1">
                    {isReturn ? order.seller?.address : order.address?.address}
                  </p>
                  <p className="text-gray-700 text-[16px] mb-4">
                    {isReturn ? order.seller?.address : order.address?.city}
                  </p>
                  {publicStatusStage !== 3 && (
                    <Button onClick={handleNavigate} className="w-full bg-black  hover:bg-brand-700 text-primary-foreground border-none">
                      <Navigation size={18} className="mr-2" />{" "}
                      {isReturn ? "Navigate to Seller" : "Navigate to Customer"}
                    </Button>
                  )}
                </div>
              </Card>
            </motion.div>
          )}
        </AnimatePresence>

        <Card className="bg-white rounded-3xl shadow-sm border border-slate-100 overflow-hidden">
          {order.orderType === "custom_pickup" ? (
            <div className="p-4 bg-gray-50/50 space-y-4">
              <div className="flex items-center font-bold text-gray-800 mb-2">
                <div className="p-2 bg-purple-100 text-purple-600 rounded-lg mr-3">
                  <Package size={20} />
                </div>
                <div>
                  <span>Custom Pickup Details</span>
                  {(usesBillPickup || order.pickupType === "pay_and_collect") && (
                    <span className="ml-2 text-[14px] font-normal text-slate-700 bg-slate-100 px-2 py-0.5 rounded-full">
                      {order.pickupType === "pay_and_collect" ? "Pay & Collect" : "Prepaid"}
                    </span>
                  )}
                </div>
              </div>

              {order.parcelDetails && (
                <div className="p-3 bg-white border border-gray-100 rounded-xl">
                  <p className="text-[13.5px] font-black text-gray-600 uppercase tracking-widest mb-1">Parcel Description</p>
                  <p className="text-[16px] font-semibold text-gray-800 leading-relaxed whitespace-pre-wrap">{order.parcelDetails}</p>
                </div>
              )}

              {order.parcelImage && (
                <div>
                  <p className="text-[13.5px] font-black text-gray-600 uppercase tracking-widest mb-2">Order Screenshot / Image</p>
                  <div className="max-w-xs rounded-xl overflow-hidden ring-1 ring-slate-100 shadow-sm">
                    <img src={order.parcelImage} alt="Parcel proof" className="w-full object-cover max-h-48" />
                  </div>
                </div>
              )}

              <div className="p-3 bg-amber-50 border border-amber-100 rounded-xl flex items-center justify-between text-amber-800">
                <div>
                  <p className="text-[13.5px] font-black uppercase tracking-widest text-amber-600">Collect Instruction</p>
                  <p className="text-[14px] font-bold mt-0.5">
                    {order.pickupType === "pay_and_collect"
                      ? `Pay cash ₹${order.billAmount} at shop and collect`
                      : !usesBillPickup
                        ? "Collect the parcel from the sender"
                        : order.expressService === "cargo_to_home"
                          ? "Collect prepaid parcel from cargo office"
                          : "Collect prepaid parcel from shop"}
                  </p>
                </div>
                {order.pickupType === "pay_and_collect" && (
                  <div className="text-right">
                    <p className="text-[13.5px] font-black uppercase tracking-widest text-amber-600">Reimbursement</p>
                    <p className="text-[16px] font-black">₹{order.billAmount}</p>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-gray-200 flex justify-between items-center text-[16px] font-bold text-gray-900">
                <span>Rider Payout</span>
                <span>Rs.{order.paymentBreakdown?.riderPayoutTotal || 0}</span>
              </div>
            </div>
          ) : (
            <>
              <motion.div
                className="p-4 flex justify-between items-center cursor-pointer hover:bg-gray-50 transition-colors"
                onClick={() => setItemsExpanded(!itemsExpanded)}
              >
                <div className="flex items-center font-bold text-gray-800">
                  <div className="p-2 bg-purple-100 text-purple-600 rounded-lg mr-3">
                    <Package size={20} />
                  </div>
                  <div>
                    <span>Order Items</span>
                    <span className="ml-2 text-[14px] font-normal text-gray-700 bg-gray-100 px-2 py-0.5 rounded-full">
                      {order.items?.length || 0} items
                    </span>
                  </div>
                </div>
                <motion.div animate={{ rotate: itemsExpanded ? 180 : 0 }} transition={{ duration: 0.3 }}>
                  <ChevronDown size={20} className="text-gray-600" />
                </motion.div>
              </motion.div>

              <AnimatePresence>
                {itemsExpanded && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.3 }}
                    className="overflow-hidden"
                  >
                    <div className="p-4 border-t border-gray-100 bg-gray-50/50 space-y-3">
                      {(isReturn ? order.returnItems : order.items)?.map((item, i) => (
                        <div key={i} className="flex justify-between items-center text-[16px]">
                          <div className="flex items-center">
                            <span className="font-bold text-gray-700 mr-3 text-[14px] w-6 bg-white border border-gray-200 text-center rounded py-0.5">
                              x{item.quantity}
                            </span>
                            <span className="text-gray-800 font-medium">{item.name}</span>
                          </div>
                          {/* Per-item prices are not shown to riders — only the total bill below. */}
                        </div>
                      ))}
                      <div className="pt-3 mt-2 border-t border-gray-200 flex justify-between items-center">
                        <span className="text-gray-700 text-[16px]">Total Bill</span>
                        <span className="text-lg font-bold text-gray-900">Rs.{order.pricing?.total}</span>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </>
          )}
        </Card>

        <motion.div
          className="bg-yellow-50 rounded-2xl p-4 border border-yellow-200 flex items-start shadow-sm"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
        >
          <AlertTriangle className="text-yellow-600 mr-3 mt-0.5 flex-shrink-0" size={18} />
          <p className="text-[16px] text-yellow-800 leading-relaxed">
            <strong>Note:</strong>{" "}
            {order?.expressMeta?.instructions?.trim() ||
              "Handle the order with care. Call the customer if the location is hard to find."}
          </p>
        </motion.div>

        {/* Return Step 2: Upload proof then request customer pickup OTP */}
        {isReturn && step === 2 && !showOtpInput && isAssignedRider && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}>
            {!pickupProofSubmitted ? (
              <ReturnPickupProofUpload
                orderId={orderId}
                onSubmitted={() => setPickupProofSubmitted(true)}
              />
            ) : (
              <Card className="p-6 rounded-3xl shadow-sm border border-slate-100">
                <div className="flex items-center mb-4 text-gray-800">
                  <ShieldCheck className="mr-2 text-primary" size={24} />
                  <h3 className="font-bold text-lg">Request Pickup OTP</h3>
                </div>
                <p className="text-gray-700 text-[16px] mb-4">
                  Proof uploaded ✅. Slide to send OTP to customer.
                </p>
                <DeliverySlideButton
                  orderId={orderId}
                  onSuccess={handleOtpGenerated}
                  onError={handleOtpGenerationError}
                  isReturn={true}
                  bgColor="bg-orange-500"
                  bgColorLight="bg-orange-50"
                  label="SLIDE TO SEND CUSTOMER OTP"
                />
              </Card>
            )}
          </motion.div>
        )}

        {/* Athreya Express Step 2: request pickup OTP from the sender */}
        {!isReturn && isExpress && !usesBillPickup && step === 2 && !showPickupOtpInput && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}>
            <Card className="p-6 rounded-3xl shadow-sm border border-slate-100">
              <div className="flex items-center mb-4 text-gray-800">
                <ShieldCheck className="mr-2 text-orange-600" size={24} />
                <h3 className="font-bold text-lg">Request Pickup OTP</h3>
              </div>
              <p className="text-gray-700 text-[16px] mb-4">
                Slide to send a 4-digit code to the sender. Ask them for it before taking the parcel.
              </p>
              <DeliverySlideButton
                orderId={orderId}
                onSuccess={handlePickupOtpGenerated}
                onError={handlePickupOtpGenerationError}
                isPickup={true}
                bgColor="bg-orange-500"
                bgColorLight="bg-orange-50"
                label="SLIDE TO SEND PICKUP OTP"
              />
            </Card>
          </motion.div>
        )}

        {/* Athreya Express Step 2: pickup OTP input */}
        {showPickupOtpInput && !usesBillPickup && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
            <Card className="p-6 rounded-3xl shadow-sm border border-slate-100">
              <OtpInput
                orderId={orderId}
                isPickup={true}
                onSuccess={handlePickupOtpValidationSuccess}
                onError={handlePickupOtpValidationError}
                onCancel={() => setShowPickupOtpInput(false)}
              />
            </Card>
          </motion.div>
        )}

        {/* Normal delivery Step 3: generate OTP for customer */}
        {!isReturn && step === 3 && !showOtpInput && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }}>
            <Card className="p-6 rounded-3xl shadow-sm border border-slate-100">
              <div className="flex items-center mb-4 text-gray-800">
                <ShieldCheck className="mr-2 text-primary" size={24} />
                <h3 className="font-bold text-lg">Generate Delivery OTP</h3>
              </div>
              <p className="text-gray-700 text-[16px] mb-4">
                Slide to generate OTP for the customer.
              </p>
              <DeliverySlideButton
                orderId={orderId}
                onSuccess={handleOtpGenerated}
                onError={handleOtpGenerationError}
                isReturn={false}
              />
            </Card>
          </motion.div>
        )}

        {/* Return Step 4: arrived at seller — request seller drop OTP */}
        {isReturn && step === 4 && !showDropOtpInput && isAssignedRider && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}>
            <Card className="p-6 rounded-3xl shadow-sm border border-green-100">
              <div className="flex items-center mb-4 text-gray-800">
                <ShieldCheck className="mr-2 text-green-600" size={24} />
                <h3 className="font-bold text-lg">Request Seller OTP</h3>
              </div>
              <p className="text-gray-700 text-[16px] mb-4">
                Slide to send OTP to seller (via app + SMS). Seller will share it with you.
              </p>
              <DeliverySlideButton
                orderId={orderId}
                isReturn={false}
                isReturnDrop={true}
                bgColor="bg-green-600"
                bgColorLight="bg-green-50"
                label="SLIDE TO SEND SELLER OTP"
                onSuccess={() => {
                  setShowDropOtpInput(true);
                  toast.success("OTP sent to seller!");
                }}
                onError={(err) => toast.error(err?.message || "Failed to send seller OTP")}
              />
            </Card>
          </motion.div>
        )}

        {/* Pickup OTP input */}
        {showOtpInput && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
            <Card className="p-6 rounded-3xl shadow-sm border border-slate-100">
              <OtpInput
                orderId={orderId}
                isReturn={isReturn}
                isReturnDrop={false}
                onSuccess={handleOtpValidationSuccess}
                onError={handleOtpValidationError}
                onCancel={() => setShowOtpInput(false)}
              />
            </Card>
          </motion.div>
        )}

        {/* Seller drop OTP input */}
        {isReturn && showDropOtpInput && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
            <Card className="p-6 rounded-3xl shadow-sm border border-green-100">
              <OtpInput
                orderId={orderId}
                isReturn={false}
                isReturnDrop={true}
                onSuccess={(data) => {
                  const updatedOrder = data?.result || data?.data?.result;
                  if (updatedOrder) setOrder((prev) => mergeOrderUpdates(prev, updatedOrder));
                  setStep(5);
                  toast.success("✅ Return complete! Commission credited to your wallet.");
                  setTimeout(() => navigate("/delivery/dashboard"), 1800);
                }}
                onError={handleOtpValidationError}
                onCancel={() => setShowDropOtpInput(false)}
              />
            </Card>
          </motion.div>
        )}

      </div>

      {/* Slide button: for returns shown at steps 1 and 3 (navigation steps); for standard shown at steps 1-2.
          Athreya Express Home to Home skips the swipe at step 2 (sender's OTP instead); Shop / Cargo to Home swipe after the bill photo. */}
      {((isReturn && (step === 1 || step === 3) && isAssignedRider) || (!isReturn && (step === 1 || (step === 2 && needsBillPhoto)))) && (
        <div className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-md shadow-[0_-4px_20px_-5px_rgba(0,0,0,0.1)]">
          <div className="max-w-2xl mx-auto p-4">
            <div className="relative h-16 bg-slate-100 rounded-full overflow-hidden select-none">
              <motion.div
                className={`absolute inset-0 flex items-center justify-center text-slate-600 font-bold text-lg pointer-events-none transition-opacity duration-300 ${dragX > 50 ? "opacity-0" : "opacity-100"
                  }`}
                animate={{ x: [0, 5, 0] }}
                transition={{ repeat: Infinity, duration: 1.5 }}
              >
                Slide to {
                  isReturn
                    ? step === 1 ? "ARRIVED AT CUSTOMER"
                      : step === 3 ? "ARRIVED AT SELLER"
                        : steps[step - 1]?.action
                    : steps[step - 1]?.action
                } <ChevronRight className="ml-1" />
              </motion.div>

              <motion.div
                className={`absolute inset-y-0 left-0 ${steps[step - 1].bg} opacity-50`}
                style={{ width: dragX + 60 }}
              />

              <motion.div
                className={`absolute top-1 bottom-1 left-1 w-14 rounded-full flex items-center justify-center shadow-md cursor-grab active:cursor-grabbing z-20 ${steps[step - 1].color || "bg-primary"
                  }`}
                drag="x"
                dragConstraints={{ left: 0, right: 280 }}
                dragElastic={0.05}
                dragMomentum={false}
                onDrag={(event, info) => {
                  setDragX(info.point.x);
                }}
                onDragEnd={(event, info) => {
                  if (info.offset.x > 150) {
                    setIsSlideComplete(true);
                    handleNextStep();
                  } else {
                    setDragX(0);
                  }
                }}
                animate={{ x: isSlideComplete ? 280 : 0 }}
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
              >
                <ChevronRight className="text-white" size={24} />
              </motion.div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default OrderDetails;
