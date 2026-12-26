import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
  GoogleMap,
  useJsApiLoader,
  Marker,
  Polyline,
  OverlayViewF,
  OVERLAY_MOUSE_TARGET,
} from "@react-google-maps/api";
import {
  ArrowLeft,
  ArrowRight,
  LocateFixed,
  MapPin,
  Pencil,
  Clock,
  IndianRupee,
  Wallet,
  ChevronDown,
  Check,
  Loader2,
  X,
  Home,
  Navigation,
  Map as MapIcon,
  MessageSquarePlus,
  CalendarClock,
} from "lucide-react";
import { toast } from "sonner";
import PlaceSearchInput from "@/shared/components/PlaceSearchInput";
import MapPicker from "@/shared/components/MapPicker";
import { customerApi } from "../../services/customerApi";
import {
  GOOGLE_MAPS_LIBRARIES,
  GOOGLE_MAPS_SCRIPT_ID,
} from "@/core/services/googleMapsLoader";

const DEFAULT_COORDS = { lat: 17.7833, lng: 80.85 };

const CLEAN_MAP_STYLES = [
  { featureType: "poi", elementType: "labels", stylers: [{ visibility: "off" }] },
  { featureType: "transit", elementType: "labels.icon", stylers: [{ visibility: "off" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#dbeafe" }] },
  { featureType: "landscape.natural", elementType: "geometry", stylers: [{ color: "#e8f5e9" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ color: "#bbf7d0" }] },
  { featureType: "road.highway", elementType: "geometry.fill", stylers: [{ color: "#fef08a" }] },
  { featureType: "road.highway", elementType: "geometry.stroke", stylers: [{ color: "#fde047" }] },
  { featureType: "road.arterial", elementType: "geometry.fill", stylers: [{ color: "#ffffff" }] },
  { featureType: "road.local", elementType: "geometry.fill", stylers: [{ color: "#f8fafc" }] },
];

const calculateHaversineKm = (lat1, lon1, lat2, lon2) => {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return 1.5;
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

const getShortPlaceName = (fullAddress, fallback = "Selected Point") => {
  if (!fullAddress) return fallback;
  const cleaned = String(fullAddress).trim();
  const firstPart = cleaned.split(",")[0]?.trim() || cleaned;
  return firstPart.length > 22 ? `${firstPart.slice(0, 21)}…` : firstPart;
};

const formatCompactEta = (fareQuote, distanceKm) => {
  const raw = fareQuote?.eta?.label;
  if (raw) {
    // Keep concise display like "12 min" if a label like "10-15 mins" or "12 min" is returned
    return String(raw).replace(/\s*mins$/i, " min");
  }
  const mins = Math.max(3, Math.round((Number(distanceKm) || 1.5) * 3.2));
  return `${mins} min`;
};

const makePinSvgUrl = (fillColor, innerColor = "#ffffff") => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="38" height="48" viewBox="0 0 38 48">
    <ellipse cx="19" cy="44" rx="8" ry="3.2" fill="rgba(0,0,0,0.22)"/>
    <path d="M19 2C10.16 2 3 9.16 3 18c0 11.2 16 26 16 26s16-14.8 16-26c0-8.84-7.16-16-16-16z" fill="${fillColor}" stroke="#ffffff" stroke-width="2.5"/>
    <circle cx="19" cy="18" r="6" fill="${innerColor}"/>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
};

const formatClock = (hhmm) => {
  const [h, m] = String(hhmm || "00:00").split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m || 0).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

const BottomGreenWave = () => (
  <svg
    viewBox="0 0 400 28"
    preserveAspectRatio="none"
    aria-hidden="true"
    className="w-full h-6 block shrink-0 pointer-events-none select-none"
  >
    <path
      d="M0,18 C90,2 170,26 265,12 C320,4 365,6 400,14 L400,28 L0,28 Z"
      fill="#4ade80"
      fillOpacity="0.45"
    />
    <path
      d="M0,22 C110,6 210,28 310,12 C355,5 382,10 400,16 L400,28 L0,28 Z"
      fill="#16a34a"
    />
  </svg>
);

const BookRideFlow = ({
  navigate,
  currentLocation,
  refreshLocation,
  settings,
  user,
  allAddresses = [],
}) => {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";
  const { isLoaded, loadError } = useJsApiLoader({
    id: GOOGLE_MAPS_SCRIPT_ID,
    googleMapsApiKey: apiKey,
    libraries: GOOGLE_MAPS_LIBRARIES,
  });

  // Step 1: confirm/move pickup point; Step 2: route, fare, payment & book
  const [step, setStep] = useState(1);

  // Pickup state
  const initialPickupCoords = useMemo(() => {
    const lat = Number(currentLocation?.latitude);
    const lng = Number(currentLocation?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && !currentLocation?.isPlaceholder) {
      return { lat, lng };
    }
    return DEFAULT_COORDS;
  }, [currentLocation?.latitude, currentLocation?.longitude, currentLocation?.isPlaceholder]);

  const [pickupCoords, setPickupCoords] = useState(initialPickupCoords);
  const [pickupAddress, setPickupAddress] = useState(
    !currentLocation?.isPlaceholder
      ? currentLocation?.name || currentLocation?.address || "Detecting pickup location…"
      : "Move map to set pickup location",
  );
  const [pickupCity, setPickupCity] = useState(currentLocation?.city || "Aswapuram");
  const [isDraggingMap, setIsDraggingMap] = useState(false);
  const [isReverseGeocoding, setIsReverseGeocoding] = useState(false);
  const [isLocatingGps, setIsLocatingGps] = useState(false);

  // Drop state
  const [dropLocation, setDropLocation] = useState(null); // { lat, lng, address, city, name, phone }

  // Overlays / Sheets
  const [showPickupEditSheet, setShowPickupEditSheet] = useState(false);
  const [showDropSheet, setShowDropSheet] = useState(false);
  const [showMapDropPicker, setShowMapDropPicker] = useState(false);
  const [showMapPickupPicker, setShowMapPickupPicker] = useState(false);
  const [showPaymentMenu, setShowPaymentMenu] = useState(false);
  const [showExtraOptions, setShowExtraOptions] = useState(false);

  // Booking options
  const [paymentMode, setPaymentMode] = useState("COD");
  const [riderInstructions, setRiderInstructions] = useState("");
  const [riderTiming, setRiderTiming] = useState("instant");
  const [riderScheduleTime, setRiderScheduleTime] = useState("");
  const [riderScheduleDay, setRiderScheduleDay] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  // Route & Quote state
  const [routePath, setRoutePath] = useState([]);
  const [routeDistanceKm, setRouteDistanceKm] = useState(null);
  const [fareQuote, setFareQuote] = useState(null);
  const [isQuoting, setIsQuoting] = useState(false);

  const mapRef = useRef(null);
  const initialCenterRef = useRef(initialPickupCoords);
  const geocodeSeqRef = useRef(0);
  const skipNextIdleRef = useRef(false);
  const hasSeededGpsRef = useRef(false);

  const onlinePaymentOn = settings?.onlineEnabled !== false;
  useEffect(() => {
    if (!onlinePaymentOn && paymentMode === "ONLINE") {
      setPaymentMode("COD");
    }
  }, [onlinePaymentOn, paymentMode]);

  const timingRules = useMemo(
    () => ({
      instantEnabled: true,
      scheduleEnabled: true,
      minLeadMinutes: 30,
      maxDaysAhead: 0,
      windowStart: "07:00",
      windowEnd: "22:00",
      ...(fareQuote?.schedule || {}),
    }),
    [fareQuote?.schedule],
  );

  useEffect(() => {
    if (!timingRules.instantEnabled && timingRules.scheduleEnabled && riderTiming === "instant") {
      setRiderTiming("scheduled");
    }
    if (!timingRules.scheduleEnabled && riderTiming === "scheduled") {
      setRiderTiming("instant");
    }
  }, [timingRules.instantEnabled, timingRules.scheduleEnabled, riderTiming]);

  const scheduleDayOptions = useMemo(
    () =>
      Array.from({ length: timingRules.maxDaysAhead + 1 }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() + i);
        return {
          value: i,
          label:
            i === 0
              ? "Today"
              : i === 1
                ? "Tomorrow"
                : d.toLocaleDateString("en-IN", {
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                  }),
        };
      }),
    [timingRules.maxDaysAhead],
  );

  // Seed live GPS coordinates once LocationContext resolves (if user hasn't moved the pin yet)
  useEffect(() => {
    if (hasSeededGpsRef.current) return;
    const lat = Number(currentLocation?.latitude);
    const lng = Number(currentLocation?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && !currentLocation?.isPlaceholder) {
      hasSeededGpsRef.current = true;
      const next = { lat, lng };
      setPickupCoords(next);
      setPickupAddress(currentLocation.name || currentLocation.address || "Current Location");
      if (currentLocation.city) setPickupCity(currentLocation.city);
      if (mapRef.current && step === 1) {
        skipNextIdleRef.current = true;
        mapRef.current.panTo(next);
      }
    }
  }, [currentLocation, step]);

  // Reverse geocode coordinates into a clean address string
  const reverseGeocode = useCallback(async (lat, lng) => {
    if (!window.google?.maps?.Geocoder) return;
    const seq = ++geocodeSeqRef.current;
    setIsReverseGeocoding(true);
    try {
      const geocoder = new window.google.maps.Geocoder();
      const result = await new Promise((resolve) => {
        geocoder.geocode({ location: { lat, lng } }, (results, status) => {
          resolve(status === "OK" && results?.[0] ? results[0] : null);
        });
      });
      if (seq !== geocodeSeqRef.current) return;
      if (result) {
        const components = result.address_components || [];
        const sublocality =
          components.find((c) => c.types?.includes("sublocality_level_1") || c.types?.includes("sublocality"))
            ?.long_name || "";
        const neighborhood =
          components.find((c) => c.types?.includes("neighborhood"))?.long_name || "";
        const city =
          components.find((c) => c.types?.includes("locality") || c.types?.includes("administrative_area_level_3"))
            ?.long_name || "Aswapuram";
        const route = components.find((c) => c.types?.includes("route"))?.long_name || "";

        const concise = [route || neighborhood || sublocality, city]
          .filter(Boolean)
          .filter((v, i, arr) => arr.indexOf(v) === i)
          .join(", ");

        setPickupAddress(concise || result.formatted_address);
        setPickupCity(city);
      } else {
        setPickupAddress(`Pinned Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`);
      }
    } catch {
      if (seq === geocodeSeqRef.current) {
        setPickupAddress(`Pinned Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`);
      }
    } finally {
      if (seq === geocodeSeqRef.current) {
        setIsReverseGeocoding(false);
      }
    }
  }, []);

  // Recenter to GPS
  const handleLocateGps = useCallback(async () => {
    setIsLocatingGps(true);
    const toastId = toast.loading("Finding your GPS location...");
    try {
      const applyCoords = async (lat, lng, fallbackName = "") => {
        const next = { lat, lng };
        hasSeededGpsRef.current = true;
        skipNextIdleRef.current = true;
        setPickupCoords(next);
        if (mapRef.current) {
          mapRef.current.panTo(next);
          if ((mapRef.current.getZoom() || 0) < 16) {
            mapRef.current.setZoom(16);
          }
        }
        if (fallbackName) {
          setPickupAddress(fallbackName);
        } else {
          await reverseGeocode(lat, lng);
        }
        toast.success("Pickup set to your GPS location", { id: toastId });
      };

      if (navigator.geolocation) {
        const pos = await new Promise((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (p) => resolve({ ok: true, lat: p.coords.latitude, lng: p.coords.longitude }),
            () => {
              navigator.geolocation.getCurrentPosition(
                (p2) => resolve({ ok: true, lat: p2.coords.latitude, lng: p2.coords.longitude }),
                () => resolve({ ok: false }),
                { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 },
              );
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
          );
        });
        if (pos.ok) {
          await applyCoords(pos.lat, pos.lng);
          return;
        }
      }

      const refreshed = await refreshLocation?.();
      if (
        refreshed?.ok &&
        Number.isFinite(refreshed.location?.latitude) &&
        Number.isFinite(refreshed.location?.longitude)
      ) {
        await applyCoords(
          refreshed.location.latitude,
          refreshed.location.longitude,
          refreshed.location.name || refreshed.location.address || "",
        );
      } else {
        toast.error("Could not fetch GPS location", { id: toastId });
      }
    } catch {
      toast.error("Could not fetch GPS location", { id: toastId });
    } finally {
      setIsLocatingGps(false);
    }
  }, [refreshLocation, reverseGeocode]);

  // Step 1 map drag handlers
  const handleMapDragStart = useCallback(() => {
    if (step !== 1) return;
    setIsDraggingMap(true);
  }, [step]);

  const handleMapIdle = useCallback(() => {
    if (step !== 1 || !mapRef.current) return;
    setIsDraggingMap(false);
    if (skipNextIdleRef.current) {
      skipNextIdleRef.current = false;
      return;
    }
    const c = mapRef.current.getCenter();
    if (!c) return;
    const lat = c.lat();
    const lng = c.lng();
    const movedEnough =
      Math.abs(lat - pickupCoords.lat) > 0.0001 || Math.abs(lng - pickupCoords.lng) > 0.0001;
    if (movedEnough) {
      hasSeededGpsRef.current = true;
      setPickupCoords({ lat, lng });
      reverseGeocode(lat, lng);
    }
  }, [step, pickupCoords.lat, pickupCoords.lng, reverseGeocode]);

  const handleMapLoad = useCallback((map) => {
    mapRef.current = map;
  }, []);

  // Fit bounds when entering Step 2
  const fitRouteBounds = useCallback(
    (map, origin, destination, pathPoints = []) => {
      if (!map || !window.google?.maps?.LatLngBounds || !origin || !destination) return;
      const bounds = new window.google.maps.LatLngBounds();
      bounds.extend(origin);
      bounds.extend(destination);
      pathPoints.forEach((pt) => bounds.extend(pt));
      map.fitBounds(bounds, { top: 96, right: 64, bottom: 32, left: 64 });
    },
    [],
  );

  // Fetch driving route polyline when in Step 2
  useEffect(() => {
    if (step !== 2 || !dropLocation || !isLoaded || !window.google?.maps) return;
    let cancelled = false;
    const origin = { lat: Number(pickupCoords.lat), lng: Number(pickupCoords.lng) };
    const destination = { lat: Number(dropLocation.lat), lng: Number(dropLocation.lng) };

    const service = new window.google.maps.DirectionsService();
    service.route(
      {
        origin,
        destination,
        travelMode: window.google.maps.TravelMode.DRIVING,
      },
      (result, status) => {
        if (cancelled) return;
        if (status === "OK" && result?.routes?.[0]) {
          const route = result.routes[0];
          const pts = (route.overview_path || []).map((p) => ({
            lat: p.lat(),
            lng: p.lng(),
          }));
          setRoutePath(pts.length > 1 ? pts : [origin, destination]);
          const meters = route.legs?.[0]?.distance?.value;
          if (Number.isFinite(meters)) {
            setRouteDistanceKm(Number((meters / 1000).toFixed(2)));
          }
          fitRouteBounds(mapRef.current, origin, destination, pts);
        } else {
          setRoutePath([origin, destination]);
          setRouteDistanceKm(null);
          fitRouteBounds(mapRef.current, origin, destination);
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [step, pickupCoords.lat, pickupCoords.lng, dropLocation, isLoaded, fitRouteBounds]);

  // Refit map when switching back to Step 1
  useEffect(() => {
    if (step === 1 && mapRef.current) {
      skipNextIdleRef.current = true;
      mapRef.current.panTo(pickupCoords);
      mapRef.current.setZoom(16);
    }
    // Only run when step changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // Fetch server fare quote when Step 2 has pickup + drop
  useEffect(() => {
    if (!dropLocation) {
      setFareQuote(null);
      return undefined;
    }
    let cancelled = false;
    setIsQuoting(true);
    const timer = setTimeout(async () => {
      try {
        const res = await customerApi.quoteExpressFare({
          service: "rider_delivery",
          pickupAddress: { location: { lat: pickupCoords.lat, lng: pickupCoords.lng } },
          address: { location: { lat: dropLocation.lat, lng: dropLocation.lng } },
          timing: riderTiming,
        });
        if (!cancelled && res.data?.success) {
          setFareQuote(res.data.result);
        }
      } catch {
        if (!cancelled) setFareQuote(null);
      } finally {
        if (!cancelled) setIsQuoting(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pickupCoords.lat, pickupCoords.lng, dropLocation, riderTiming]);

  const serviceUnavailable = fareQuote?.serviceEnabled === false;
  const outsideRadius = fareQuote?.withinRadius === false;

  const fallbackDistance = useMemo(() => {
    if (!dropLocation) return 0;
    return calculateHaversineKm(
      pickupCoords.lat,
      pickupCoords.lng,
      dropLocation.lat,
      dropLocation.lng,
    );
  }, [pickupCoords, dropLocation]);

  const displayDistanceKm = fareQuote?.distanceKm ?? routeDistanceKm ?? fallbackDistance;
  const displayTimeLabel = useMemo(() => {
    if (riderTiming === "scheduled" && riderScheduleTime) {
      return formatClock(riderScheduleTime);
    }
    return formatCompactEta(fareQuote, displayDistanceKm);
  }, [riderTiming, riderScheduleTime, fareQuote, displayDistanceKm]);

  const rideFareAmount = Number(fareQuote?.fare?.total);
  const displayFareLabel = Number.isFinite(rideFareAmount)
    ? `₹ ${Math.round(rideFareAmount)}`
    : isQuoting
      ? "…"
      : "—";

  const pickupPinIcon = useMemo(() => makePinSvgUrl("#16a34a"), []);
  const dropPinIcon = useMemo(() => makePinSvgUrl("#ef4444"), []);

  // Select Drop Handler -> advance to Step 2
  const applyDropSelection = useCallback((place) => {
    if (!place || !Number.isFinite(Number(place.lat)) || !Number.isFinite(Number(place.lng))) {
      toast.error("Please choose a valid drop location");
      return;
    }
    const addr = place.fullAddress || place.address || place.name || "Selected Drop Location";
    setDropLocation({
      lat: Number(place.lat),
      lng: Number(place.lng),
      address: addr,
      city: place.city || "Aswapuram",
      name: place.name || user?.name || "Drop Contact",
      phone: place.phone || user?.phone || user?.phoneNumber || "",
    });
    setShowDropSheet(false);
    setShowMapDropPicker(false);
    setStep(2);
  }, [user]);

  // Select Pickup Handler
  const applyPickupSelection = useCallback((place) => {
    if (!place || !Number.isFinite(Number(place.lat)) || !Number.isFinite(Number(place.lng))) {
      toast.error("Please choose a valid pickup location");
      return;
    }
    const next = { lat: Number(place.lat), lng: Number(place.lng) };
    hasSeededGpsRef.current = true;
    skipNextIdleRef.current = true;
    setPickupCoords(next);
    setPickupAddress(place.fullAddress || place.address || place.name || "Selected Pickup Location");
    if (place.city) setPickupCity(place.city);
    setShowPickupEditSheet(false);
    setShowMapPickupPicker(false);
    if (mapRef.current && step === 1) {
      mapRef.current.panTo(next);
      mapRef.current.setZoom(16);
    }
  }, [step]);

  // Submit booking
  const handleBookRide = async () => {
    if (!dropLocation) {
      setShowDropSheet(true);
      return;
    }
    if (serviceUnavailable) {
      toast.error("Ride booking is temporarily unavailable right now.");
      return;
    }
    if (outsideRadius) {
      toast.error(
        `This location is outside the service area (max ${fareQuote?.maxDistanceKm || ""} km).`,
      );
      return;
    }

    let riderScheduledAtIso;
    if (riderTiming === "instant" && !timingRules.instantEnabled) {
      toast.error("Instant rider is currently unavailable. Please schedule a time.");
      setShowExtraOptions(true);
      return;
    }
    if (riderTiming === "scheduled") {
      if (!timingRules.scheduleEnabled) {
        toast.error("Scheduling is currently unavailable. Please choose Instant Rider.");
        return;
      }
      if (!riderScheduleTime) {
        toast.error("Please choose your preferred pickup time");
        setShowExtraOptions(true);
        return;
      }
      const [hh, mm] = riderScheduleTime.split(":").map(Number);
      const when = new Date();
      when.setDate(when.getDate() + Number(riderScheduleDay || 0));
      when.setHours(hh, mm, 0, 0);
      if (when.getTime() < Date.now() + timingRules.minLeadMinutes * 60 * 1000) {
        toast.error(`Pick a time at least ${timingRules.minLeadMinutes} minutes from now`);
        setShowExtraOptions(true);
        return;
      }
      if (riderScheduleTime < timingRules.windowStart || riderScheduleTime > timingRules.windowEnd) {
        toast.error(
          `Pickups are available between ${formatClock(timingRules.windowStart)} and ${formatClock(timingRules.windowEnd)}`,
        );
        setShowExtraOptions(true);
        return;
      }
      riderScheduledAtIso = when.toISOString();
    }

    setSubmitting(true);
    const toastId = toast.loading("Confirming your Athreya ride booking...");

    try {
      const senderPhone = user?.phone || user?.phoneNumber || "";
      const receiverPhone = dropLocation.phone || senderPhone;
      const parcelDetailsText =
        `🛵 [RIDER PICKUP REQUEST]\n` +
        `📝 Instructions: ${riderInstructions}\n` +
        `📏 Estimated Distance: ${displayDistanceKm} km\n` +
        `⏱️ Schedule: ${riderTiming === "instant" ? "Immediate Instant Pickup" : `Scheduled: ${riderScheduleTime}`}\n` +
        `📤 Pickup: ${pickupAddress} (Phone: ${senderPhone})\n` +
        `📥 Drop: ${dropLocation.address} (Phone: ${receiverPhone})`;

      const payload = {
        sellerId: undefined,
        pickupAddress: {
          name: user?.name || "Pickup Contact",
          phone: senderPhone,
          address: pickupAddress,
          location: { lat: pickupCoords.lat, lng: pickupCoords.lng },
        },
        parcelDetails: parcelDetailsText.trim(),
        pickupType: "prepaid",
        billAmount: 0,
        address: {
          name: dropLocation.name || user?.name || "Drop Contact",
          phone: receiverPhone,
          address: dropLocation.address,
          city: dropLocation.city || pickupCity || "Aswapuram",
          location: { lat: dropLocation.lat, lng: dropLocation.lng },
        },
        paymentMode,
        expressService: "rider_delivery",
        expressMeta: {
          instructions: riderInstructions,
          timing: riderTiming,
          scheduledAt: riderScheduledAtIso,
          distanceKm: displayDistanceKm,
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

        toast.success("⚡ Ride booked! Finding a nearby Athreya rider...", { id: toastId });
        navigate(`/orders/${orderId || ""}`);
      } else {
        throw new Error(res.data?.message || "Failed to book ride");
      }
    } catch (err) {
      toast.error(
        err?.response?.data?.message || err?.message || "Failed to book ride. Please try again.",
        { id: toastId },
      );
    } finally {
      setSubmitting(false);
    }
  };

  // Saved addresses with valid coordinates
  const selectableAddresses = useMemo(
    () =>
      allAddresses.filter(
        (addr) =>
          Number.isFinite(Number(addr?.location?.lat)) &&
          Number.isFinite(Number(addr?.location?.lng)),
      ),
    [allAddresses],
  );

  const pickupShortLabel = getShortPlaceName(pickupAddress, "Pickup");
  const dropShortLabel = getShortPlaceName(dropLocation?.address, "Drop");

  const showForcedSchedule = !timingRules.instantEnabled && timingRules.scheduleEnabled;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#eef2f4] overflow-hidden font-sans">
      {/* ===================================================
          MAP LAYER (Full-screen in Step 1, Top half in Step 2)
      =================================================== */}
      <div className="relative flex-1 min-h-0 w-full">
        {loadError || !apiKey ? (
          <div className="h-full w-full flex flex-col items-center justify-center bg-[#f1f5f9] px-6 text-center gap-3">
            <div className="h-14 w-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center">
              <MapIcon className="h-7 w-7" />
            </div>
            <p className="text-[15px] font-bold text-slate-800">
              Map preview is currently unavailable
            </p>
            <p className="text-[13px] text-slate-500 max-w-xs">
              You can still search and pick your pickup and drop addresses below.
            </p>
          </div>
        ) : !isLoaded ? (
          <div className="h-full w-full flex items-center justify-center bg-[#f1f5f9]">
            <Loader2 className="h-8 w-8 animate-spin text-emerald-600" />
          </div>
        ) : (
          <GoogleMap
            onLoad={handleMapLoad}
            mapContainerStyle={{ width: "100%", height: "100%" }}
            center={initialCenterRef.current}
            zoom={16}
            onDragStart={handleMapDragStart}
            onIdle={handleMapIdle}
            options={{
              disableDefaultUI: true,
              zoomControl: false,
              streetViewControl: false,
              mapTypeControl: false,
              fullscreenControl: false,
              clickableIcons: false,
              gestureHandling: "greedy",
              styles: CLEAN_MAP_STYLES,
            }}
          >
            {step === 2 && dropLocation && (
              <>
                <Polyline
                  path={
                    routePath.length > 1
                      ? routePath
                      : [pickupCoords, { lat: dropLocation.lat, lng: dropLocation.lng }]
                  }
                  options={{
                    strokeColor: "#1d6bff",
                    strokeOpacity: 0.96,
                    strokeWeight: 5,
                    geodesic: true,
                    zIndex: 1,
                  }}
                />

                {/* Pickup pin + floating label */}
                <Marker
                  position={pickupCoords}
                  icon={{
                    url: pickupPinIcon,
                    scaledSize: new window.google.maps.Size(34, 42),
                    anchor: new window.google.maps.Point(17, 40),
                  }}
                  onClick={() => setShowPickupEditSheet(true)}
                  zIndex={10}
                />
                <OverlayViewF
                  position={pickupCoords}
                  mapPaneName={OVERLAY_MOUSE_TARGET}
                >
                  <button
                    type="button"
                    onClick={() => setShowPickupEditSheet(true)}
                    style={{ transform: "translate(-50%, calc(-100% - 44px))" }}
                    className="flex items-center gap-2 bg-white rounded-2xl px-3 py-1.5 shadow-[0_6px_20px_rgba(0,0,0,0.16)] border border-slate-100 whitespace-nowrap cursor-pointer active:scale-95 transition-transform"
                  >
                    <MapPin className="h-4 w-4 text-[#16a34a] fill-[#16a34a]/15 shrink-0" />
                    <div className="text-left leading-tight">
                      <div className="text-[12px] font-black text-slate-900">Pickup</div>
                      <div className="text-[11px] font-semibold text-slate-500">
                        {pickupShortLabel}
                      </div>
                    </div>
                  </button>
                </OverlayViewF>

                {/* Drop pin + floating label */}
                <Marker
                  position={{ lat: dropLocation.lat, lng: dropLocation.lng }}
                  icon={{
                    url: dropPinIcon,
                    scaledSize: new window.google.maps.Size(34, 42),
                    anchor: new window.google.maps.Point(17, 40),
                  }}
                  onClick={() => setShowDropSheet(true)}
                  zIndex={10}
                />
                <OverlayViewF
                  position={{ lat: dropLocation.lat, lng: dropLocation.lng }}
                  mapPaneName={OVERLAY_MOUSE_TARGET}
                >
                  <button
                    type="button"
                    onClick={() => setShowDropSheet(true)}
                    style={{ transform: "translate(-50%, calc(-100% - 44px))" }}
                    className="flex items-center gap-2 bg-white rounded-2xl px-3 py-1.5 shadow-[0_6px_20px_rgba(0,0,0,0.16)] border border-slate-100 whitespace-nowrap cursor-pointer active:scale-95 transition-transform"
                  >
                    <MapPin className="h-4 w-4 text-[#ef4444] fill-[#ef4444]/15 shrink-0" />
                    <div className="text-left leading-tight">
                      <div className="text-[12px] font-black text-slate-900">Drop</div>
                      <div className="text-[11px] font-semibold text-slate-500">
                        {dropShortLabel}
                      </div>
                    </div>
                  </button>
                </OverlayViewF>
              </>
            )}
          </GoogleMap>
        )}

        {/* Center Fixed Pickup Pin (Step 1 only) */}
        {step === 1 && isLoaded && !loadError && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10">
            <div className="relative flex flex-col items-center -translate-y-5">
              {/* Green Pickup pill above pin */}
              <div
                className={`mb-1.5 flex items-center gap-1.5 rounded-full bg-[#16a34a] px-3.5 py-1.5 text-white shadow-[0_6px_18px_rgba(22,163,74,0.38)] transition-transform duration-150 ${
                  isDraggingMap ? "-translate-y-2 scale-105" : ""
                }`}
              >
                <MapPin className="h-3.5 w-3.5 fill-white text-[#16a34a]" />
                <span className="text-[13px] font-extrabold tracking-tight">Pickup</span>
              </div>

              {/* Pin + Blue Pulsing Halo */}
              <div className="relative flex items-center justify-center">
                {/* Outer pulsing ring */}
                <div className="absolute -bottom-3 h-14 w-14 rounded-full bg-sky-400/25 animate-ping" />
                <div className="absolute -bottom-2.5 h-12 w-12 rounded-full bg-sky-500/20" />
                <div className="absolute -bottom-0.5 h-4 w-4 rounded-full bg-sky-500/80 ring-4 ring-sky-200/80 shadow-sm" />

                {/* Red Pin SVG */}
                <svg
                  width="38"
                  height="46"
                  viewBox="0 0 38 46"
                  className={`relative z-10 drop-shadow-[0_4px_8px_rgba(0,0,0,0.28)] transition-transform duration-150 ${
                    isDraggingMap ? "-translate-y-3" : ""
                  }`}
                >
                  <path
                    d="M19 2C10.16 2 3 9.16 3 18c0 10.8 16 25 16 25s16-14.2 16-25c0-8.84-7.16-16-16-16z"
                    fill="#ef4444"
                    stroke="#ffffff"
                    strokeWidth="2.2"
                  />
                  <circle cx="19" cy="18" r="6" fill="#991b1b" />
                  <circle cx="19" cy="18" r="3" fill="#ffffff" />
                </svg>
              </div>
            </div>
          </div>
        )}

        {/* Top Floating Header Buttons */}
        <div className="absolute top-0 left-0 right-0 z-20 flex items-center justify-between p-4 pt-safe pointer-events-none">
          <button
            type="button"
            onClick={() => (step === 2 ? setStep(1) : navigate("/"))}
            aria-label="Go back"
            className="pointer-events-auto h-11 w-11 rounded-full bg-white text-slate-900 shadow-[0_4px_14px_rgba(0,0,0,0.14)] border border-slate-100 flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
          >
            <ArrowLeft className="h-5 w-5" strokeWidth={2.5} />
          </button>

          {step === 1 && (
            <button
              type="button"
              onClick={handleLocateGps}
              disabled={isLocatingGps}
              aria-label="Use current GPS location"
              className="pointer-events-auto h-11 w-11 rounded-full bg-white text-slate-900 shadow-[0_4px_14px_rgba(0,0,0,0.14)] border border-slate-100 flex items-center justify-center active:scale-95 transition-transform cursor-pointer disabled:opacity-70"
            >
              {isLocatingGps ? (
                <Loader2 className="h-5 w-5 animate-spin text-emerald-600" />
              ) : (
                <LocateFixed className="h-5 w-5" strokeWidth={2.2} />
              )}
            </button>
          )}
        </div>
      </div>

      {/* ===================================================
          BOTTOM SHEET — STEP 1
      =================================================== */}
      {step === 1 && (
        <div className="relative z-20 bg-white rounded-t-[28px] shadow-[0_-10px_35px_rgba(0,0,0,0.12)] shrink-0">
          <div className="max-w-lg mx-auto px-4 pt-4 pb-3 space-y-3">
            {/* Pickup Address Card */}
            <div className="flex items-center gap-3 rounded-[20px] bg-white border border-slate-200/80 shadow-[0_3px_12px_rgba(15,23,42,0.06)] px-3.5 py-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-50 shrink-0">
                <MapPin className="h-6 w-6 text-[#16a34a] fill-[#16a34a]/20" strokeWidth={2.2} />
              </div>

              <div
                className="min-w-0 flex-1 cursor-pointer"
                onClick={() => setShowPickupEditSheet(true)}
              >
                <div className="text-[15.5px] font-black text-slate-900 leading-tight">
                  Pickup Location
                </div>
                <div className="mt-0.5 text-[13.5px] font-medium text-slate-600 truncate flex items-center gap-1.5">
                  {isReverseGeocoding ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600 shrink-0" />
                      <span>Fetching address…</span>
                    </>
                  ) : (
                    pickupAddress
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowPickupEditSheet(true)}
                aria-label="Edit pickup location"
                className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 hover:bg-slate-200 text-slate-800 shrink-0 transition-colors cursor-pointer"
              >
                <Pencil className="h-4 w-4" strokeWidth={2.3} />
              </button>
            </div>

            {/* Select Drop Location CTA */}
            <button
              type="button"
              onClick={() => setShowDropSheet(true)}
              className="w-full h-[54px] rounded-full bg-gradient-to-b from-[#ffe23b] to-[#ffd000] hover:from-[#ffd91a] hover:to-[#f5c400] text-slate-950 font-black text-[16px] flex items-center justify-center gap-2.5 shadow-[0_8px_20px_rgba(255,208,0,0.4)] active:scale-[0.98] transition-all cursor-pointer"
            >
              <MapPin className="h-5 w-5 text-slate-950" strokeWidth={2.5} />
              <span>Select Drop Location</span>
              <ArrowRight className="h-5 w-5 text-slate-950" strokeWidth={2.5} />
            </button>
          </div>

          <BottomGreenWave />
        </div>
      )}

      {/* ===================================================
          BOTTOM SHEET — STEP 2
      =================================================== */}
      {step === 2 && dropLocation && (
        <div className="relative z-20 bg-white rounded-t-[28px] shadow-[0_-10px_35px_rgba(0,0,0,0.14)] shrink-0 max-h-[62dvh] flex flex-col">
          <div className="overflow-y-auto px-4 pt-3.5 pb-2.5">
            <div className="max-w-lg mx-auto space-y-3">
              {/* Metrics Bar (Distance / Time / Ride Fare) */}
              <div className="grid grid-cols-3 rounded-[20px] bg-[#eaf9ec] border border-[#cef0d3] py-3 px-1">
                <div className="flex flex-col items-center justify-center px-2 border-r border-[#c8eacc]">
                  <MapPin className="h-5 w-5 text-[#16a34a] fill-[#16a34a]/20 mb-1" strokeWidth={2.2} />
                  <div className="text-[16px] font-black text-slate-950 leading-tight whitespace-nowrap">
                    {Number.isFinite(displayDistanceKm)
                      ? `${Number(displayDistanceKm).toFixed(1)} km`
                      : "—"}
                  </div>
                  <div className="text-[11.5px] font-semibold text-slate-600 mt-0.5">
                    Distance
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center px-2 border-r border-[#c8eacc]">
                  <Clock className="h-5 w-5 text-[#eab308] mb-1" strokeWidth={2.4} />
                  <div className="text-[16px] font-black text-slate-950 leading-tight whitespace-nowrap">
                    {displayTimeLabel}
                  </div>
                  <div className="text-[11.5px] font-semibold text-slate-600 mt-0.5">
                    Time
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center px-2">
                  <IndianRupee className="h-5 w-5 text-[#eab308] mb-1" strokeWidth={2.6} />
                  <div className="text-[16px] font-black text-slate-950 leading-tight whitespace-nowrap">
                    {displayFareLabel}
                  </div>
                  <div className="text-[11.5px] font-semibold text-slate-600 mt-0.5">
                    Ride Fare
                  </div>
                </div>
              </div>

              {/* Pickup -> Drop Timeline */}
              <div className="flex items-stretch gap-3 px-1 py-1">
                <div className="flex flex-col items-center py-1.5 shrink-0">
                  <span className="h-4 w-4 rounded-full border-[4px] border-[#16a34a] bg-white" />
                  <span className="w-[2px] flex-1 my-1 border-l-2 border-dashed border-[#4ade80]" />
                  <span className="h-4 w-4 rounded-full border-[4px] border-[#ef4444] bg-white" />
                </div>

                <div className="flex-1 min-w-0 space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setShowPickupEditSheet(true)}
                    className="w-full text-left block hover:bg-slate-50 rounded-xl px-1.5 py-0.5 -mx-1.5 transition-colors cursor-pointer"
                  >
                    <div className="text-[14.5px] font-black text-slate-900 leading-tight">
                      Pickup Location
                    </div>
                    <div className="text-[13px] font-medium text-slate-600 truncate mt-0.5">
                      {pickupAddress}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowDropSheet(true)}
                    className="w-full text-left block hover:bg-slate-50 rounded-xl px-1.5 py-0.5 -mx-1.5 transition-colors cursor-pointer"
                  >
                    <div className="text-[14.5px] font-black text-slate-900 leading-tight">
                      Drop Location
                    </div>
                    <div className="text-[13px] font-medium text-slate-600 truncate mt-0.5">
                      {dropLocation.address}
                    </div>
                  </button>
                </div>
              </div>

              {/* Alerts (if unavailable or out of radius) */}
              {serviceUnavailable && (
                <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-[13px] font-bold text-rose-700">
                  Ride booking is temporarily unavailable. Please try another service.
                </div>
              )}

              {outsideRadius && (
                <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-[13px] font-bold text-rose-700">
                  Outside service area (maximum {fareQuote?.maxDistanceKm} km). Choose a closer point.
                </div>
              )}

              {/* Payment Method Dropdown Card */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => onlinePaymentOn && setShowPaymentMenu((prev) => !prev)}
                  className="w-full flex items-center gap-3 rounded-[18px] bg-white border border-slate-200 shadow-[0_2px_10px_rgba(15,23,42,0.05)] px-3.5 py-2.5 text-left hover:border-emerald-300 transition-colors cursor-pointer"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 shrink-0">
                    <Wallet className="h-6 w-6 text-[#16a34a]" strokeWidth={2.2} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-black text-slate-900 leading-tight">
                      Payment Method
                    </div>
                    <div className="text-[13px] font-medium text-slate-600 mt-0.5">
                      {paymentMode === "ONLINE" ? "Online Payment" : "Cash to Rider (COD)"}
                    </div>
                  </div>
                  <ChevronDown
                    className={`h-5 w-5 text-slate-700 shrink-0 transition-transform duration-200 ${
                      showPaymentMenu ? "rotate-180" : ""
                    }`}
                    strokeWidth={2.4}
                  />
                </button>

                {showPaymentMenu && onlinePaymentOn && (
                  <div className="mt-1.5 rounded-2xl bg-white border border-slate-200 shadow-lg overflow-hidden divide-y divide-slate-100">
                    {[
                      { id: "COD", title: "Cash to Rider (COD)", desc: "Pay directly when your ride completes" },
                      { id: "ONLINE", title: "Online Payment", desc: "UPI, card or netbanking" },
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

              {/* Optional Ride Details (collapsible so UI stays super clean like the mockup) */}
              {(showExtraOptions || showForcedSchedule) && (
                <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-black text-slate-700 uppercase tracking-wide">
                      Ride Options
                    </span>
                    {!showForcedSchedule && (
                      <button
                        type="button"
                        onClick={() => setShowExtraOptions(false)}
                        className="text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>

                  {timingRules.scheduleEnabled && (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={!timingRules.instantEnabled}
                        onClick={() => setRiderTiming("instant")}
                        className={`rounded-xl border px-3 py-2 text-[12.5px] font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                          riderTiming === "instant"
                            ? "bg-emerald-50 border-emerald-500 text-emerald-900"
                            : "bg-white border-slate-200 text-slate-600"
                        }`}
                      >
                        ⚡ Instant Rider
                      </button>
                      <button
                        type="button"
                        onClick={() => setRiderTiming("scheduled")}
                        className={`rounded-xl border px-3 py-2 text-[12.5px] font-bold transition-colors cursor-pointer ${
                          riderTiming === "scheduled"
                            ? "bg-emerald-50 border-emerald-500 text-emerald-900"
                            : "bg-white border-slate-200 text-slate-600"
                        }`}
                      >
                        🕒 Schedule Later
                      </button>
                    </div>
                  )}

                  {riderTiming === "scheduled" && (
                    <div className="grid grid-cols-2 gap-2">
                      {scheduleDayOptions.length > 1 && (
                        <select
                          value={riderScheduleDay}
                          onChange={(e) => setRiderScheduleDay(Number(e.target.value))}
                          className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[13px] font-semibold text-slate-800"
                        >
                          {scheduleDayOptions.map((d) => (
                            <option key={d.value} value={d.value}>
                              {d.label}
                            </option>
                          ))}
                        </select>
                      )}
                      <input
                        type="time"
                        min={timingRules.windowStart}
                        max={timingRules.windowEnd}
                        value={riderScheduleTime}
                        onChange={(e) => setRiderScheduleTime(e.target.value)}
                        className={`rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[13px] font-semibold text-slate-800 ${
                          scheduleDayOptions.length > 1 ? "" : "col-span-2"
                        }`}
                      />
                    </div>
                  )}

                  <input
                    type="text"
                    value={riderInstructions}
                    onChange={(e) => setRiderInstructions(e.target.value)}
                    placeholder="Instructions for rider (optional)…"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-800 placeholder:text-slate-400 outline-none focus:border-emerald-500"
                  />
                </div>
              )}

              {/* Book Ride Now Yellow CTA */}
              <button
                type="button"
                disabled={submitting || serviceUnavailable || outsideRadius}
                onClick={handleBookRide}
                className="w-full h-[54px] rounded-full bg-gradient-to-b from-[#ffe23b] to-[#ffd000] hover:from-[#ffd91a] hover:to-[#f5c400] disabled:opacity-60 text-slate-950 font-black text-[16.5px] flex items-center justify-center gap-2.5 shadow-[0_8px_20px_rgba(255,208,0,0.42)] active:scale-[0.98] transition-all cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-5 w-5 animate-spin text-slate-950" />
                    <span>Booking Ride…</span>
                  </>
                ) : (
                  <>
                    <Check className="h-5 w-5 text-slate-950" strokeWidth={3} />
                    <span>Book Ride Now</span>
                    <ArrowRight className="h-5 w-5 text-slate-950" strokeWidth={2.6} />
                  </>
                )}
              </button>

              {!showExtraOptions && !showForcedSchedule && (
                <div className="flex items-center justify-center gap-4 pt-0.5 text-[12px] font-semibold text-slate-500">
                  {timingRules.scheduleEnabled && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowExtraOptions(true);
                        setRiderTiming("scheduled");
                      }}
                      className="flex items-center gap-1 hover:text-emerald-700 cursor-pointer"
                    >
                      <CalendarClock className="h-3.5 w-3.5" />
                      <span>
                        {riderTiming === "scheduled" && riderScheduleTime
                          ? `Scheduled ${formatClock(riderScheduleTime)}`
                          : "Schedule ride"}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowExtraOptions(true)}
                    className="flex items-center gap-1 hover:text-emerald-700 cursor-pointer"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    <span>{riderInstructions ? "Edit note" : "Add note"}</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          <BottomGreenWave />
        </div>
      )}

      {/* ===================================================
          PICKUP EDIT / SEARCH SHEET
      =================================================== */}
      {showPickupEditSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-black/40 backdrop-blur-[1px]"
          onClick={() => setShowPickupEditSheet(false)}
        >
          <div
            className="w-full max-w-lg mx-auto bg-white rounded-t-[28px] p-4 pb-6 shadow-2xl space-y-3.5 max-h-[82dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="h-3 w-3 rounded-full bg-[#16a34a]" />
                <h2 className="text-[16px] font-black text-slate-900">Edit Pickup Location</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowPickupEditSheet(false)}
                className="h-8 w-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isLoaded && !loadError && (
              <PlaceSearchInput
                placeholder="Search pickup landmark or street…"
                biasCenter={pickupCoords}
                inputClassName="h-11 rounded-xl bg-slate-50 border-slate-200 text-[14px]"
                onPlaceSelected={(place) => applyPickupSelection(place)}
              />
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={async () => {
                  setShowPickupEditSheet(false);
                  await handleLocateGps();
                }}
                className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-50 border border-emerald-200 py-2.5 text-[13px] font-bold text-emerald-800 cursor-pointer"
              >
                <Navigation className="h-4 w-4" />
                Use Current GPS
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPickupEditSheet(false);
                  setShowMapPickupPicker(true);
                }}
                className="flex items-center justify-center gap-1.5 rounded-xl bg-slate-50 border border-slate-200 py-2.5 text-[13px] font-bold text-slate-800 cursor-pointer"
              >
                <MapPin className="h-4 w-4 text-emerald-600" />
                Choose on Map
              </button>
            </div>

            {selectableAddresses.length > 0 && (
              <div className="overflow-y-auto divide-y divide-slate-100 border-t border-slate-100 pt-1">
                {selectableAddresses.map((addr) => (
                  <button
                    key={addr._id || addr.id}
                    type="button"
                    onClick={() =>
                      applyPickupSelection({
                        lat: addr.location.lat,
                        lng: addr.location.lng,
                        address: addr.fullAddress || addr.address,
                        city: addr.city,
                      })
                    }
                    className="w-full py-2.5 flex items-start gap-2.5 text-left hover:bg-slate-50 rounded-lg px-1 cursor-pointer"
                  >
                    <Home className="h-4 w-4 text-emerald-600 mt-1 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-bold text-slate-900 truncate">
                        {addr.label || addr.name || "Saved Address"}
                      </div>
                      <div className="text-[12.5px] text-slate-500 truncate">
                        {addr.fullAddress || addr.address}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================================================
          DROP LOCATION SEARCH / PICKER SHEET
      =================================================== */}
      {showDropSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-black/40 backdrop-blur-[1px]"
          onClick={() => setShowDropSheet(false)}
        >
          <div
            className="w-full max-w-lg mx-auto bg-white rounded-t-[28px] p-4 pb-6 shadow-2xl space-y-3.5 max-h-[84dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="h-3 w-3 rounded-full bg-[#ef4444]" />
                <h2 className="text-[16px] font-black text-slate-900">Select Drop Location</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowDropSheet(false)}
                className="h-8 w-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isLoaded && !loadError && (
              <PlaceSearchInput
                placeholder="Where do you want to go?"
                biasCenter={pickupCoords}
                inputClassName="h-11 rounded-xl bg-slate-50 border-slate-200 text-[14px]"
                onPlaceSelected={(place) => applyDropSelection(place)}
              />
            )}

            <button
              type="button"
              onClick={() => {
                setShowDropSheet(false);
                setShowMapDropPicker(true);
              }}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-50 border border-emerald-200 py-2.5 text-[13.5px] font-bold text-emerald-800 hover:bg-emerald-100 transition-colors cursor-pointer"
            >
              <MapPin className="h-4 w-4 text-[#ef4444]" />
              Select Drop Pin on Map
            </button>

            {selectableAddresses.length > 0 && (
              <div className="overflow-y-auto divide-y divide-slate-100 border-t border-slate-100 pt-1">
                <div className="py-1.5 text-[11px] font-black uppercase tracking-wider text-slate-500">
                  Saved Addresses
                </div>
                {selectableAddresses.map((addr) => (
                  <button
                    key={addr._id || addr.id}
                    type="button"
                    onClick={() =>
                      applyDropSelection({
                        lat: addr.location.lat,
                        lng: addr.location.lng,
                        address: addr.fullAddress || addr.address,
                        city: addr.city,
                        name: addr.name,
                        phone: addr.phone,
                      })
                    }
                    className="w-full py-2.5 flex items-start gap-2.5 text-left hover:bg-slate-50 rounded-lg px-1 cursor-pointer"
                  >
                    <MapPin className="h-4 w-4 text-[#ef4444] mt-1 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-bold text-slate-900 truncate">
                        {addr.label || addr.name || "Saved Address"}
                      </div>
                      <div className="text-[12.5px] text-slate-500 truncate">
                        {addr.fullAddress || addr.address}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Full-screen Map Pickers */}
      <MapPicker
        isOpen={showMapDropPicker}
        onClose={() => setShowMapDropPicker(false)}
        mode="point"
        title="Select Drop Location"
        searchPlaceholder="Search drop address…"
        confirmLabel="Confirm Drop Location"
        initialLocation={dropLocation ? { lat: dropLocation.lat, lng: dropLocation.lng } : pickupCoords}
        onConfirm={(result) => applyDropSelection(result)}
      />

      <MapPicker
        isOpen={showMapPickupPicker}
        onClose={() => setShowMapPickupPicker(false)}
        mode="point"
        title="Select Pickup Location"
        searchPlaceholder="Search pickup address…"
        confirmLabel="Confirm Pickup Location"
        initialLocation={pickupCoords}
        onConfirm={(result) => applyPickupSelection(result)}
      />
    </div>
  );
};

export default BookRideFlow;
