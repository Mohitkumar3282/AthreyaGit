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
  User,
  Phone,
  MapPin,
  LocateFixed,
  ChevronRight,
  ChevronDown,
  Package,
  Minus,
  Plus,
  FileText,
  Clock,
  IndianRupee,
  Wallet,
  Check,
  Pencil,
  Loader2,
  X,
  Home,
  Navigation,
} from "lucide-react";
import { toast } from "sonner";
import MapPicker from "@/shared/components/MapPicker";
import PlaceSearchInput from "@/shared/components/PlaceSearchInput";
import { customerApi } from "../../services/customerApi";
import {
  GOOGLE_MAPS_LIBRARIES,
  GOOGLE_MAPS_SCRIPT_ID,
} from "@/core/services/googleMapsLoader";

const DEFAULT_COORDS = { lat: 17.7833, lng: 80.85 };
const WEIGHT_OPTIONS = [
  "Up to 1 kg",
  "1-3 kg",
  "3-5 kg",
  "5-10 kg",
  "10-25 kg",
  "25 kg+",
];

const CLEAN_MAP_STYLES = [
  { featureType: "poi", elementType: "labels", stylers: [{ visibility: "off" }] },
  { featureType: "transit", elementType: "labels.icon", stylers: [{ visibility: "off" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#dbeafe" }] },
  { featureType: "landscape.natural", elementType: "geometry", stylers: [{ color: "#e8f5e9" }] },
  { featureType: "poi.park", elementType: "geometry", stylers: [{ color: "#bbf7d0" }] },
  { featureType: "road.highway", elementType: "geometry.fill", stylers: [{ color: "#fef08a" }] },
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

const formatCompactEta = (fareQuote, distanceKm) => {
  const raw = fareQuote?.eta?.label;
  if (raw) {
    return String(raw).replace(/\s*mins$/i, " min");
  }
  const mins = Math.max(4, Math.round((Number(distanceKm) || 1.5) * 3.2));
  return `${mins} min`;
};

const makePinSvgUrl = (fillColor) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="44" viewBox="0 0 34 44">
    <ellipse cx="17" cy="40" rx="7" ry="2.8" fill="rgba(0,0,0,0.22)"/>
    <path d="M17 2C9.27 2 3 8.27 3 16c0 9.9 14 23 14 23s14-13.1 14-23c0-7.73-6.27-14-14-14z" fill="${fillColor}" stroke="#ffffff" stroke-width="2.2"/>
    <circle cx="17" cy="16" r="5.2" fill="#ffffff"/>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
};

const ScooterRiderSvg = ({ className = "w-20 h-16" }) => (
  <svg viewBox="0 0 110 86" fill="none" className={className} aria-hidden="true">
    {/* Wheels */}
    <circle cx="24" cy="68" r="10.5" fill="#0f172a" />
    <circle cx="24" cy="68" r="5" fill="#cbd5e1" />
    <circle cx="84" cy="68" r="10.5" fill="#0f172a" />
    <circle cx="84" cy="68" r="5" fill="#cbd5e1" />
    {/* Yellow delivery box */}
    <rect x="6" y="29" width="24" height="22" rx="4" fill="#facc15" stroke="#eab308" strokeWidth="1.5" />
    <path d="M6 37H30" stroke="#ca8a04" strokeWidth="1.5" />
    {/* Scooter body */}
    <path
      d="M18 55H44L56 64H80L72 34H62L66 52H40L28 48H18V55Z"
      fill="#16a34a"
      stroke="#0d5c28"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <path d="M22 57C22 51 28 49 34 51L42 58H22V57Z" fill="#22c55e" />
    <path d="M69 57C74 52 84 52 90 58H69V57Z" fill="#22c55e" />
    {/* Handlebar & headlight */}
    <path d="M65 30L75 26" stroke="#0f172a" strokeWidth="3.5" strokeLinecap="round" />
    <ellipse cx="77" cy="39" rx="3" ry="4.5" fill="#fef08a" stroke="#eab308" strokeWidth="1" />
    {/* Rider torso & arm */}
    <path d="M36 47L44 26L56 26L61 36L52 49H36Z" fill="#15803d" />
    <path d="M47 28L67 29" stroke="#22c55e" strokeWidth="6" strokeLinecap="round" />
    <circle cx="68" cy="29" r="3" fill="#fde68a" />
    {/* Rider legs */}
    <path d="M46 47L58 49L56 62" stroke="#0f172a" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    {/* Helmet & face */}
    <circle cx="51" cy="17" r="9.5" fill="#fde68a" />
    <path d="M41.5 16C41.5 10 46 6.5 52 6.5C58 6.5 61.5 10 61.5 15H41.5V16Z" fill="#16a34a" />
    <path d="M56 12H65L63 15.5H56V12Z" fill="#0d5c28" />
    {/* Speed lines */}
    <path d="M2 60H10M4 66H9" stroke="#4ade80" strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);

const ParcelBoxIcon = ({ className = "w-7 h-7" }) => (
  <svg viewBox="0 0 36 36" fill="none" className={className} aria-hidden="true">
    <path d="M18 3L31 10.5V25.5L18 33L5 25.5V10.5L18 3Z" fill="#facc15" stroke="#eab308" strokeWidth="1.5" />
    <path d="M18 3L31 10.5L18 18L5 10.5L18 3Z" fill="#fef08a" />
    <path d="M18 18V33L31 25.5V10.5L18 18Z" fill="#f59e0b" />
    <path d="M11.5 6.8L24.5 14.2V21.5L21 23.5V16.2L8 8.8L11.5 6.8Z" fill="#ffffff" fillOpacity="0.55" />
  </svg>
);

const BottomGreenWave = () => (
  <svg
    viewBox="0 0 400 30"
    preserveAspectRatio="none"
    aria-hidden="true"
    className="w-full h-6 block shrink-0 pointer-events-none select-none"
  >
    <path
      d="M0,18 C90,2 175,28 275,12 C330,4 370,6 400,15 L400,30 L0,30 Z"
      fill="#4ade80"
      fillOpacity="0.48"
    />
    <path
      d="M0,23 C108,6 208,29 308,13 C355,6 382,10 400,17 L400,30 L0,30 Z"
      fill="#16a34a"
    />
  </svg>
);

const SendParcelFlow = ({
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

  // Step 1: Enter Details | Step 2: Review & Pay
  const [step, setStep] = useState(1);

  // Sender state
  const [senderName, setSenderName] = useState(user?.name || user?.fullName || "");
  const [senderPhone, setSenderPhone] = useState(user?.phone || user?.phoneNumber || "");
  const [pickupAddress, setPickupAddress] = useState("");
  const [pickupCoords, setPickupCoords] = useState(null);
  const [pickupCity, setPickupCity] = useState("Aswapuram");

  // Receiver state
  const [receiverName, setReceiverName] = useState("");
  const [receiverPhone, setReceiverPhone] = useState("");
  const [dropAddress, setDropAddress] = useState("");
  const [dropCoords, setDropCoords] = useState(null);
  const [dropCity, setDropCity] = useState("Aswapuram");

  // Parcel details
  const [itemsCount, setItemsCount] = useState(1);
  const [weight, setWeight] = useState("Up to 1 kg");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [showDescriptionBox, setShowDescriptionBox] = useState(false);

  // Payment & submit
  const [paymentMode, setPaymentMode] = useState("COD");
  const [submitting, setSubmitting] = useState(false);

  // Sheets & Map pickers
  const [activeSheet, setActiveSheet] = useState(null); // "pickup" | "drop" | null
  const [activeMapPicker, setActiveMapPicker] = useState(null); // "pickup" | "drop" | null
  const [locatingTarget, setLocatingTarget] = useState(null); // "pickup" | "drop" | null

  // Route & Quote state
  const [routePath, setRoutePath] = useState([]);
  const [routeDistanceKm, setRouteDistanceKm] = useState(null);
  const [fareQuote, setFareQuote] = useState(null);
  const [isQuoting, setIsQuoting] = useState(false);

  const mapRef = useRef(null);
  const hasSeededPickupRef = useRef(false);

  const onlinePaymentOn = settings?.onlineEnabled !== false;
  useEffect(() => {
    if (!onlinePaymentOn && paymentMode === "ONLINE") {
      setPaymentMode("COD");
    }
  }, [onlinePaymentOn, paymentMode]);

  // Fill sender info if auth hydrates late
  useEffect(() => {
    if (!senderName.trim() && (user?.name || user?.fullName)) {
      setSenderName(user.name || user.fullName);
    }
    if (!senderPhone.trim() && (user?.phone || user?.phoneNumber)) {
      setSenderPhone(user.phone || user.phoneNumber);
    }
  }, [user?.name, user?.fullName, user?.phone, user?.phoneNumber, senderName, senderPhone]);

  // Seed default pickup from currentLocation once available
  useEffect(() => {
    if (hasSeededPickupRef.current) return;
    const lat = Number(currentLocation?.latitude);
    const lng = Number(currentLocation?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && !currentLocation?.isPlaceholder) {
      hasSeededPickupRef.current = true;
      setPickupCoords({ lat, lng });
      setPickupAddress(currentLocation.name || currentLocation.address || "Current Location");
      if (currentLocation.city) setPickupCity(currentLocation.city);
    }
  }, [currentLocation]);

  // Seed drop from first saved address if user hasn't picked one yet
  useEffect(() => {
    if (dropCoords) return;
    const firstSaved = allAddresses.find(
      (a) =>
        a._id !== "current_location_temp" &&
        Number.isFinite(Number(a?.location?.lat)) &&
        Number.isFinite(Number(a?.location?.lng)),
    );
    if (firstSaved) {
      setDropCoords({ lat: Number(firstSaved.location.lat), lng: Number(firstSaved.location.lng) });
      setDropAddress(firstSaved.fullAddress || firstSaved.address || "");
      setDropCity(firstSaved.city || "Aswapuram");
      if (!receiverName && firstSaved.name) setReceiverName(firstSaved.name);
      if (!receiverPhone && firstSaved.phone) setReceiverPhone(firstSaved.phone);
    }
  }, [allAddresses, dropCoords, receiverName, receiverPhone]);

  // Use GPS helper for either pickup or drop
  const handleUseGps = useCallback(
    async (target, e) => {
      e?.stopPropagation?.();
      setLocatingTarget(target);
      const toastId = toast.loading("Fetching your GPS location...");
      try {
        const applyLoc = (lat, lng, addr, city) => {
          if (target === "pickup") {
            hasSeededPickupRef.current = true;
            setPickupCoords({ lat, lng });
            setPickupAddress(addr);
            if (city) setPickupCity(city);
          } else {
            setDropCoords({ lat, lng });
            setDropAddress(addr);
            if (city) setDropCity(city);
          }
          toast.success(
            target === "pickup" ? "Pickup set to GPS location" : "Drop set to GPS location",
            { id: toastId },
          );
        };

        const refreshed = await refreshLocation?.();
        if (
          refreshed?.ok &&
          Number.isFinite(refreshed.location?.latitude) &&
          Number.isFinite(refreshed.location?.longitude)
        ) {
          applyLoc(
            refreshed.location.latitude,
            refreshed.location.longitude,
            refreshed.location.name || refreshed.location.address || "Current GPS Location",
            refreshed.location.city || "Aswapuram",
          );
          return;
        }

        if (
          Number.isFinite(currentLocation?.latitude) &&
          Number.isFinite(currentLocation?.longitude) &&
          !currentLocation?.isPlaceholder
        ) {
          applyLoc(
            currentLocation.latitude,
            currentLocation.longitude,
            currentLocation.name || currentLocation.address || "Current Location",
            currentLocation.city || "Aswapuram",
          );
        } else {
          toast.error("Could not fetch GPS coordinates", { id: toastId });
        }
      } catch {
        toast.error("Failed to fetch GPS location", { id: toastId });
      } finally {
        setLocatingTarget(null);
      }
    },
    [refreshLocation, currentLocation],
  );

  // Saved addresses with valid coordinates
  const selectableAddresses = useMemo(
    () =>
      allAddresses.filter(
        (a) =>
          Number.isFinite(Number(a?.location?.lat)) &&
          Number.isFinite(Number(a?.location?.lng)),
      ),
    [allAddresses],
  );

  // Fetch route polyline in Step 2
  const fitRouteBounds = useCallback((map, origin, destination, pts = []) => {
    if (!map || !window.google?.maps?.LatLngBounds) return;
    const bounds = new window.google.maps.LatLngBounds();
    bounds.extend(origin);
    bounds.extend(destination);
    pts.forEach((p) => bounds.extend(p));
    map.fitBounds(bounds, { top: 28, right: 42, bottom: 24, left: 42 });
  }, []);

  useEffect(() => {
    if (step !== 2 || !pickupCoords || !dropCoords || !isLoaded || !window.google?.maps) return;
    let cancelled = false;
    const service = new window.google.maps.DirectionsService();
    service.route(
      {
        origin: pickupCoords,
        destination: dropCoords,
        travelMode: window.google.maps.TravelMode.DRIVING,
      },
      (result, status) => {
        if (cancelled) return;
        if (status === "OK" && result?.routes?.[0]) {
          const pts = (result.routes[0].overview_path || []).map((p) => ({
            lat: p.lat(),
            lng: p.lng(),
          }));
          setRoutePath(pts.length > 1 ? pts : [pickupCoords, dropCoords]);
          const meters = result.routes[0].legs?.[0]?.distance?.value;
          if (Number.isFinite(meters)) {
            setRouteDistanceKm(Number((meters / 1000).toFixed(2)));
          }
          fitRouteBounds(mapRef.current, pickupCoords, dropCoords, pts);
        } else {
          setRoutePath([pickupCoords, dropCoords]);
          setRouteDistanceKm(null);
          fitRouteBounds(mapRef.current, pickupCoords, dropCoords);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [step, pickupCoords, dropCoords, isLoaded, fitRouteBounds]);

  // Quote fare when entering Step 2
  useEffect(() => {
    if (step !== 2 || !pickupCoords || !dropCoords) {
      return undefined;
    }
    let cancelled = false;
    setIsQuoting(true);
    const timer = setTimeout(async () => {
      try {
        const res = await customerApi.quoteExpressFare({
          service: "home_to_home",
          pickupAddress: { location: pickupCoords },
          address: { location: dropCoords },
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
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [step, pickupCoords, dropCoords, weight]);

  const serviceUnavailable = fareQuote?.serviceEnabled === false;
  const outsideRadius = fareQuote?.withinRadius === false;

  const fallbackDistance = useMemo(() => {
    if (!pickupCoords || !dropCoords) return 1.5;
    return calculateHaversineKm(
      pickupCoords.lat,
      pickupCoords.lng,
      dropCoords.lat,
      dropCoords.lng,
    );
  }, [pickupCoords, dropCoords]);

  const displayDistanceKm = fareQuote?.distanceKm ?? routeDistanceKm ?? fallbackDistance;
  const displayTimeLabel = formatCompactEta(fareQuote, displayDistanceKm);
  const feeAmount = Number(fareQuote?.fare?.total);
  const displayFeeLabel = Number.isFinite(feeAmount)
    ? `₹${Math.round(feeAmount)}`
    : isQuoting
      ? "…"
      : "—";

  const midpoint = useMemo(() => {
    if (routePath.length > 2) {
      return routePath[Math.floor(routePath.length / 2)];
    }
    if (pickupCoords && dropCoords) {
      return {
        lat: (pickupCoords.lat + dropCoords.lat) / 2,
        lng: (pickupCoords.lng + dropCoords.lng) / 2,
      };
    }
    return DEFAULT_COORDS;
  }, [routePath, pickupCoords, dropCoords]);

  const pickupPinIcon = useMemo(() => makePinSvgUrl("#16a34a"), []);
  const dropPinIcon = useMemo(() => makePinSvgUrl("#ef4444"), []);

  const handleProceedToReview = () => {
    if (!pickupCoords || !pickupAddress.trim()) {
      toast.error("Please select a pickup location");
      setActiveSheet("pickup");
      return;
    }
    if (!dropCoords || !dropAddress.trim()) {
      toast.error("Please select a drop location");
      setActiveSheet("drop");
      return;
    }
    setStep(2);
  };

  const handleBookParcel = async () => {
    if (!pickupCoords || !pickupAddress.trim()) {
      toast.error("Please select a pickup location");
      setStep(1);
      return;
    }
    if (!dropCoords || !dropAddress.trim()) {
      toast.error("Please select a drop location");
      setStep(1);
      return;
    }
    if (serviceUnavailable) {
      toast.error("Parcel pickup is temporarily unavailable right now.");
      return;
    }
    if (outsideRadius) {
      toast.error(
        `Outside service area (maximum ${fareQuote?.maxDistanceKm || ""} km). Choose a closer location.`,
      );
      return;
    }

    setSubmitting(true);
    const toastId = toast.loading("Confirming your parcel booking...");

    try {
      const sName = senderName.trim() || user?.name || "Sender";
      const sPhone = senderPhone.trim() || user?.phone || user?.phoneNumber || "";
      const rName = receiverName.trim() || "Receiver";
      const rPhone = receiverPhone.trim() || "";
      const descText =
        description.trim() || `Parcel (${itemsCount} item${itemsCount > 1 ? "s" : ""}, ${weight})`;

      const parcelDetailsText =
        `🏠 [HOME TO HOME PICKUP]\n` +
        `🔢 Items: ${itemsCount} | ⚖️ Weight: ${weight}\n` +
        `📝 Details: ${descText}${instructions.trim() ? ` | Instructions: ${instructions.trim()}` : ""}\n` +
        `📤 Pickup From: ${pickupAddress} (Sender: ${sName} - ${sPhone})\n` +
        `📥 Drop To: ${dropAddress} (Receiver: ${[rName, rPhone].filter(Boolean).join(" - ")})`;

      const payload = {
        pickupAddress: {
          name: sName,
          phone: sPhone,
          address: pickupAddress,
          location: pickupCoords,
        },
        parcelDetails: parcelDetailsText,
        pickupType: "prepaid",
        billAmount: 0,
        address: {
          name: rName,
          phone: rPhone,
          address: dropAddress,
          city: dropCity || pickupCity || "Aswapuram",
          location: dropCoords,
        },
        paymentMode,
        expressService: "home_to_home",
        expressMeta: {
          parcelWeight: weight,
          weight,
          itemsCount: String(itemsCount),
          senderName: sName,
          senderPhone: sPhone,
          receiverName: rName,
          receiverPhone: rPhone,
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

        toast.success("⚡ Parcel booked! Rider being assigned...", { id: toastId });
        navigate(`/orders/${orderId || ""}`);
      } else {
        throw new Error(res.data?.message || "Failed to book parcel");
      }
    } catch (err) {
      toast.error(
        err?.response?.data?.message || err?.message || "Failed to book parcel. Please try again.",
        { id: toastId },
      );
    } finally {
      setSubmitting(false);
    }
  };

  const applyLocationChoice = (target, place) => {
    if (!place || !Number.isFinite(Number(place.lat)) || !Number.isFinite(Number(place.lng))) {
      toast.error("Invalid location selected");
      return;
    }
    const addr = place.fullAddress || place.address || place.name || "Selected Location";
    if (target === "pickup") {
      hasSeededPickupRef.current = true;
      setPickupCoords({ lat: Number(place.lat), lng: Number(place.lng) });
      setPickupAddress(addr);
      if (place.city) setPickupCity(place.city);
    } else {
      setDropCoords({ lat: Number(place.lat), lng: Number(place.lng) });
      setDropAddress(addr);
      if (place.city) setDropCity(place.city);
      if (!receiverName.trim() && place.name) setReceiverName(place.name);
      if (!receiverPhone.trim() && place.phone) setReceiverPhone(place.phone);
    }
    setActiveSheet(null);
    setActiveMapPicker(null);
  };

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#f8fafc] overflow-hidden font-sans">
      {/* ===================================================
          GREEN CURVED HEADER BANNER
      =================================================== */}
      <div className="relative shrink-0 bg-gradient-to-r from-[#007a28] via-[#0d9434] to-[#16a34a] overflow-hidden">
        {/* Subtle decorative curve bottom */}
        <svg
          viewBox="0 0 400 26"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="absolute bottom-0 left-0 right-0 w-full h-6 pointer-events-none"
        >
          <path d="M0,12 Q180,30 400,6 L400,26 L0,26 Z" fill="#f8fafc" />
          <path
            d="M0,8 Q180,26 400,2 L400,9 Q180,32 0,14 Z"
            fill="#4ade80"
            fillOpacity="0.65"
          />
        </svg>

        <div className="relative z-10 max-w-lg mx-auto flex items-center justify-between gap-2 px-4 pt-4 pb-7">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => (step === 2 ? setStep(1) : navigate("/"))}
              aria-label="Go back"
              className="h-10 w-10 rounded-full bg-white text-slate-900 shadow-md flex items-center justify-center shrink-0 active:scale-95 transition-transform cursor-pointer"
            >
              <ArrowLeft className="h-5 w-5" strokeWidth={2.5} />
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="text-[22px] sm:text-[24px] font-black text-white tracking-tight leading-none">
                  Send Parcel
                </h1>
                <ParcelBoxIcon className="h-6 w-6 shrink-0" />
              </div>
              <p className="mt-1 text-[11.5px] sm:text-[12px] font-semibold text-emerald-50 truncate">
                Pickup from your location &amp; deliver anywhere
              </p>
            </div>
          </div>

          <ScooterRiderSvg className="w-[78px] h-[60px] shrink-0 -mr-1" />
        </div>
      </div>

      {/* ===================================================
          2-STEP PROGRESS PILLS
      =================================================== */}
      <div className="shrink-0 px-4 pt-1 pb-2.5 bg-[#f8fafc]">
        <div className="max-w-lg mx-auto flex items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={() => setStep(1)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12.5px] font-extrabold transition-all cursor-pointer ${
              step === 1
                ? "bg-[#007a28] text-white shadow-sm"
                : "bg-[#eaf9ec] text-[#0d5c28] border border-[#bbf7d0]"
            }`}
          >
            {step === 2 ? (
              <span className="h-4.5 w-4.5 rounded-full bg-[#16a34a] text-white flex items-center justify-center">
                <Check className="h-3 w-3" strokeWidth={3.5} />
              </span>
            ) : (
              <span className="text-[12.5px] font-black">1</span>
            )}
            <span>Enter Details</span>
          </button>

          <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" strokeWidth={2.5} />

          <button
            type="button"
            onClick={() => step === 1 && handleProceedToReview()}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12.5px] font-extrabold transition-all cursor-pointer ${
              step === 2
                ? "bg-[#007a28] text-white shadow-sm"
                : "bg-slate-200/75 text-slate-700"
            }`}
          >
            <span className="text-[12.5px] font-black">2</span>
            <span>Review &amp; Pay</span>
          </button>
        </div>
      </div>

      {/* ===================================================
          MAIN SCROLLABLE CONTENT
      =================================================== */}
      <div className="flex-1 overflow-y-auto px-4 pb-3">
        <div className="max-w-lg mx-auto space-y-3">
          {/* =================================================
              STEP 1: ENTER DETAILS
          ================================================= */}
          {step === 1 && (
            <>
              {/* Sender (Pickup) Card */}
              <div className="rounded-[20px] bg-white border border-slate-200/80 shadow-[0_3px_14px_rgba(15,23,42,0.05)] overflow-hidden">
                <div className="bg-[#eaf9ec] px-3.5 py-2 flex items-center gap-2 border-b border-[#d4f2d8]">
                  <User className="h-4.5 w-4.5 text-[#16a34a] fill-[#16a34a]" />
                  <h2 className="text-[14.5px] font-black text-slate-900">
                    Sender (Pickup)
                  </h2>
                </div>

                <div className="p-3 space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="relative">
                      <User className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                      <input
                        type="text"
                        value={senderName}
                        onChange={(e) => setSenderName(e.target.value)}
                        placeholder="Sender Name"
                        className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50/70 pl-8 pr-2.5 text-[13px] font-semibold text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a] focus:bg-white"
                      />
                    </div>
                    <div className="relative">
                      <Phone className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                      <input
                        type="tel"
                        value={senderPhone}
                        onChange={(e) => setSenderPhone(e.target.value)}
                        placeholder="Mobile Number"
                        className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50/70 pl-8 pr-2.5 text-[13px] font-semibold text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a] focus:bg-white"
                      />
                    </div>
                  </div>

                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setActiveSheet("pickup")}
                    onKeyDown={(e) => e.key === "Enter" && setActiveSheet("pickup")}
                    className="flex items-center gap-2.5 pt-2 border-t border-slate-100 cursor-pointer"
                  >
                    <MapPin className="h-6 w-6 text-[#16a34a] fill-[#16a34a]/20 shrink-0" strokeWidth={2.2} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-black text-slate-900 leading-tight">
                        Pickup Location
                      </div>
                      <div className="text-[12.5px] font-medium text-slate-500 truncate mt-0.5">
                        {pickupAddress || "Tap to choose pickup location"}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleUseGps("pickup", e)}
                      disabled={locatingTarget === "pickup"}
                      className="inline-flex items-center gap-1 rounded-full border border-[#16a34a] bg-emerald-50/70 hover:bg-emerald-100 px-2.5 py-1 text-[11.5px] font-extrabold text-[#0d5c28] shrink-0 cursor-pointer disabled:opacity-60"
                    >
                      {locatingTarget === "pickup" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#16a34a]" />
                      ) : (
                        <LocateFixed className="h-3.5 w-3.5 text-[#16a34a]" />
                      )}
                      <span>Use GPS</span>
                    </button>
                    <ChevronRight className="h-4.5 w-4.5 text-slate-700 shrink-0" strokeWidth={2.4} />
                  </div>
                </div>
              </div>

              {/* Receiver (Delivery) Card */}
              <div className="rounded-[20px] bg-white border border-slate-200/80 shadow-[0_3px_14px_rgba(15,23,42,0.05)] overflow-hidden">
                <div className="bg-[#fef1f1] px-3.5 py-2 flex items-center gap-2 border-b border-[#fbdada]">
                  <User className="h-4.5 w-4.5 text-[#ef4444] fill-[#ef4444]" />
                  <h2 className="text-[14.5px] font-black text-slate-900">
                    Receiver (Delivery)
                  </h2>
                </div>

                <div className="p-3 space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="relative">
                      <User className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                      <input
                        type="text"
                        value={receiverName}
                        onChange={(e) => setReceiverName(e.target.value)}
                        placeholder="Receiver Name"
                        className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50/70 pl-8 pr-2.5 text-[13px] font-semibold text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a] focus:bg-white"
                      />
                    </div>
                    <div className="relative">
                      <Phone className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                      <input
                        type="tel"
                        value={receiverPhone}
                        onChange={(e) => setReceiverPhone(e.target.value)}
                        placeholder="Mobile Number"
                        className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50/70 pl-8 pr-2.5 text-[13px] font-semibold text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a] focus:bg-white"
                      />
                    </div>
                  </div>

                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setActiveSheet("drop")}
                    onKeyDown={(e) => e.key === "Enter" && setActiveSheet("drop")}
                    className="flex items-center gap-2.5 pt-2 border-t border-slate-100 cursor-pointer"
                  >
                    <MapPin className="h-6 w-6 text-[#ef4444] fill-[#ef4444]/20 shrink-0" strokeWidth={2.2} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13.5px] font-black text-slate-900 leading-tight">
                        Drop Location
                      </div>
                      <div className="text-[12.5px] font-medium text-slate-500 truncate mt-0.5">
                        {dropAddress || "Tap to choose drop location"}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleUseGps("drop", e)}
                      disabled={locatingTarget === "drop"}
                      className="inline-flex items-center gap-1 rounded-full border border-[#16a34a] bg-emerald-50/70 hover:bg-emerald-100 px-2.5 py-1 text-[11.5px] font-extrabold text-[#0d5c28] shrink-0 cursor-pointer disabled:opacity-60"
                    >
                      {locatingTarget === "drop" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#16a34a]" />
                      ) : (
                        <LocateFixed className="h-3.5 w-3.5 text-[#16a34a]" />
                      )}
                      <span>Use GPS</span>
                    </button>
                    <ChevronRight className="h-4.5 w-4.5 text-slate-700 shrink-0" strokeWidth={2.4} />
                  </div>
                </div>
              </div>

              {/* Parcel Details Card */}
              <div className="rounded-[20px] bg-white border border-slate-200/80 shadow-[0_3px_14px_rgba(15,23,42,0.05)] overflow-hidden">
                <div className="bg-[#fef9e7] px-3.5 py-2 flex items-center gap-2 border-b border-[#faebc0]">
                  <Package className="h-4.5 w-4.5 text-[#d97706]" strokeWidth={2.3} />
                  <h2 className="text-[14.5px] font-black text-slate-900">
                    Parcel Details
                  </h2>
                </div>

                <div className="p-3 grid grid-cols-2 divide-x divide-slate-200/80">
                  {/* Items Stepper */}
                  <div className="pr-3 flex items-center gap-2.5">
                    <ParcelBoxIcon className="h-7 w-7 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-[11.5px] font-bold text-slate-600 mb-1">
                        Items
                      </div>
                      <div className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5">
                        <button
                          type="button"
                          onClick={() => setItemsCount((c) => Math.max(1, c - 1))}
                          aria-label="Decrease items"
                          className="h-6 w-6 rounded-full bg-white text-slate-700 flex items-center justify-center shadow-2xs cursor-pointer active:scale-95"
                        >
                          <Minus className="h-3.5 w-3.5" strokeWidth={2.6} />
                        </button>
                        <span className="min-w-[18px] text-center text-[15px] font-black text-slate-900">
                          {itemsCount}
                        </span>
                        <button
                          type="button"
                          onClick={() => setItemsCount((c) => c + 1)}
                          aria-label="Increase items"
                          className="h-6 w-6 rounded-full bg-[#dcfce7] text-[#15803d] flex items-center justify-center shadow-2xs cursor-pointer active:scale-95"
                        >
                          <Plus className="h-3.5 w-3.5" strokeWidth={2.8} />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Weight Dropdown */}
                  <div className="pl-3 flex flex-col justify-center">
                    <label className="text-[11.5px] font-bold text-slate-600 mb-1">
                      Weight (Approx.)
                    </label>
                    <div className="relative">
                      <select
                        value={weight}
                        onChange={(e) => setWeight(e.target.value)}
                        className="w-full h-8 appearance-none rounded-lg border border-slate-200 bg-slate-50 pl-2.5 pr-7 text-[13px] font-bold text-slate-900 outline-none focus:border-[#16a34a]"
                      >
                        {WEIGHT_OPTIONS.map((w) => (
                          <option key={w} value={w}>
                            {w}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-600" />
                    </div>
                  </div>
                </div>
              </div>

              {/* Parcel Description (Optional) Accordion */}
              <div className="rounded-[18px] bg-white border border-slate-200/80 shadow-[0_2px_10px_rgba(15,23,42,0.04)] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowDescriptionBox((prev) => !prev)}
                  className="w-full px-3.5 py-3 flex items-center justify-between text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2">
                    <FileText className="h-4.5 w-4.5 text-slate-600" strokeWidth={2.2} />
                    <span className="text-[13.5px] font-bold text-slate-900">
                      Parcel Description (Optional)
                    </span>
                  </div>
                  <ChevronDown
                    className={`h-4.5 w-4.5 text-slate-700 transition-transform duration-200 ${
                      showDescriptionBox ? "rotate-180" : ""
                    }`}
                    strokeWidth={2.4}
                  />
                </button>
                {showDescriptionBox && (
                  <div className="px-3.5 pb-3.5 space-y-2 border-t border-slate-100 pt-2.5">
                    <textarea
                      rows={2}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="E.g., Documents, clothes, tiffin box…"
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[13px] font-medium text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a] focus:bg-white resize-none"
                    />
                    <input
                      type="text"
                      value={instructions}
                      onChange={(e) => setInstructions(e.target.value)}
                      placeholder="Special instructions (optional)"
                      className="w-full h-9 rounded-xl border border-slate-200 bg-slate-50 px-3 text-[13px] font-medium text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#16a34a] focus:bg-white"
                    />
                  </div>
                )}
              </div>
            </>
          )}

          {/* =================================================
              STEP 2: REVIEW & PAY
          ================================================= */}
          {step === 2 && (
            <>
              {/* Route Map Preview Card */}
              <div className="relative h-[148px] rounded-[20px] overflow-hidden border border-slate-200/80 shadow-[0_4px_16px_rgba(15,23,42,0.08)] bg-[#e8f5e9]">
                {isLoaded && !loadError && pickupCoords && dropCoords ? (
                  <GoogleMap
                    onLoad={(map) => {
                      mapRef.current = map;
                      fitRouteBounds(map, pickupCoords, dropCoords, routePath);
                    }}
                    mapContainerStyle={{ width: "100%", height: "100%" }}
                    center={midpoint}
                    zoom={13}
                    options={{
                      disableDefaultUI: true,
                      zoomControl: false,
                      streetViewControl: false,
                      mapTypeControl: false,
                      fullscreenControl: false,
                      draggable: false,
                      scrollwheel: false,
                      clickableIcons: false,
                      styles: CLEAN_MAP_STYLES,
                    }}
                  >
                    <Polyline
                      path={routePath.length > 1 ? routePath : [pickupCoords, dropCoords]}
                      options={{
                        strokeColor: "#1d6bff",
                        strokeOpacity: 0.95,
                        strokeWeight: 5,
                        geodesic: true,
                      }}
                    />
                    <Marker
                      position={pickupCoords}
                      icon={{
                        url: pickupPinIcon,
                        scaledSize: new window.google.maps.Size(30, 38),
                        anchor: new window.google.maps.Point(15, 36),
                      }}
                    />
                    <Marker
                      position={dropCoords}
                      icon={{
                        url: dropPinIcon,
                        scaledSize: new window.google.maps.Size(30, 38),
                        anchor: new window.google.maps.Point(15, 36),
                      }}
                    />
                    <OverlayViewF position={midpoint} mapPaneName={OVERLAY_MOUSE_TARGET}>
                      <div
                        style={{ transform: "translate(-50%, -65%)" }}
                        className="pointer-events-none drop-shadow-md"
                      >
                        <ScooterRiderSvg className="w-12 h-10" />
                      </div>
                    </OverlayViewF>
                  </GoogleMap>
                ) : (
                  <div className="h-full w-full flex flex-col items-center justify-center relative px-6">
                    <div className="w-full flex items-center justify-between">
                      <MapPin className="h-8 w-8 text-[#16a34a] fill-[#16a34a]/20" />
                      <div className="flex-1 mx-2 border-t-4 border-dashed border-[#1d6bff] relative flex justify-center">
                        <div className="-mt-7 bg-white/90 rounded-full p-1 shadow-sm">
                          <ScooterRiderSvg className="w-11 h-9" />
                        </div>
                      </div>
                      <MapPin className="h-8 w-8 text-[#ef4444] fill-[#ef4444]/20" />
                    </div>
                  </div>
                )}
              </div>

              {/* Metrics Bar (Distance / Time / Delivery Fee) */}
              <div className="grid grid-cols-3 rounded-[20px] bg-[#eaf9ec] border border-[#cdeed2] py-3 px-1">
                <div className="flex flex-col items-center justify-center px-2 border-r border-[#c8eacc]">
                  <MapPin
                    className="h-5.5 w-5.5 text-[#16a34a] fill-[#16a34a]/20 mb-1"
                    strokeWidth={2.2}
                  />
                  <div className="text-[16px] font-black text-slate-950 leading-tight whitespace-nowrap">
                    {Number(displayDistanceKm).toFixed(1)} km
                  </div>
                  <div className="text-[11.5px] font-semibold text-slate-600 mt-0.5">
                    Distance
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center px-2 border-r border-[#c8eacc]">
                  <Clock className="h-5.5 w-5.5 text-[#eab308] mb-1" strokeWidth={2.4} />
                  <div className="text-[16px] font-black text-slate-950 leading-tight whitespace-nowrap">
                    {displayTimeLabel}
                  </div>
                  <div className="text-[11.5px] font-semibold text-slate-600 mt-0.5">
                    Time
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center px-2">
                  <IndianRupee className="h-5.5 w-5.5 text-[#eab308] mb-1" strokeWidth={2.6} />
                  <div className="text-[16px] font-black text-slate-950 leading-tight whitespace-nowrap">
                    {displayFeeLabel}
                  </div>
                  <div className="text-[11.5px] font-semibold text-slate-600 mt-0.5">
                    Delivery Fee
                  </div>
                </div>
              </div>

              {/* Pickup / Deliver To Summary Card */}
              <div className="rounded-[20px] bg-white border border-slate-200/80 shadow-[0_3px_12px_rgba(15,23,42,0.05)] divide-y divide-slate-100">
                <div className="px-3.5 py-2.5 flex items-center gap-2.5">
                  <User className="h-5 w-5 text-[#16a34a] fill-[#16a34a] shrink-0" />
                  <div className="min-w-0 flex-1 text-[13.5px] text-slate-900 truncate">
                    <span className="font-black">Pickup:</span>{" "}
                    <span className="font-semibold text-slate-700">
                      {[senderName.trim() || user?.name || "Sender", senderPhone.trim() || user?.phone]
                        .filter(Boolean)
                        .join(" – ")}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="inline-flex items-center gap-1 rounded-full border border-[#16a34a]/50 bg-emerald-50/70 hover:bg-emerald-100 px-2.5 py-1 text-[11.5px] font-extrabold text-[#0d5c28] shrink-0 cursor-pointer"
                  >
                    <Pencil className="h-3 w-3" />
                    <span>Edit</span>
                  </button>
                </div>

                <div className="px-3.5 py-2.5 flex items-center gap-2.5">
                  <User className="h-5 w-5 text-[#ef4444] fill-[#ef4444] shrink-0" />
                  <div className="min-w-0 flex-1 text-[13.5px] text-slate-900 truncate">
                    <span className="font-black">Deliver to:</span>{" "}
                    <span className="font-semibold text-slate-700">
                      {[receiverName.trim() || "Receiver", receiverPhone.trim()]
                        .filter(Boolean)
                        .join(" – ")}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="inline-flex items-center gap-1 rounded-full border border-[#16a34a]/50 bg-emerald-50/70 hover:bg-emerald-100 px-2.5 py-1 text-[11.5px] font-extrabold text-[#0d5c28] shrink-0 cursor-pointer"
                  >
                    <Pencil className="h-3 w-3" />
                    <span>Edit</span>
                  </button>
                </div>
              </div>

              {/* Alerts */}
              {serviceUnavailable && (
                <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-[13px] font-bold text-rose-700">
                  Parcel delivery is temporarily unavailable. Please try another service.
                </div>
              )}

              {outsideRadius && (
                <div className="rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-[13px] font-bold text-rose-700">
                  Outside service area (maximum {fareQuote?.maxDistanceKm} km). Choose a closer location.
                </div>
              )}

              {/* Payment Method Card (Inline Radio Pills) */}
              <div className="rounded-[20px] bg-white border border-slate-200/80 shadow-[0_3px_12px_rgba(15,23,42,0.05)] p-3.5 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Wallet className="h-5.5 w-5.5 text-[#16a34a]" strokeWidth={2.2} />
                  <h3 className="text-[15.5px] font-black text-slate-950">
                    Payment Method
                  </h3>
                </div>

                <div className={`grid gap-2 ${onlinePaymentOn ? "grid-cols-2" : "grid-cols-1"}`}>
                  <button
                    type="button"
                    onClick={() => setPaymentMode("COD")}
                    className={`flex items-center gap-2 rounded-full border px-3 py-2.5 text-left transition-all cursor-pointer ${
                      paymentMode === "COD"
                        ? "bg-[#eaf9ec] border-[#16a34a] text-slate-950"
                        : "bg-white border-slate-200 text-slate-700"
                    }`}
                  >
                    <span
                      className={`h-5 w-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                        paymentMode === "COD" ? "border-[#16a34a]" : "border-slate-500"
                      }`}
                    >
                      {paymentMode === "COD" && (
                        <span className="h-2.5 w-2.5 rounded-full bg-[#16a34a]" />
                      )}
                    </span>
                    <span className="text-[12.5px] font-extrabold leading-tight truncate">
                      Cash to Rider (COD)
                    </span>
                  </button>

                  {onlinePaymentOn && (
                    <button
                      type="button"
                      onClick={() => setPaymentMode("ONLINE")}
                      className={`flex items-center gap-2 rounded-full border px-3 py-2.5 text-left transition-all cursor-pointer ${
                        paymentMode === "ONLINE"
                          ? "bg-[#eaf9ec] border-[#16a34a] text-slate-950"
                          : "bg-white border-slate-200 text-slate-700"
                      }`}
                    >
                      <span
                        className={`h-5 w-5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                          paymentMode === "ONLINE" ? "border-[#16a34a]" : "border-slate-500"
                        }`}
                      >
                        {paymentMode === "ONLINE" && (
                          <span className="h-2.5 w-2.5 rounded-full bg-[#16a34a]" />
                        )}
                      </span>
                      <span className="text-[12.5px] font-extrabold leading-tight truncate">
                        Online Payment
                      </span>
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Bottom Sticky CTA + Green Wave */}
      <div className="shrink-0 bg-[#f8fafc] pt-2">
        <div className="max-w-lg mx-auto px-4 pb-2">
          {step === 1 ? (
            <button
              type="button"
              onClick={handleProceedToReview}
              className="w-full h-[54px] rounded-full bg-gradient-to-b from-[#ffe23b] to-[#ffd000] hover:from-[#ffd91a] hover:to-[#f5c400] text-slate-950 font-black text-[17px] flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(255,208,0,0.42)] active:scale-[0.98] transition-all cursor-pointer"
            >
              <span>Get Delivery Fee</span>
              <ArrowRight className="h-5 w-5 text-slate-950" strokeWidth={2.8} />
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting || serviceUnavailable || outsideRadius}
              onClick={handleBookParcel}
              className="w-full h-[54px] rounded-full bg-gradient-to-b from-[#ffe23b] to-[#ffd000] hover:from-[#ffd91a] hover:to-[#f5c400] disabled:opacity-60 text-slate-950 font-black text-[18px] flex items-center justify-center gap-2.5 shadow-[0_8px_20px_rgba(255,208,0,0.42)] active:scale-[0.98] transition-all cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin text-slate-950" />
                  <span>Booking Parcel…</span>
                </>
              ) : (
                <>
                  <Check className="h-5 w-5 text-slate-950" strokeWidth={3.2} />
                  <span>Book Parcel</span>
                </>
              )}
            </button>
          )}
        </div>
        <BottomGreenWave />
      </div>

      {/* ===================================================
          PICKUP / DROP LOCATION PICKER SHEET
      =================================================== */}
      {activeSheet && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-black/40 backdrop-blur-[1px]"
          onClick={() => setActiveSheet(null)}
        >
          <div
            className="w-full max-w-lg mx-auto bg-white rounded-t-[28px] p-4 pb-6 shadow-2xl space-y-3 max-h-[82dvh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className={`h-3 w-3 rounded-full ${
                    activeSheet === "pickup" ? "bg-[#16a34a]" : "bg-[#ef4444]"
                  }`}
                />
                <h2 className="text-[16px] font-black text-slate-900">
                  {activeSheet === "pickup" ? "Select Pickup Location" : "Select Drop Location"}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setActiveSheet(null)}
                className="h-8 w-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isLoaded && !loadError && (
              <PlaceSearchInput
                placeholder={
                  activeSheet === "pickup"
                    ? "Search pickup address…"
                    : "Search drop address…"
                }
                biasCenter={pickupCoords || DEFAULT_COORDS}
                inputClassName="h-11 rounded-xl bg-slate-50 border-slate-200 text-[14px]"
                onPlaceSelected={(place) => applyLocationChoice(activeSheet, place)}
              />
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={(e) => {
                  const target = activeSheet;
                  setActiveSheet(null);
                  handleUseGps(target, e);
                }}
                className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-50 border border-emerald-200 py-2.5 text-[13px] font-bold text-emerald-800 cursor-pointer"
              >
                <Navigation className="h-4 w-4" />
                Use Current GPS
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = activeSheet;
                  setActiveSheet(null);
                  setActiveMapPicker(target);
                }}
                className="flex items-center justify-center gap-1.5 rounded-xl bg-slate-50 border border-slate-200 py-2.5 text-[13px] font-bold text-slate-800 cursor-pointer"
              >
                <MapPin
                  className={`h-4 w-4 ${
                    activeSheet === "pickup" ? "text-[#16a34a]" : "text-[#ef4444]"
                  }`}
                />
                Choose on Map
              </button>
            </div>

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
                      applyLocationChoice(activeSheet, {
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
                    <Home
                      className={`h-4 w-4 mt-1 shrink-0 ${
                        activeSheet === "pickup" ? "text-[#16a34a]" : "text-[#ef4444]"
                      }`}
                    />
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

      {/* Full-screen MapPickers */}
      <MapPicker
        isOpen={activeMapPicker === "pickup"}
        onClose={() => setActiveMapPicker(null)}
        mode="point"
        title="Select Pickup Location"
        searchPlaceholder="Search pickup address…"
        confirmLabel="Confirm Pickup"
        initialLocation={pickupCoords || DEFAULT_COORDS}
        onConfirm={(result) => applyLocationChoice("pickup", result)}
      />

      <MapPicker
        isOpen={activeMapPicker === "drop"}
        onClose={() => setActiveMapPicker(null)}
        mode="point"
        title="Select Drop Location"
        searchPlaceholder="Search drop address…"
        confirmLabel="Confirm Drop"
        initialLocation={dropCoords || pickupCoords || DEFAULT_COORDS}
        onConfirm={(result) => applyLocationChoice("drop", result)}
      />
    </div>
  );
};

export default SendParcelFlow;
