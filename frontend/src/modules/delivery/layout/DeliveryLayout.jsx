import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import BottomNav from "../components/BottomNav";
import { Toaster, toast } from "sonner";
import { motion, AnimatePresence } from "framer-motion";
import { BellRing, MapPin } from "lucide-react";
import { deliveryApi } from "../services/deliveryApi";
import { useAuth } from "@core/context/AuthContext";
import { useOwnToaster } from "@shared/components/ui/Toast";
import {
  getOrderSocket,
  onDeliveryBroadcast,
  onDeliveryBroadcastWithdrawn,
  onReturnTaskAssigned,
  onNotificationNew,
} from "@/core/services/orderSocket";
import {
  loadHandledIncomingOrderIds,
  markIncomingOrderHandled,
} from "../utils/deliveryHandledOrders";
import {
  saveDeliveryPartnerLocation,
  getCachedDeliveryPartnerLocation,
} from "../utils/deliveryLastLocation";
import {
  PICKUP_HANDOVER_MINUTES,
  formatArrivingIn,
  formatDistance,
  minutesForStraightMeters,
  toLatLng,
  tripEstimate,
} from "@/shared/utils/eta";
import { createSocketTokenReader } from "@core/utils/authStorage";
import { STORAGE_KEYS } from "@core/utils/storage";
import orderAlertSound from "@/assets/sounds/order_alert.mp3";
import { useLanguage } from "@core/context/LanguageContext";
import { LANGUAGES } from "@core/i18n/dictionary";
import LanguagePicker from "@shared/components/LanguagePicker";
import { Languages } from "lucide-react";

const getDeliveryToken = createSocketTokenReader(STORAGE_KEYS.AUTH_DELIVERY);

/** Why a request pop-up closed on its own (server `reason`). */
function offerClosedMessage(reason) {
  switch (reason) {
    case "cancelled":
      return "This order was cancelled.";
    case "expired":
      return "This request has expired.";
    case "closed":
      return "This order is no longer available.";
    default:
      return "Another delivery partner accepted this order.";
  }
}

/** Match server `deliverySearchExpiresAt` — progress bar + countdown stay aligned when modal opens late. */
function secondsLeftUntilDeliveryExpiry(expiresAt) {
  if (!expiresAt) return 60;
  const ms = new Date(expiresAt).getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / 1000));
}

/**
 * Distance + time for a new request card, from real inputs: the trip length the
 * server priced the job on, plus the rider's own distance to the pickup.
 * Returns nulls (card hides the row) rather than a placeholder when unknown.
 */
function estimateRequestTrip({ tripKm, pickup }) {
  const trip = Number(tripKm);
  const tripMeters = Number.isFinite(trip) && trip > 0 ? trip * 1000 : null;
  const rider = getCachedDeliveryPartnerLocation(30 * 60 * 1000);
  const toPickup = rider && pickup ? tripEstimate(rider, pickup) : null;

  if (!tripMeters && !toPickup) return { distance: null, estTime: null };

  const tripMinutes = tripMeters ? minutesForStraightMeters(tripMeters) : 0;
  const minutes =
    (toPickup?.minutes || 0) + (toPickup ? PICKUP_HANDOVER_MINUTES : 0) + (tripMinutes || 0);

  const parts = [];
  if (toPickup) parts.push(`${formatDistance(toPickup.meters)} to pickup`);
  if (tripMeters) parts.push(`${formatDistance(tripMeters)} trip`);
  return {
    distance: parts.join(" · "),
    estTime: minutes > 0 ? `~${formatArrivingIn(minutes)}` : null,
  };
}

const DeliveryLayout = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  // This layout shows its own (top) toasts; hide the global bottom ones.
  useOwnToaster();
  const { language } = useLanguage();

  const [activeOrder, setActiveOrder] = useState(null);
  const [timeLeft, setTimeLeft] = useState(60);
  const [acceptWindowTotal, setAcceptWindowTotal] = useState(60);
  const shownOrderIdsRef = useRef(new Set());
  const activeOrderRef = useRef(null);
  const [isFirstLoad, setIsFirstLoad] = useState(true);
  const [availableOrdersCount, setAvailableOrdersCount] = useState(0);
  const [isAcceptingOrder, setIsAcceptingOrder] = useState(false);
  const acceptInFlightRef = useRef(false);
  const availableOrdersRequestRef = useRef({ inFlight: false, controller: null });
  const notificationsRequestRef = useRef({ inFlight: false, controller: null });
  const locationRequestRef = useRef({ inFlight: false, controller: null });
  const orderRingtoneRef = useRef(null);
  const ringtoneRetryTimerRef = useRef(null);
  const ringtoneUnlockHandlerRef = useRef(null);

  const getOrderRingtone = () => {
    if (!orderRingtoneRef.current) {
      const audio = new Audio(orderAlertSound);
      audio.loop = true;
      audio.preload = "auto";
      orderRingtoneRef.current = audio;
    }
    return orderRingtoneRef.current;
  };

  const startOrderRingtone = () => {
    const audio = getOrderRingtone();
    audio.loop = true;
    audio.preload = "auto";
    audio.muted = false;
    audio.volume = 1;
    audio.play().catch(() => { });
    try { navigator.vibrate?.([700, 300, 700, 300, 700]); } catch { /* not supported */ }

    if (!ringtoneRetryTimerRef.current) {
      ringtoneRetryTimerRef.current = setInterval(() => {
        if (!activeOrderRef.current) return;
        const currentAudio = getOrderRingtone();
        if (!currentAudio.paused) return;
        currentAudio.play().catch(() => { });
      }, 1200);
    }

    if (
      !ringtoneUnlockHandlerRef.current &&
      typeof window !== "undefined" &&
      typeof document !== "undefined"
    ) {
      const unlockPlayback = () => {
        if (!activeOrderRef.current) return;
        const currentAudio = getOrderRingtone();
        if (!currentAudio.paused) return;
        currentAudio.play().catch(() => { });
      };
      ringtoneUnlockHandlerRef.current = unlockPlayback;
      window.addEventListener("focus", unlockPlayback);
      document.addEventListener("visibilitychange", unlockPlayback);
      document.addEventListener("pointerdown", unlockPlayback);
      document.addEventListener("touchstart", unlockPlayback);
      document.addEventListener("keydown", unlockPlayback);
    }
  };

  // Android app (WebView) blocks sound that doesn"t start from a tap, so the
  // first new-order alert was often silent. Start the ringtone muted on the
  // first tap after the app opens: from then on it may play without a tap.
  useEffect(() => {
      if (typeof document === "undefined") return undefined;
      const events = ["pointerdown", "touchstart", "keydown"];
      const prime = () => {
          events.forEach((e) => document.removeEventListener(e, prime, true));
          if (activeOrderRef.current) return; // ringing for a real alert already
          const a = getOrderRingtone();
          if (!a.paused) return;
          a.muted = true;
          const p = a.play();
          const done = () => {
              if (!activeOrderRef.current) {
                  a.pause();
                  a.currentTime = 0;
              }
              a.muted = false;
          };
          if (p && typeof p.then === "function") p.then(done).catch(() => { a.muted = false; });
          else done();
      };
      events.forEach((e) => document.addEventListener(e, prime, true));
      return () => events.forEach((e) => document.removeEventListener(e, prime, true));
  }, []);

  const stopOrderRingtone = () => {
    const audio = orderRingtoneRef.current;
    if (ringtoneRetryTimerRef.current) {
      clearInterval(ringtoneRetryTimerRef.current);
      ringtoneRetryTimerRef.current = null;
    }
    if (
      ringtoneUnlockHandlerRef.current &&
      typeof window !== "undefined" &&
      typeof document !== "undefined"
    ) {
      window.removeEventListener("focus", ringtoneUnlockHandlerRef.current);
      document.removeEventListener("visibilitychange", ringtoneUnlockHandlerRef.current);
      document.removeEventListener("pointerdown", ringtoneUnlockHandlerRef.current);
      document.removeEventListener("touchstart", ringtoneUnlockHandlerRef.current);
      document.removeEventListener("keydown", ringtoneUnlockHandlerRef.current);
      ringtoneUnlockHandlerRef.current = null;
    }
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
  };

  useEffect(() => {
    activeOrderRef.current = activeOrder;
  }, [activeOrder]);

  /** While working an active order, do not stack the global incoming-offer modal (fixes refresh on order details). */
  const suppressIncomingModal = useMemo(
    () =>
      /\/delivery\/(confirm-delivery|navigation)/.test(location.pathname),
    [location.pathname],
  );

  useEffect(() => {
    loadHandledIncomingOrderIds().forEach((id) => shownOrderIdsRef.current.add(id));
  }, []);

  const applyFromBroadcastPayload = useCallback((payload) => {
    if (!payload?.orderId) return false;
    if (activeOrderRef.current) return true;
    // Accepted / rejected / expired already on this phone.
    if (shownOrderIdsRef.current.has(payload.orderId)) return true;
    // NOTE: showing the pop-up does not mark the order handled — only
    // accept / reject / time-out do. Otherwise a refresh (or opening the app
    // from the notification) made a still-open request vanish.

    const p = payload.preview;
    if (
      !p ||
      typeof p.pickup !== "string" ||
      (typeof p.drop !== "string" && typeof p.drop !== "number") ||
      String(p.drop).trim() === ""
    ) {
      return false;
    }
    const exp = payload.deliverySearchExpiresAt;
    if (exp && secondsLeftUntilDeliveryExpiry(exp) <= 0) {
      return false;
    }
    const total = typeof p.total === "number" ? p.total : Number(p.total) || 0;
    const dropLabel = typeof p.drop === "string" ? p.drop : String(p.drop);
    // Real payout sent by the backend; never guess from the order total.
    const earnings = Number.isFinite(Number(p.earnings)) ? Number(p.earnings) : 0;
    const tripInfo = estimateRequestTrip({
      tripKm: p.distanceKm,
      pickup: toLatLng(p.pickupLocation),
    });
    setActiveOrder({
      id: payload.orderId,
      mongoId: undefined,
      pickup: p.pickup,
      drop: dropLabel,
      distance: tripInfo.distance,
      estTime: tripInfo.estTime,
      value: total,
      earnings: earnings,
      expiresAt: payload.deliverySearchExpiresAt || null,
      isReturnPickup: payload.type === "RETURN_PICKUP" || payload.isReturnPickup === true,
      isExpress: payload.isExpress === true,
      expressService: payload.expressService || null,
      items: payload.items || [],
    });
    return true;
  }, []);

  const applyAvailableOrdersList = useCallback((availableOrders, preferOrderId = null) => {
    setAvailableOrdersCount(availableOrders.length);
    if (activeOrderRef.current) return false;
    const candidates = preferOrderId
      ? availableOrders.filter((o) => o.orderId === preferOrderId)
      : availableOrders;
    const newOrder = candidates.find((o) => {
      if (shownOrderIdsRef.current.has(o.orderId)) return false;
      // The list also carries orders already assigned to this rider — those
      // are not requests. Only an order still looking for a rider, with a
      // deadline that has not passed, gets the Accept / Reject pop-up.
      if (o.workflowVersion >= 2 || o.workflowStatus) {
        if (o.workflowStatus !== "DELIVERY_SEARCH") return false;
        if (!o.deliverySearchExpiresAt) return false;
      }
      if (
        o.deliverySearchExpiresAt &&
        secondsLeftUntilDeliveryExpiry(o.deliverySearchExpiresAt) <= 0
      ) {
        return false;
      }
      return true;
    });
    if (!newOrder) return false;
    const total = newOrder.pricing?.total || 0;
    const isReturnPickup = newOrder.isReturnPickup || false;
    const isExpress = newOrder.orderType === "custom_pickup";
    // Rider payout frozen on the order (base + distance + bonus + tip).
    const earnings = isReturnPickup
      ? Number(newOrder.returnDeliveryCommission) || 0
      : Number(newOrder.paymentBreakdown?.riderPayoutTotal) || 0;
    const tripInfo = isReturnPickup
      ? { distance: null, estTime: null }
      : estimateRequestTrip({
          tripKm: newOrder.paymentBreakdown?.distanceKmActual,
          pickup: isExpress
            ? toLatLng(newOrder.pickupAddress?.location)
            : toLatLng(newOrder.seller?.location?.coordinates),
        });
    setActiveOrder({
      id: newOrder.orderId,
      mongoId: newOrder._id,
      pickup: isReturnPickup
        ? newOrder.address?.address || "Customer Address"
        : isExpress
          ? newOrder.pickupAddress?.address || newOrder.expressMeta?.shopName || newOrder.expressMeta?.cargoPointName || "Pickup point"
          : newOrder.seller?.shopName || "Seller",
      drop: isReturnPickup
        ? newOrder.seller?.shopName || "Seller Store"
        : newOrder.address?.address || "Customer Address",
      distance: tripInfo.distance,
      estTime: tripInfo.estTime,
      value: total,
      earnings: earnings,
      expiresAt: newOrder.deliverySearchExpiresAt || null,
      isReturnPickup,
      isExpress,
      expressService: newOrder.expressService || null,
      items: newOrder.items || [],
    });
    return true;
  }, []);

  // Ring (and vibrate) while a new delivery request is on screen, so riders
  // notice it even with the phone in a pocket. Stops on accept / decline /
  // expiry (the pop-up closes), and after 60 s at most.
  const RINGTONE_MAX_MS = 60 * 1000;
  useEffect(() => {
    if (!activeOrder) {
      stopOrderRingtone();
      return undefined;
    }
    startOrderRingtone();
    const vibrateTimer = setInterval(() => {
      try { navigator.vibrate?.([700, 300, 700]); } catch { /* not supported */ }
    }, 4000);
    const capTimer = setTimeout(() => {
      clearInterval(vibrateTimer);
      stopOrderRingtone();
    }, RINGTONE_MAX_MS);
    return () => {
      clearInterval(vibrateTimer);
      clearTimeout(capTimer);
      stopOrderRingtone();
    };
  // Restart only when a different request appears.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrder?.id, Boolean(activeOrder)]);

  useEffect(() => {
    return () => {
      stopOrderRingtone();
    };
  }, []);

  const hideBottomNavRoutes = [
    "/delivery/login",
    "/delivery/auth",
    "/delivery/splash",
    "/delivery/navigation",
    "/delivery/confirm-delivery",
    "/delivery/order-details",
  ];

  const shouldShowBottomNav = !hideBottomNavRoutes.some((route) =>
    location.pathname.includes(route),
  );

  const fetchAvailableOrders = useCallback(async () => {
    if (availableOrdersRequestRef.current.inFlight) return null;
    availableOrdersRequestRef.current.inFlight = true;

    if (availableOrdersRequestRef.current.controller) {
      availableOrdersRequestRef.current.controller.abort();
    }
    const controller = new AbortController();
    availableOrdersRequestRef.current.controller = controller;

    try {
      return await deliveryApi.getAvailableOrders({}, {
        signal: controller.signal,
        timeout: 15000,
      });
    } catch (error) {
      if (
        error?.code === "ERR_CANCELED" ||
        error?.name === "CanceledError" ||
        error?.name === "AbortError"
      ) {
        return null;
      }
      throw error;
    } finally {
      if (availableOrdersRequestRef.current.controller === controller) {
        availableOrdersRequestRef.current.controller.abort();
        availableOrdersRequestRef.current.controller = null;
        availableOrdersRequestRef.current.inFlight = false;
      }
    }
  }, []);

  const fetchNotifications = useCallback(async () => {
    if (notificationsRequestRef.current.inFlight) return null;
    notificationsRequestRef.current.inFlight = true;

    if (notificationsRequestRef.current.controller) {
      notificationsRequestRef.current.controller.abort();
    }
    const controller = new AbortController();
    notificationsRequestRef.current.controller = controller;

    try {
      return await deliveryApi.getNotifications({
        signal: controller.signal,
        timeout: 15000,
      });
    } catch (error) {
      if (
        error?.code === "ERR_CANCELED" ||
        error?.name === "CanceledError" ||
        error?.name === "AbortError"
      ) {
        return null;
      }
      throw error;
    } finally {
      if (notificationsRequestRef.current.controller === controller) {
        notificationsRequestRef.current.controller = null;
        notificationsRequestRef.current.inFlight = false;
      }
    }
  }, []);

  const postLocationOnce = useCallback(async (lat, lng, accuracy) => {
    if (locationRequestRef.current.inFlight) return;
    locationRequestRef.current.inFlight = true;

    if (locationRequestRef.current.controller) {
      locationRequestRef.current.controller.abort();
    }
    const controller = new AbortController();
    locationRequestRef.current.controller = controller;

    try {
      saveDeliveryPartnerLocation(lat, lng, accuracy);
      const body = { lat, lng };
      if (Number.isFinite(accuracy)) body.accuracy = accuracy;
      await deliveryApi.postLocation(
        body,
        { signal: controller.signal, timeout: 10000 },
      );
    } catch {
      /* ignore */
    } finally {
      if (locationRequestRef.current.controller === controller) {
        locationRequestRef.current.controller = null;
        locationRequestRef.current.inFlight = false;
      }
    }
  }, []);

  // Available-orders polling — safety net for missed socket broadcasts.
  //
  // Socket (`onDeliveryBroadcast`) remains the primary delivery channel.
  // This effect adds a low-frequency fallback so a rider who came online
  // *after* the broadcast left the wire, or whose socket dropped without
  // reconnecting, will still see new jobs within ~15s.
  //
  // Guards: only ticks while the rider is online, the foreground tab is
  // visible, no active-order modal is up, and the route isn't already in
  // an active delivery flow (confirm-delivery / navigation). On error we
  // back off exponentially up to 60s so a flaky network doesn't hammer
  // the API.
  useEffect(() => {
    if (!user?.isOnline) {
      if (availableOrdersRequestRef.current.controller) {
        availableOrdersRequestRef.current.controller.abort();
      }
      return undefined;
    }

    let cancelled = false;
    let timer = null;
    let consecutiveErrors = 0;

    const BASE_DELAY_MS = 15000;
    const MAX_DELAY_MS = 60000;

    const tick = async () => {
      if (cancelled) return;
      if (activeOrderRef.current || suppressIncomingModal) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }

      try {
        const res = await fetchAvailableOrders();
        if (cancelled || !res) return;
        if (res.data?.success) {
          const availableOrders = res.data.results || res.data.result || [];
          applyAvailableOrdersList(availableOrders);
        }
        consecutiveErrors = 0;
      } catch (error) {
        if (
          error?.code === "ERR_CANCELED" ||
          error?.name === "CanceledError" ||
          error?.name === "AbortError"
        ) {
          return;
        }
        consecutiveErrors += 1;
        console.error("Delivery Polling Error:", error);
      } finally {
        if (isFirstLoad) setIsFirstLoad(false);
      }
    };

    const computeDelay = () => {
      if (!consecutiveErrors) return BASE_DELAY_MS;
      return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (consecutiveErrors - 1));
    };

    const schedule = () => {
      if (cancelled) return;
      timer = setTimeout(async () => {
        await tick();
        schedule();
      }, computeDelay());
    };

    // Kick off immediately, then schedule the recurring tick.
    tick();
    schedule();

    // Wake-up: if the rider tabs back / focuses the window, fetch right
    // away instead of waiting for the next interval tick.
    const wakeUp = () => {
      if (cancelled) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      tick();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("focus", wakeUp);
      document.addEventListener("visibilitychange", wakeUp);
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", wakeUp);
        document.removeEventListener("visibilitychange", wakeUp);
      }
      if (availableOrdersRequestRef.current.controller) {
        availableOrdersRequestRef.current.controller.abort();
      }
    };
  }, [
    user?.isOnline,
    applyAvailableOrdersList,
    suppressIncomingModal,
    fetchAvailableOrders,
  ]);

  // Background location heartbeat while the rider is online.
  //
  // Seller service-radius matching depends on the latest rider coords on
  // the server. A one-shot `getCurrentPosition` at go-online time goes
  // stale the moment the rider moves, so we run a `watchPosition` here
  // and post a heartbeat at most once every 30s. (The richer/faster
  // ~5s `watchPosition` inside `DeliveryTrackingMap` stays as-is for
  // active deliveries; both can coexist — each has its own POST throttle
  // and the backend further throttles via `shouldThrottle`.)
  //
  // Guards:
  //   - online required (cleanup aborts in-flight POST when toggled off)
  //   - tab hidden → keep updating the local cache so the next route
  //     fetch / map mount uses fresh coords, but skip the network POST
  //     to save battery; resumes on next visible fix.
  useEffect(() => {
    if (
      !user?.isOnline ||
      typeof navigator === "undefined" ||
      !navigator.geolocation
    ) {
      if (locationRequestRef.current.controller) {
        locationRequestRef.current.controller.abort();
      }
      return undefined;
    }

    // The server also forwards this heartbeat to the customer's live map for
    // the rider's active orders, so keep it reasonably frequent.
    const HEARTBEAT_MS = 15000;
    // Cell-tower fixes (often 1-3 km off) must not overwrite a recent GPS fix.
    const COARSE_ACCURACY_M = 500;
    const GOOD_FIX_TRUST_MS = 60000;
    let lastPostAt = 0;
    let lastGoodAt = 0;

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        const accuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null;
        const now = Date.now();
        if (accuracy != null && accuracy > COARSE_ACCURACY_M) {
          if (now - lastGoodAt < GOOD_FIX_TRUST_MS) return;
        } else {
          lastGoodAt = now;
        }

        // Always refresh the local cache so the map / route fetch always
        // has the freshest coords when they mount.
        saveDeliveryPartnerLocation(lat, lng, accuracy);

        if (
          typeof document !== "undefined" &&
          document.visibilityState === "hidden"
        ) {
          return;
        }

        if (now - lastPostAt < HEARTBEAT_MS) return;
        lastPostAt = now;
        postLocationOnce(lat, lng, accuracy);
      },
      () => {
        /* permission denied / position unavailable — silently ignore;
           the rider just won't receive proximity matches until they
           grant location or move into a covered area. */
      },
      // High accuracy (GPS). Low accuracy returned network fixes that were
      // hundreds of metres to kilometres off, and since this cache feeds the
      // tracking map and the "arrived at store" check, riders and customers
      // saw the bike in the wrong place.
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 },
    );

    return () => {
      if (watchId !== null && navigator.geolocation?.clearWatch) {
        navigator.geolocation.clearWatch(watchId);
      }
      if (locationRequestRef.current.controller) {
        locationRequestRef.current.controller.abort();
      }
    };
  }, [user?.isOnline, postLocationOnce]);

  useEffect(() => {
    if (!user?.isOnline) return undefined;
    const getToken = getDeliveryToken;
    getOrderSocket(getToken);
    return onDeliveryBroadcast(getToken, (payload) => {
      if (activeOrderRef.current || suppressIncomingModal) return;
      const opened = applyFromBroadcastPayload(payload);
      if (opened) return;
      fetchAvailableOrders()
        .then((res) => {
          if (!res?.data?.success) return;
          const list = res.data.results || res.data.result || [];
          applyAvailableOrdersList(list);
        })
        .catch(() => { });
    });
  }, [
    user?.isOnline,
    applyAvailableOrdersList,
    applyFromBroadcastPayload,
    suppressIncomingModal,
    fetchAvailableOrders,
  ]);

  useEffect(() => {
    if (!user?.isOnline) return undefined;
    const getToken = getDeliveryToken;
    return onDeliveryBroadcastWithdrawn(getToken, (payload) => {
      const orderId = payload?.orderId;
      if (!orderId) return;

      const myId = String(user?._id || user?.id || "");
      const acceptedByMe =
        Boolean(myId) && String(payload?.winnerDeliveryId || "") === myId;
      const popupIsThisOrder = activeOrderRef.current?.id === orderId;

      // This phone is the one accepting right now — its own accept flow
      // closes the popup and opens the order; don't interfere.
      if (acceptedByMe && popupIsThisOrder && acceptInFlightRef.current) return;

      shownOrderIdsRef.current = new Set(shownOrderIdsRef.current).add(orderId);
      markIncomingOrderHandled(orderId);

      if (popupIsThisOrder) {
        acceptInFlightRef.current = false;
        setIsAcceptingOrder(false);
        stopOrderRingtone();
        setActiveOrder(null);
        if (acceptedByMe) {
          // Same rider accepted on another phone: show it as accepted here.
          toast.success("You accepted this order on another device.", {
            duration: 8000,
            action: {
              label: "Open",
              onClick: () => navigate(`/delivery/order-details/${orderId}`),
            },
          });
        } else {
          toast.info(offerClosedMessage(payload?.reason));
        }
      }
      if (acceptedByMe && typeof window !== "undefined") {
        // Let open pages (dashboard / order lists) reload their orders.
        window.dispatchEvent(
          new CustomEvent("delivery:orders:changed", { detail: { orderId } }),
        );
      }
    });
  }, [user?.isOnline, user?._id, user?.id, navigate]);

  // Shop marked the order "Ready for Pickup" — surface it immediately so the
  // rider doesn't have to keep polling order details to know when to head in.
  useEffect(() => {
    if (!user?.isOnline) return undefined;
    const getToken = getDeliveryToken;
    return onNotificationNew(getToken, (payload) => {
      if (payload?.eventType !== "ORDER_READY") return;
      const orderId = payload?.data?.orderId;
      toast.success(payload?.body || "Order ready for pickup!", {
        duration: 8000,
        action: orderId
          ? {
              label: "Navigate",
              onClick: () => navigate(`/delivery/order-details/${orderId}`),
            }
          : undefined,
      });
    });
  }, [user?.isOnline, navigate]);

  useEffect(() => {
    if (!user?.isOnline) return undefined;
    const getToken = getDeliveryToken;
    return onReturnTaskAssigned(getToken, async (payload) => {
      const returnRequestId = payload?.returnRequestId;
      if (!returnRequestId || activeOrderRef.current || suppressIncomingModal) return;

      try {
        const res = await deliveryApi.getReturnTaskDetail(returnRequestId);
        if (res.data.success) {
          const returnRequest = res.data.result;
          if (!returnRequest) return;

          // Compute earnings
          const totalAmount = returnRequest.refund_amount || 0;
          // Rider's real return-pickup payout (was a hard-coded ₹15).
          const earnings = Number(returnRequest.order_id?.returnDeliveryCommission) || 0;

          // Format items
          const items = returnRequest.order_id?.items || [];

          shownOrderIdsRef.current = new Set(shownOrderIdsRef.current).add(returnRequest.order_id?.orderId || returnRequestId);

          setActiveOrder({
            id: returnRequestId,
            mongoId: returnRequestId,
            pickup: returnRequest.order_id?.address?.address || "Customer Address",
            drop: returnRequest.seller_id?.shopName || "Seller Store",
            distance: null,
            estTime: null,
            value: totalAmount,
            earnings: earnings,
            expiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
            isReturnPickup: true,
            items: items.map(it => ({
              name: it.product?.name || "Product Item",
              quantity: it.quantity || 1,
              image: it.product?.images?.[0] || ""
            }))
          });
        }
      } catch (error) {
        console.error("Failed to fetch assigned return task details:", error);
      }
    });
  }, [user?.isOnline, suppressIncomingModal]);

  // Opened from a "New Delivery Request" notification
  // (/delivery/dashboard?offer=<orderId>): show that order's Accept / Reject
  // pop-up right away, or say it is gone if another rider took it / it expired.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const offer = params.get("offer");
    if (!offer) return undefined;
    let cancelled = false;
    const clearParam = () => {
      params.delete("offer");
      const rest = params.toString();
      navigate({ pathname: location.pathname, search: rest ? `?${rest}` : "" }, { replace: true });
    };
    if (activeOrderRef.current?.id === offer) {
      clearParam();
      return undefined;
    }
    if (shownOrderIdsRef.current.has(offer)) {
      // Already accepted / rejected on this phone.
      clearParam();
      return undefined;
    }
    (async () => {
      let list = null;
      for (let attempt = 0; attempt < 3 && !cancelled; attempt += 1) {
        try {
          const res = await deliveryApi.getAvailableOrders({}, { timeout: 15000 });
          if (res?.data?.success) {
            list = res.data.results || res.data.result || [];
            break;
          }
        } catch {
          /* retry below */
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (cancelled) return;
      if (list) {
        const opened = applyAvailableOrdersList(list, offer);
        if (!opened && activeOrderRef.current?.id !== offer) {
          toast.info("This order is no longer available. It was taken by another rider or the request expired.");
        }
      }
      clearParam();
    })();
    return () => {
      cancelled = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  // Notifications safety-net polling.
  //
  // Same idea as the available-orders poll above but slower (~25s) since
  // this is the third line of defense: socket → available-orders poll →
  // notifications inbox. If both real-time channels miss a broadcast, the
  // unread notification row eventually surfaces the offer here.
  useEffect(() => {
    if (!user?.isOnline) {
      if (notificationsRequestRef.current.controller) {
        notificationsRequestRef.current.controller.abort();
      }
      return undefined;
    }

    let cancelled = false;
    let timer = null;
    let consecutiveErrors = 0;

    const BASE_DELAY_MS = 25000;
    const MAX_DELAY_MS = 90000;

    const tick = async () => {
      if (cancelled) return;
      if (activeOrderRef.current || suppressIncomingModal) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }

      try {
        const res = await fetchNotifications();
        if (cancelled || !res?.data?.success) return;
        const result = res.data.result || res.data.data;
        const notifications = result?.notifications || [];
        if (activeOrderRef.current) return;
        for (const n of notifications) {
          const isIncomingOrderType =
            n.type === "order" || n.type === "RETURN_PICKUP_ASSIGNED";
          if (!isIncomingOrderType || n.isRead || !n.data?.orderId) continue;
          const oid = n.data.orderId;
          if (shownOrderIdsRef.current.has(oid)) continue;

          // A stored notification may be days old (the order was taken,
          // cancelled or expired since). Never open a pop-up from it
          // directly — ask the server which requests are really still open.
          const r2 = await fetchAvailableOrders();
          if (cancelled || !r2?.data?.success) return;
          const list = r2.data.results || r2.data.result || [];
          applyAvailableOrdersList(list);
          return;
        }
        consecutiveErrors = 0;
      } catch (error) {
        if (
          error?.code === "ERR_CANCELED" ||
          error?.name === "CanceledError" ||
          error?.name === "AbortError"
        ) {
          return;
        }
        consecutiveErrors += 1;
        /* swallow noisy errors; backoff already throttles retries */
      }
    };

    const computeDelay = () => {
      if (!consecutiveErrors) return BASE_DELAY_MS;
      return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (consecutiveErrors - 1));
    };

    const schedule = () => {
      if (cancelled) return;
      timer = setTimeout(async () => {
        await tick();
        schedule();
      }, computeDelay());
    };

    tick();
    schedule();

    const wakeUp = () => {
      if (cancelled) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      tick();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("focus", wakeUp);
      document.addEventListener("visibilitychange", wakeUp);
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", wakeUp);
        document.removeEventListener("visibilitychange", wakeUp);
      }
      if (notificationsRequestRef.current.controller) {
        notificationsRequestRef.current.controller.abort();
      }
    };
  }, [
    user?.isOnline,
    applyFromBroadcastPayload,
    applyAvailableOrdersList,
    suppressIncomingModal,
    fetchNotifications,
    fetchAvailableOrders,
  ]);

  const skipOrder = useCallback(async ({ timedOut = false } = {}) => {
    const current = activeOrderRef.current;
    if (!current || acceptInFlightRef.current) return;
    try {
      console.log("Delivery Alert - Skipping order:", current.id);
      if (current.isReturnPickup) {
        try {
          await deliveryApi.declineReturnTask(current.id);
        } catch (e) {
          await deliveryApi.rejectReturnPickup(current.id);
        }
      } else {
        await deliveryApi.skipOrder(current.id);
      }
      shownOrderIdsRef.current = new Set(shownOrderIdsRef.current).add(current.id);
      markIncomingOrderHandled(current.id);
      stopOrderRingtone();
      setActiveOrder(null);
      if (timedOut) toast.error("Order request timed out");
      else toast.info("Order skipped");
    } catch (error) {
      console.error("Delivery Alert - Skip failed:", error);
      // Close it on this phone anyway; the server already moved on
      // (expired / taken / cancelled), so don't offer it again.
      shownOrderIdsRef.current = new Set(shownOrderIdsRef.current).add(current.id);
      markIncomingOrderHandled(current.id);
      stopOrderRingtone();
      setActiveOrder(null);
      if (timedOut) toast.error("Order request timed out");
    }
  }, []);

  // Countdown from server deadline (same idea as seller panel)
  useEffect(() => {
    if (!activeOrder) return undefined;
    const left = secondsLeftUntilDeliveryExpiry(activeOrder.expiresAt);
    if (left <= 0) {
      if (!acceptInFlightRef.current) {
        skipOrder({ timedOut: true });
      }
      return undefined;
    }
    setAcceptWindowTotal(left);
    setTimeLeft(left);
    const timer = setInterval(() => {
      const next = secondsLeftUntilDeliveryExpiry(activeOrderRef.current?.expiresAt);
      setTimeLeft(next);
      if (next <= 0) {
        clearInterval(timer);
        if (!acceptInFlightRef.current) {
          skipOrder({ timedOut: true });
        }
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeOrder, skipOrder]);

  // While a request is on screen, re-check it with the server every few
  // seconds. The socket "withdrawn" event closes it instantly when another
  // rider accepts or the order is cancelled — this catches the cases where
  // that event never reached the phone (asleep / network drop / reconnect).
  useEffect(() => {
    const orderId = activeOrder?.id;
    if (!orderId || activeOrder?.isReturnPickup) return undefined;
    let stopped = false;
    const check = async () => {
      if (stopped || acceptInFlightRef.current) return;
      try {
        const res = await deliveryApi.getOfferStatus(orderId, { timeout: 8000 });
        const st = res?.data?.result ?? res?.data?.data;
        if (stopped || !st || st.open !== false) return;
        if (acceptInFlightRef.current) return;
        if (activeOrderRef.current?.id !== orderId) return;
        shownOrderIdsRef.current = new Set(shownOrderIdsRef.current).add(orderId);
        markIncomingOrderHandled(orderId);
        stopOrderRingtone();
        setActiveOrder(null);
        if (st.reason === "accepted_by_you") {
          toast.success("You accepted this order on another device.");
          navigate(`/delivery/order-details/${orderId}`);
        } else if (st.reason !== "skipped") {
          toast.info(offerClosedMessage(st.reason));
        }
      } catch {
        /* offline / 5xx — the countdown and socket still cover it */
      }
    };
    check();
    const timer = setInterval(check, 4000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [activeOrder?.id, activeOrder?.isReturnPickup, navigate]);

  const handleAcceptOrder = async () => {
    if (!activeOrder || acceptInFlightRef.current) return;
    if (
      activeOrder.expiresAt &&
      secondsLeftUntilDeliveryExpiry(activeOrder.expiresAt) <= 0
    ) {
      toast.error("This request has expired. Try the next one.");
      setActiveOrder(null);
      return;
    }
    acceptInFlightRef.current = true;
    setIsAcceptingOrder(true);
    try {
      console.log("Delivery Alert - Accepting order:", activeOrder.id);
      const idem =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${Date.now()}`;
      if (activeOrder.isReturnPickup) {
        try {
          await deliveryApi.acceptReturnTask(activeOrder.id);
        } catch (e) {
          await deliveryApi.acceptReturnPickup(activeOrder.id);
        }
      } else {
        await deliveryApi.acceptOrder(activeOrder.id, idem);
      }
      toast.success("Order accepted!");
      const orderId = activeOrder.id;
      shownOrderIdsRef.current = new Set(shownOrderIdsRef.current).add(orderId);
      markIncomingOrderHandled(orderId);
      stopOrderRingtone();
      setActiveOrder(null);
      if (activeOrder.isReturnPickup) {
        navigate(`/delivery/return-task-details/${orderId}`);
      } else {
        navigate(`/delivery/order-details/${orderId}`);
      }
    } catch (error) {
      console.error("Delivery Alert - Accept failed:", error);
      const msg =
        error.response?.data?.message ||
        (typeof error.response?.data === "string" ? error.response.data : null);
      toast.error(msg || "Failed to accept order");
      setActiveOrder(null);
    } finally {
      acceptInFlightRef.current = false;
      setIsAcceptingOrder(false);
    }
  };

  return (
    <div className="delivery-app min-h-screen bg-gray-50 text-gray-900 font-sans max-w-md mx-auto relative shadow-2xl overflow-hidden border-x border-gray-100">
      {/* Full-screen order alert — portaled so it always stacks above nav/content */}
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {activeOrder && (
              <div
                className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-900/85 backdrop-blur-sm"
                role="dialog"
                aria-modal="true"
                aria-labelledby="delivery-order-alert-title"
              >
                <motion.div
                  key={activeOrder.id}
                  initial={{ scale: 0.92, opacity: 0, y: 24 }}
                  animate={{ scale: 1, opacity: 1, y: 0 }}
                  exit={{ scale: 0.96, opacity: 0, y: 16 }}
                  transition={{ type: "spring", stiffness: 380, damping: 28 }}
                  className="bg-white rounded-[32px] p-6 w-full max-w-[340px] shadow-2xl border-4 border-primary/20"
                >
                  <div className="flex flex-col items-center">
                    <div className="h-16 w-16 bg-primary/10 rounded-full flex items-center justify-center mb-4 animate-bounce">
                      <BellRing className="h-8 w-8 text-primary" />
                    </div>

                    <h2
                      id="delivery-order-alert-title"
                      className="text-xl font-black text-slate-900 mb-1"
                    >
                      {activeOrder.isReturnPickup
                        ? "Return pickup request"
                        : activeOrder.isExpress
                          ? "⚡ Athreya Express request"
                          : "New order request"}
                    </h2>
                    <p className="text-[14px] font-semibold text-slate-700 uppercase tracking-wider mb-4">
                      {activeOrder.isReturnPickup ? "Collect return item" : "Accept or reject"}
                    </p>
                    <div className="flex items-center gap-2 mb-6">
                      <span className="text-2xl font-black text-brand-600">₹{activeOrder.earnings}</span>
                      <span className="text-[14px] font-bold text-slate-600 uppercase tracking-wider font-outfit">
                        Earnings
                      </span>
                    </div>

                    <div className="w-full space-y-4 mb-6">
                      {/* Return Items "Small Cart" */}
                      {activeOrder.isReturnPickup && activeOrder.items?.length > 0 && (
                        <div className="bg-slate-50 p-2.5 rounded-2xl border border-slate-100 flex flex-col gap-2">
                          <p className="text-[12.5px] font-black text-slate-600 uppercase tracking-widest px-1">
                            Return Items ({activeOrder.items.length})
                          </p>
                          <div className="flex gap-2 overflow-x-auto no-scrollbar">
                            {activeOrder.items.map((item, idx) => (
                              <div key={idx} className="flex-shrink-0 flex items-center gap-3 bg-white p-2 rounded-xl border border-slate-100 shadow-sm min-w-[140px]">
                                <div className="h-10 w-10 rounded-lg bg-slate-100 overflow-hidden flex-shrink-0">
                                  {item.image ? (
                                    <img src={item.image} alt="" className="h-full w-full object-cover" />
                                  ) : (
                                    <div className="h-full w-full flex items-center justify-center text-slate-300 font-bold text-[12px]">
                                      NO IMG
                                    </div>
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="text-[13.5px] font-bold text-slate-900 truncate mb-0.5">
                                    {item.name}
                                  </p>
                                  <p className="text-[13.5px] font-black text-primary">
                                    {item.quantity} Unit{item.quantity > 1 ? 's' : ''}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="flex items-start gap-3">
                        <div className="w-5 h-5 rounded-full bg-brand-100 flex items-center justify-center mt-1">
                          <div className="w-2 h-2 rounded-full bg-black " />
                        </div>
                        <div>
                          <p className="text-[13.5px] font-bold text-slate-600 uppercase">
                            {activeOrder.isReturnPickup ? "Customer Pickup" : "Pickup"}
                          </p>
                          <p className="text-[16px] font-bold text-slate-900">{activeOrder.pickup}</p>
                        </div>
                      </div>
                      <div className="flex items-start gap-3">
                        <MapPin className="h-5 w-5 text-rose-500 mt-1 shrink-0" />
                        <div>
                          <p className="text-[13.5px] font-bold text-slate-600 uppercase">
                            {activeOrder.isReturnPickup ? "Return To Seller" : "Drop"}
                          </p>
                          <p className="text-[16px] font-bold text-slate-900 line-clamp-2">{activeOrder.drop}</p>
                        </div>
                      </div>
                    </div>

                    {(activeOrder.distance || activeOrder.estTime) && (
                      <div className="w-full mb-4 rounded-2xl bg-slate-50 border border-slate-100 px-4 py-2.5 flex items-center justify-between gap-3">
                        <span className="text-[14px] font-bold text-slate-600">{activeOrder.distance}</span>
                        {activeOrder.estTime && (
                          <span className="text-[14px] font-black text-primary whitespace-nowrap">{activeOrder.estTime}</span>
                        )}
                      </div>
                    )}

                    <div className="w-full h-1.5 bg-slate-100 rounded-full mb-2 overflow-hidden">
                      <motion.div
                        key={`${activeOrder.id}-${acceptWindowTotal}`}
                        initial={{ width: "100%" }}
                        animate={{ width: "0%" }}
                        transition={{
                          duration: Math.max(1, acceptWindowTotal || 60),
                          ease: "linear",
                        }}
                        className={timeLeft < 10 ? "bg-rose-500 h-full" : "bg-primary h-full"}
                      />
                    </div>
                    <p className="text-[13.5px] font-bold text-slate-600 mb-4 w-full text-center">
                      {timeLeft}s left to respond
                    </p>

                    <div className="grid grid-cols-2 gap-4 w-full">
                      <button
                        type="button"
                        onClick={skipOrder}
                        disabled={isAcceptingOrder}
                        className="py-4 rounded-2xl bg-slate-100 text-slate-700 font-black text-[14px] uppercase tracking-wider hover:bg-slate-200/80 disabled:opacity-50 disabled:pointer-events-none"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        onClick={handleAcceptOrder}
                        disabled={isAcceptingOrder}
                        className="py-4 rounded-2xl bg-primary text-primary-foreground font-black text-[14px] uppercase tracking-wider shadow-lg shadow-primary/30 active:scale-95 disabled:opacity-60 disabled:pointer-events-none"
                      >
                        {isAcceptingOrder ? "Accepting…" : "Accept"}
                      </button>
                    </div>
                  </div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body,
        )}

      {shouldShowBottomNav && (
        <div className="fixed top-3 right-3 z-[300]">
          <LanguagePicker
            renderTrigger={({ toggle }) => (
              <button
                type="button"
                onClick={toggle}
                title="Change language"
                className="flex items-center gap-1 bg-white/95 backdrop-blur-sm border border-gray-200 shadow-md rounded-full px-2.5 py-1.5 text-gray-700 active:scale-95 transition-transform"
              >
                <Languages className="h-3.5 w-3.5" />
                <span className="text-[13.5px] font-black">
                  {LANGUAGES.find((l) => l.code === language)?.code.toUpperCase() || "EN"}
                </span>
              </button>
            )}
          />
        </div>
      )}

      <main
        className={`h-full min-h-screen overflow-y-auto ${shouldShowBottomNav ? "pb-24" : ""} no-scrollbar`}>
        <Outlet />
      </main>

      {shouldShowBottomNav && <BottomNav />}
      <Toaster position="top-center" />
    </div>
  );
};

export default DeliveryLayout;
