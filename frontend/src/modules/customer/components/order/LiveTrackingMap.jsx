import React, { useEffect, useState, useRef, useMemo, useCallback, memo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { GoogleMap, useJsApiLoader, Marker, Polyline } from "@react-google-maps/api";
import {
  MapPin,
  Navigation,
  Phone,
  MessageSquare,
  Shield,
  Clock,
  Star,
  Search,
  Loader2,
} from "lucide-react";
import customerPin from "@/assets/customer-pin.png";
import storePin from "@/assets/store-pin.png";
import { GOOGLE_MAPS_LIBRARIES, GOOGLE_MAPS_SCRIPT_ID } from "@/core/services/googleMapsLoader";
import { pickRiderHeading, useRiderMarkerIcon } from "@/shared/hooks/useRiderMarkerIcon";

const containerStyle = {
  width: "100%",
  height: "100%",
  minHeight: "350px",
};
const RECENTER_INTERVAL_MS = 15000;
const RIDER_FOCUS_RADIUS_M = 500;
// Below this zoom Google hides most shop, landmark and street names, so the
// map looked empty. When rider + address need more room than this, stay at
// street level around the rider instead (the customer can pinch out).
const MIN_LABEL_ZOOM = 15;
const STREET_ZOOM = 16;
// After the customer pans the map, stop auto-framing for this long.
const USER_PAN_PAUSE_MS = 30 * 1000;

/** Delivery / rider search — not the same as waiting for seller acceptance */
const SEARCHING_STATUSES = [
  "pending",
  "confirmed",
  "delivery_search",
  "DELIVERY_SEARCH",
  "seller_accepted",
  "SELLER_ACCEPTED",
  "created",
  "CREATED",
];

function hasValidLatLng(location) {
  return (
    location &&
    typeof location.lat === "number" &&
    typeof location.lng === "number" &&
    Number.isFinite(location.lat) &&
    Number.isFinite(location.lng)
  );
}

const LiveTrackingMap = memo(({
  status = "out for delivery",
  eta = "--",
  riderName = null,
  riderPhone = null,
  riderRating = null,
  riderLocation,
  sellerLocation,
  destinationLocation,
  routePhase = "pickup",
  routePolyline,
  onOpenInMaps,
  // Fill the parent (full-screen tracking view) instead of a fixed height.
  fullHeight = false,
}) => {
  const mapRef = useRef(null);
  const [mapInstance, setMapInstance] = useState(null);
  const isSearching = SEARCHING_STATUSES.includes(status?.toLowerCase());
  const [progress, setProgress] = useState(0);
  const [dots, setDots] = useState("");

  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";

  const { isLoaded, loadError } = useJsApiLoader({
    id: GOOGLE_MAPS_SCRIPT_ID,
    googleMapsApiKey: apiKey,
    libraries: GOOGLE_MAPS_LIBRARIES,
  });

  const onMapLoad = useCallback((map) => {
    mapRef.current = map;
    setMapInstance(map);
  }, []);
  const onMapUnmount = useCallback(() => {
    mapRef.current = null;
    setMapInstance(null);
  }, []);

  const focusOnRider500m = useCallback((map, rider) => {
    if (!map || !window.google || !hasValidLatLng(rider)) return;
    const center = new window.google.maps.LatLng(rider.lat, rider.lng);
    const bounds = new window.google.maps.LatLngBounds();
    const offsets = [0, 90, 180, 270];
    offsets.forEach((heading) => {
      const point = window.google.maps.geometry.spherical.computeOffset(
        center,
        RIDER_FOCUS_RADIUS_M,
        heading,
      );
      bounds.extend(point);
    });
    map.fitBounds(bounds, 24);
  }, []);

  const activeTargetLocation = routePhase === "delivery" ? destinationLocation : sellerLocation;
  const shouldShowStoreMarker =
    routePhase === "pickup" && hasValidLatLng(sellerLocation);
  const shouldShowCustomerMarker =
    routePhase === "delivery" && hasValidLatLng(destinationLocation);

  // Decode polyline from Firebase
  const decodedPath = useMemo(() => {
    if (!routePolyline?.polyline || !isLoaded || !window.google?.maps?.geometry?.encoding) {
      if (routePolyline && !routePolyline.polyline) {
        console.log("[LiveTrackingMap] Route data exists but no polyline:", routePolyline);
      }
      return null;
    }
    try {
      const decoded = window.google.maps.geometry.encoding.decodePath(routePolyline.polyline);
      console.log(`[LiveTrackingMap] ✓ Decoded polyline with ${decoded.length} points`);
      return decoded;
    } catch (err) {
      console.error("[LiveTrackingMap] Error decoding polyline:", err);
      return null;
    }
  }, [routePolyline, isLoaded]);

  // Point the scooter along the route ahead (it used to always face north).
  const riderHeading = useMemo(
    () =>
      pickRiderHeading({
        path: decodedPath,
        rider: hasValidLatLng(riderLocation) ? riderLocation : null,
        destination: hasValidLatLng(activeTargetLocation) ? activeTargetLocation : null,
      }),
    [decodedPath, riderLocation, activeTargetLocation],
  );
  const riderMarkerIcon = useRiderMarkerIcon(isLoaded, riderHeading);

  const customerMarkerIcon = useMemo(() => {
    if (!isLoaded || !window.google?.maps) return undefined;

    return {
      url: customerPin,
      scaledSize: new window.google.maps.Size(40, 40),
      anchor: new window.google.maps.Point(20, 40),
    };
  }, [isLoaded]);

  const storeMarkerIcon = useMemo(() => {
    if (!isLoaded || !window.google?.maps) return undefined;

    return {
      url: storePin,
      scaledSize: new window.google.maps.Size(40, 40),
      anchor: new window.google.maps.Point(20, 40),
    };
  }, [isLoaded]);

  // Only the first centre goes to <GoogleMap>. Passing a centre that changed on
  // every rider update made the map snap back to the rider and fight the
  // customer's own panning/zooming; the camera effects below move it instead.
  const [initialCenter] = useState(() => {
    if (hasValidLatLng(riderLocation)) return riderLocation;
    if (hasValidLatLng(activeTargetLocation)) return activeTargetLocation;
    return { lat: 20.5937, lng: 78.9629 };
  });

  // Latest positions for the camera helpers (kept in refs so the periodic
  // re-frame does not restart on every rider update). Declared before the
  // camera effects, so it runs first after each render.
  const riderRef = useRef(null);
  const targetRef = useRef(null);
  const pathRef = useRef(null);
  useEffect(() => {
    riderRef.current = hasValidLatLng(riderLocation) ? riderLocation : null;
    targetRef.current = hasValidLatLng(activeTargetLocation) ? activeTargetLocation : null;
    pathRef.current = decodedPath;
  });

  // Frame the rider AND where they are heading (the store, or the customer's
  // own address). Zooming to 500 m around the rider alone hid the customer's
  // pin, so it looked like the map was not showing their location.
  const fitToRiderAndTarget = useCallback(() => {
    const map = mapRef.current;
    if (!map || !window.google?.maps) return;
    const rider = riderRef.current;
    const target = targetRef.current;
    try {
      if (rider && !target) {
        focusOnRider500m(map, rider);
        return;
      }
      const bounds = new window.google.maps.LatLngBounds();
      let points = 0;
      if (rider) {
        bounds.extend(rider);
        points += 1;
      } else if (pathRef.current?.length) {
        pathRef.current.forEach((p) => bounds.extend(p));
        points += pathRef.current.length;
      }
      if (target) {
        bounds.extend(target);
        points += 1;
      }
      if (points === 0) return;
      if (points === 1) {
        map.panTo(rider || target);
        map.setZoom(16);
        return;
      }
      // Room for the ETA card on top and the rider card at the bottom.
      map.fitBounds(bounds, { top: 90, right: 40, bottom: riderName ? 110 : 40, left: 40 });
      // Rider at the door: don't zoom in to building level.
      if ((map.getZoom?.() ?? 0) > 17) map.setZoom(17);
      const keepStreetLevel = () => {
        if ((map.getZoom?.() ?? 0) >= MIN_LABEL_ZOOM) return;
        map.panTo(rider || target);
        map.setZoom(STREET_ZOOM);
      };
      keepStreetLevel();
      // fitBounds may finish its zoom a moment later.
      window.google.maps.event.addListenerOnce(map, "idle", keepStreetLevel);
    } catch (err) {
      console.error("Error fitting bounds:", err);
    }
  }, [focusOnRider500m, riderName]);

  // The customer moved the map: stop auto-framing for a while.
  const [following, setFollowing] = useState(true);
  useEffect(() => {
    if (!mapInstance || !window.google?.maps) return undefined;
    const listener = mapInstance.addListener("dragstart", () => setFollowing(false));
    return () => listener.remove();
  }, [mapInstance]);
  useEffect(() => {
    if (following) return undefined;
    const id = setTimeout(() => setFollowing(true), USER_PAN_PAUSE_MS);
    return () => clearTimeout(id);
  }, [following]);

  const hasRider = hasValidLatLng(riderLocation);

  // Frame once the map is ready, when the rider first appears, and when the
  // phase target changes (store → customer).
  useEffect(() => {
    if (!mapInstance) return;
    fitToRiderAndTarget();
  }, [
    mapInstance,
    hasRider,
    activeTargetLocation?.lat,
    activeTargetLocation?.lng,
    decodedPath,
    fitToRiderAndTarget,
  ]);

  // Re-frame as soon as the rider is about to leave the visible area.
  useEffect(() => {
    if (!mapInstance || !following || !hasRider) return;
    const bounds = mapInstance.getBounds?.();
    if (!bounds) return;
    const ne = bounds.getNorthEast();
    const sw = bounds.getSouthWest();
    const padLat = (ne.lat() - sw.lat()) * 0.15;
    const padLng = (ne.lng() - sw.lng()) * 0.15;
    const inside =
      riderLocation.lat < ne.lat() - padLat &&
      riderLocation.lat > sw.lat() + padLat &&
      riderLocation.lng < ne.lng() - padLng &&
      riderLocation.lng > sw.lng() + padLng;
    if (!inside) fitToRiderAndTarget();
  }, [mapInstance, following, hasRider, riderLocation?.lat, riderLocation?.lng, fitToRiderAndTarget]);

  // And keep the rider + destination framed periodically while following.
  useEffect(() => {
    if (!mapInstance || !following) return undefined;
    const id = setInterval(fitToRiderAndTarget, RECENTER_INTERVAL_MS);
    return () => clearInterval(id);
  }, [mapInstance, following, fitToRiderAndTarget]);

  const recenter = useCallback(() => {
    setFollowing(true);
    fitToRiderAndTarget();
  }, [fitToRiderAndTarget]);

  useEffect(() => {
    const interval = setInterval(() => {
      setProgress((prev) => (prev + 0.5) % 100);
    }, 100);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!isSearching) return;
    const interval = setInterval(() => {
      setDots((prev) => (prev.length >= 3 ? "" : prev + "."));
    }, 500);
    return () => clearInterval(interval);
  }, [isSearching]);

  const norm = status?.toLowerCase?.() || "";
  if (norm === "cancelled" || norm === "canceled") {
    return (
      <div className={`relative w-full ${fullHeight ? "h-full" : "min-h-[220px]"} bg-slate-50 overflow-hidden rounded-b-[2rem] flex flex-col items-center justify-center gap-3 px-6 py-10 border-b border-[#1a6e2e]/20`}>
        <div className="h-14 w-14 rounded-full bg-slate-200 flex items-center justify-center text-slate-600">
          <Clock size={28} />
        </div>
        <h3 className="text-lg font-black text-slate-800 text-center">
          Order cancelled
        </h3>
        <p className="text-sm text-slate-500 text-center max-w-sm font-medium">
          This order is closed. If payment was reserved, any applicable refund
          follows your store policy.
        </p>
      </div>
    );
  }

  if (norm === "seller_pending") {
    return (
      <div className={`relative w-full ${fullHeight ? "h-full" : "min-h-[260px]"} bg-[#1a6e2e]/10 overflow-hidden rounded-b-[2rem] flex flex-col items-center justify-center gap-3 px-6 py-10 border-b border-[#1a6e2e]/20`}>
        <motion.div
          animate={{ scale: [1, 1.05, 1] }}
          transition={{ duration: 2, repeat: Infinity }}
          className="h-16 w-16 bg-[#1a6e2e] rounded-full flex items-center justify-center border border-transparent">
          <Clock size={30} className="text-white" />
        </motion.div>
        <h3 className="text-lg font-black text-gray-800 text-center">
          Waiting for seller to accept
        </h3>
        <p className="text-sm text-gray-500 text-center max-w-sm font-medium">
          The store has up to 60 seconds to confirm. If they don&apos;t, your
          order will be cancelled automatically.
        </p>
      </div>
    );
  }

  // ─── SEARCHING STATE ───────────────────────────────────────────────────
  if (isSearching) {
    return (
      <div className={`relative w-full ${fullHeight ? "h-full" : "h-[320px]"} bg-[#1a6e2e]/10 overflow-hidden rounded-b-[2rem] flex flex-col items-center justify-center gap-4 border-b border-[#1a6e2e]/20`}>
        {/* Animated radar rings */}
        {[1, 2, 3].map((i) => (
          <motion.div
            key={i}
            className="absolute rounded-full border-2 border-[#1a6e2e]/20"
            initial={{ width: 60, height: 60, opacity: 0.8 }}
            animate={{ width: 60 + i * 70, height: 60 + i * 70, opacity: 0 }}
            transition={{
              duration: 2,
              repeat: Infinity,
              delay: i * 0.5,
              ease: "easeOut",
            }}
          />
        ))}

        {/* Center dot */}
        <motion.div
          animate={{ scale: [1, 1.1, 1] }}
          transition={{ duration: 1.5, repeat: Infinity }}
          className="relative z-10 h-16 w-16 bg-[#1a6e2e] rounded-full flex items-center justify-center border border-transparent">
          <Search size={28} className="text-white" />
        </motion.div>

        {/* Text */}
        <div className="relative z-10 text-center px-6">
          <h3 className="text-lg font-black text-gray-800">
            Searching for delivery partner{dots}
          </h3>
          <p className="text-sm text-gray-500 mt-1 font-medium">
            Hang tight! We're finding the best rider near you.
          </p>
        </div>

        {/* Status pill */}
        <motion.div
          animate={{ y: [0, -4, 0] }}
          transition={{ duration: 2, repeat: Infinity }}
          className="relative z-10 bg-white px-4 py-2 rounded-full border border-[#1a6e2e]/20 flex items-center gap-2">
          <div className="h-2 w-2 bg-[#1a6e2e] rounded-full animate-pulse" />
          <span className="text-xs font-bold text-gray-600 uppercase tracking-wider">
            {status === "confirmed" || status === "packed"
              ? "Order Confirmed · Assigning Rider"
              : "Order Placed · Finding Rider"}
          </span>
        </motion.div>
      </div>
    );
  }

  // ─── LIVE TRACKING STATE ───────────────────────────────────────────────
  
  // If Google Maps is not loaded or no API key
  if (!apiKey) {
    return (
      <div className={`relative w-full ${fullHeight ? "h-full" : "h-[350px]"} bg-slate-100 rounded-b-[2rem] flex items-center justify-center text-center px-4`}>
        <p className="text-xs text-slate-500">
          Set <code className="font-mono">VITE_GOOGLE_MAPS_API_KEY</code> to show live tracking.
        </p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className={`relative w-full ${fullHeight ? "h-full" : "h-[350px]"} bg-rose-50 rounded-b-[2rem] flex items-center justify-center text-xs text-rose-700 px-4`}>
        Map failed to load. Check the API key and billing.
      </div>
    );
  }

  if (!isLoaded) {
    return (
      <div className={`relative w-full ${fullHeight ? "h-full" : "h-[350px]"} bg-slate-50 rounded-b-[2rem] flex items-center justify-center`}>
        <Loader2 className="animate-spin text-[#1a6e2e]" size={28} />
      </div>
    );
  }

  return (
    <div className={`relative w-full ${fullHeight ? "h-full" : "h-[350px]"} bg-[#E5E3DF] overflow-hidden rounded-b-[2rem] border-b border-[#1a6e2e]/20`}>
      {/* Google Map */}
      <GoogleMap
        mapContainerStyle={containerStyle}
        center={initialCenter}
        zoom={14}
        onLoad={onMapLoad}
        onUnmount={onMapUnmount}
        options={{
          disableDefaultUI: true,
          zoomControl: false,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
          gestureHandling: "greedy",
          clickableIcons: false,
        }}
      >
        {/* Rider Location Marker */}
        {riderLocation && (
          <Marker
            position={riderLocation}
            title="Delivery Partner"
            icon={riderMarkerIcon}
          />
        )}

        {/* Store Marker */}
        {shouldShowStoreMarker && (
          <Marker
            position={sellerLocation}
            title="Pickup Location"
            icon={storeMarkerIcon}
          />
        )}

        {/* Destination Marker */}
        {shouldShowCustomerMarker && (
          <Marker
            position={destinationLocation}
            title="Your Location"
            icon={customerMarkerIcon}
          />
        )}

        {/* Line connecting rider to destination - use cached polyline if available */}
        {decodedPath && decodedPath.length > 0 ? (
          <Polyline
            path={decodedPath}
            options={{
              strokeColor: "#1a6e2e",
              strokeOpacity: 0.8,
              strokeWeight: 4,
              geodesic: false,
            }}
          />
        ) : riderLocation && hasValidLatLng(activeTargetLocation) ? (
          <Polyline
            path={[riderLocation, activeTargetLocation]}
            options={{
              strokeColor: "#1a6e2e",
              strokeOpacity: 0.6,
              strokeWeight: 3,
              geodesic: true,
            }}
          />
        ) : null}
      </GoogleMap>

      {/* 3. Floating Overlay Cards */}
      <div className="absolute top-4 left-4 right-4 z-40 flex justify-between items-start">
        <motion.div
          initial={{ y: -20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          className="bg-white rounded-2xl p-3 border border-[#1a6e2e]/20 flex items-center gap-3">
          <div className="h-10 w-10 bg-[#1a6e2e]/10 rounded-xl flex items-center justify-center text-[#1a6e2e]">
            <Clock size={20} strokeWidth={2.5} />
          </div>
          <div>
            <p className="text-[12px] font-bold text-gray-500 uppercase tracking-wider">
              Arriving in
            </p>
            <h2 className="text-xl font-black text-gray-900 leading-none">
              {eta}
            </h2>
          </div>
        </motion.div>
        <button
          type="button"
          className="bg-white rounded-full px-3 py-2 border border-[#1a6e2e]/20 cursor-pointer hover:bg-slate-50 transition-colors flex items-center gap-1.5 text-[12px] font-bold text-slate-700"
          onClick={() => {
            if (typeof onOpenInMaps === "function") {
              onOpenInMaps({ riderLocation, destinationLocation });
            }
          }}
        >
          <MapPin size={14} className="text-[#1a6e2e]" />
          Open in Maps
        </button>
      </div>

      {/* 4. Rider Info Card (Compact Bottom) */}
      {riderName && (
        <div className="absolute bottom-2 left-2 right-2 z-40">
          <motion.div
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            className="bg-white rounded-2xl p-3 border border-[#1a6e2e]/20">
            <div className="flex items-center gap-3">
              <div className="relative">
                <div className="h-10 w-10 rounded-full bg-[#1a6e2e]/10 overflow-hidden border-2 border-[#1a6e2e]/20 flex items-center justify-center text-sm font-bold text-[#1a6e2e]">
                  {String(riderName).trim().charAt(0).toUpperCase() || "R"}
                </div>
                {Number(riderRating) > 0 && (
                  <div className="absolute -bottom-0.5 -right-0.5 bg-[#1a6e2e] text-white text-[7px] font-bold px-1 py-0.5 rounded-full flex items-center gap-0.5">
                    {Number(riderRating).toFixed(1)} <Star size={5} fill="white" />
                  </div>
                )}
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="font-bold text-gray-900 text-xs truncate">{riderName}</h3>
                <p className="text-[12px] text-gray-500 flex items-center gap-1">
                  <Shield size={8} />
                  Your delivery partner
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                {riderPhone && (
                  <>
                    <a
                      href={`tel:${riderPhone}`}
                      aria-label="Call delivery partner"
                      className="h-8 w-8 rounded-full bg-[#1a6e2e]/10 flex items-center justify-center text-[#1a6e2e] hover:bg-[#1a6e2e]/20 transition-colors">
                      <Phone size={14} />
                    </a>
                    <a
                      href={`sms:${riderPhone}`}
                      aria-label="Message delivery partner"
                      className="h-8 w-8 rounded-full bg-[#1a6e2e]/10 flex items-center justify-center text-[#1a6e2e] hover:bg-[#1a6e2e]/20 transition-colors">
                      <MessageSquare size={14} />
                    </a>
                  </>
                )}
              </div>
            </div>
          </motion.div>
        </div>
      )}

      {/* The customer moved the map: bring the rider and destination back. */}
      {!following && (
        <button
          type="button"
          onClick={recenter}
          className={`absolute ${riderName ? "bottom-24" : "bottom-10"} right-2 z-40 flex items-center gap-1.5 rounded-full bg-[#1a6e2e] px-3 py-2 text-[12px] font-bold text-white shadow-lg`}
        >
          <Navigation size={14} /> Re-centre
        </button>
      )}

      {/* Location status indicator */}
      {!riderLocation && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 z-30 bg-amber-50 text-amber-900 text-xs px-3 py-2 rounded-lg border border-amber-200">
          Waiting for rider location...
        </div>
      )}
    </div>
  );
}, (prevProps, nextProps) => {
  // Custom comparison function for memo
  // Only re-render if these props actually change
  return (
    prevProps.status === nextProps.status &&
    prevProps.fullHeight === nextProps.fullHeight &&
    prevProps.eta === nextProps.eta &&
    prevProps.riderName === nextProps.riderName &&
    prevProps.riderPhone === nextProps.riderPhone &&
    prevProps.riderRating === nextProps.riderRating &&
    prevProps.riderLocation?.lat === nextProps.riderLocation?.lat &&
    prevProps.riderLocation?.lng === nextProps.riderLocation?.lng &&
    prevProps.sellerLocation?.lat === nextProps.sellerLocation?.lat &&
    prevProps.sellerLocation?.lng === nextProps.sellerLocation?.lng &&
    prevProps.destinationLocation?.lat === nextProps.destinationLocation?.lat &&
    prevProps.destinationLocation?.lng === nextProps.destinationLocation?.lng &&
    prevProps.routePhase === nextProps.routePhase &&
    prevProps.routePolyline?.phase === nextProps.routePolyline?.phase &&
    prevProps.routePolyline?.polyline === nextProps.routePolyline?.polyline &&
    prevProps.routePolyline?.cachedAt === nextProps.routePolyline?.cachedAt
  );
});

LiveTrackingMap.displayName = 'LiveTrackingMap';

export default LiveTrackingMap;

