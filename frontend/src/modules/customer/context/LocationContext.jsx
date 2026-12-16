import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { customerApi } from "../services/customerApi";
import { hasValidStoredAuthToken } from "@core/utils/authStorage";
import { getJSON, setJSON, STORAGE_KEYS } from "@core/utils/storage";

const LocationContext = createContext(undefined);
const STORAGE_KEY = STORAGE_KEYS.LOCATION;
// "Not now" on the location popup hides it for this visit only (sessionStorage).
const LOCATION_PROMPT_DISMISSED_KEY = "athreya_location_prompt_dismissed_visit";
// 30 days — drop a cached location the customer has not refreshed in a month.
const LOCATION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Automatic detection (like Google Maps / Rapido): every time the app is
// opened the customer's live position replaces the remembered one.
//  - cold start (app launched / page loaded): always detect
//  - back from the background after this long: detect again
const RESUME_REDETECT_MS = 5 * 60 * 1000;
//  - ...or when the last detection is older than this (some Android WebViews
//    never report the app as hidden, so the timer above never starts)
const STALE_DETECTION_MS = 10 * 60 * 1000;
// An address the customer picked by hand is kept for this long when they come
// back from the background (cold starts still detect).
const MANUAL_PICK_HOLD_MS = 30 * 60 * 1000;
// A precise GPS fix replaces the quick first fix only if it moved this far.
const REFINE_MIN_MOVE_M = 50;
// Don't re-run reverse geocoding for a position this close to the shown one.
const SAME_PLACE_M = 30;

const DETECTING_NAME = "Detecting your location…";
const SELECT_NAME = "Select your location";

// No real location yet. Used to be a demo address in Indore with real
// coordinates, so customers anywhere else saw Indore and Indore's shops until
// they picked an address by hand.
const PLACEHOLDER_LOCATION = Object.freeze({
  name: DETECTING_NAME,
  time: "12-15 mins",
  city: "",
  state: "",
  pincode: "",
  latitude: null,
  longitude: null,
  isPlaceholder: true,
});

function metersBetween(aLat, aLng, bLat, bLng) {
  if (![aLat, aLng, bLat, bLng].every(Number.isFinite)) return Infinity;
  const r = 6371000;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function readStoredLocation() {
  const parsed = getJSON(STORAGE_KEY, null);
  const addressName = parsed?.address || parsed?.name;
  if (!parsed || !addressName) return null;
  const latitude = Number(parsed.latitude);
  const longitude = Number(parsed.longitude);
  return {
    name: addressName,
    time: parsed.time || "12-15 mins",
    city: parsed.city || "",
    state: parsed.state || "",
    pincode: parsed.pincode || "",
    latitude: Number.isFinite(latitude) ? latitude : null,
    longitude: Number.isFinite(longitude) ? longitude : null,
    source: parsed.source || "manual",
  };
}

/** One position from the browser, as a promise. */
function browserPosition(options) {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve({ ok: false, code: 2, message: "Geolocation is not supported on this device" });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          ok: true,
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        }),
      (err) => resolve({ ok: false, code: err?.code, message: err?.message }),
      options,
    );
  });
}

/** Position from the Flutter app's native GPS, or null. */
async function nativePosition() {
  if (typeof window === "undefined" || !window.Flutter) return null;
  try {
    const { default: bridge } = await import("../../../lib/appZetoBridge");
    const coords = await bridge.getLocation();
    const lat = Number(coords?.lat ?? coords?.latitude);
    const lng = Number(coords?.lng ?? coords?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) {
      return { ok: true, lat, lng, accuracy: Number(coords?.accuracy) || null };
    }
  } catch {
    /* fall back to the WebView's geolocation */
  }
  return null;
}

/** Address for a point (Google Geocoding). Falls back to plain coordinates. */
async function addressForCoords(latitude, longitude, fallback) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (!apiKey) return { location: fallback, warning: "Maps key missing" };
  try {
    const params = new URLSearchParams({ latlng: `${latitude},${longitude}`, key: apiKey });
    const response = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${params}`);
    if (!response.ok) throw new Error("Failed to fetch address from Google Maps");
    const data = await response.json();
    if (data.status === "REQUEST_DENIED") {
      throw new Error(data.error_message || "Geocoding API rejected (check API key restrictions)");
    }
    if (data.status === "OVER_QUERY_LIMIT") throw new Error("Geocoding API quota exceeded");
    const results = Array.isArray(data.results) ? data.results : [];
    if (!results.length) throw new Error(data.error_message || "No address found for current location");

    // results[0] is often a bare Plus Code ("7J9W+XX") with no area name,
    // which showed up as the customer's address. Prefer a real address and
    // fill in missing parts (area, city, pincode) from the other results.
    const ranked = [
      ...results.filter((r) => !r.types?.includes("plus_code")),
      ...results.filter((r) => r.types?.includes("plus_code")),
    ];
    const getComponent = (types) => {
      for (const r of ranked) {
        const c = (r.address_components || []).find((comp) =>
          types.every((t) => comp.types.includes(t)),
        );
        if (c?.long_name) return c.long_name;
      }
      return undefined;
    };

    const premise = getComponent(["premise"]);
    const neighborhood = getComponent(["neighborhood"]);
    const sublocality =
      getComponent(["sublocality_level_1"]) || getComponent(["sublocality"]);
    const locality = getComponent(["locality"]);
    const district = getComponent(["administrative_area_level_3"]) ||
      getComponent(["administrative_area_level_2"]);
    const state = getComponent(["administrative_area_level_1"]);
    const pincode = getComponent(["postal_code"]);
    const country = getComponent(["country"]);

    const displayParts = [];
    if (premise) displayParts.push(premise);
    if (neighborhood) displayParts.push(neighborhood);
    if (sublocality && sublocality !== neighborhood) displayParts.push(sublocality);
    if (locality) displayParts.push(locality);
    else if (district) displayParts.push(district);
    const statePincode = [state, pincode].filter(Boolean).join(" ");
    if (statePincode) displayParts.push(statePincode);
    if (country) displayParts.push(country);

    return {
      location: {
        ...fallback,
        name: displayParts.join(", ") || ranked[0]?.formatted_address || fallback.name,
        // Small towns often have no "locality" — use the next best area name.
        city: locality || district || sublocality || fallback.city,
        state: state || fallback.state,
        pincode: pincode || fallback.pincode,
      },
    };
  } catch (err) {
    return { location: fallback, warning: err?.message || "Unable to fetch address" };
  }
}

export const LocationProvider = ({ children }) => {
  // Start from the remembered location (shown instantly), then replace it
  // with the live one as soon as the device reports it.
  const [currentLocation, setCurrentLocation] = useState(
    () => readStoredLocation() || PLACEHOLDER_LOCATION,
  );

  // Address list for drawer UI – will be hydrated from profile API.
  const [savedAddresses, setSavedAddresses] = useState([]);

  const [isFetchingLocation, setIsFetchingLocation] = useState(false);
  const [isDetectingLocation, setIsDetectingLocation] = useState(false);
  const [locationError, setLocationError] = useState(null);
  const [showLocationPrompt, setShowLocationPrompt] = useState(false);
  const [locationPromptReason, setLocationPromptReason] = useState(null);

  const currentLocationRef = useRef(currentLocation);
  currentLocationRef.current = currentLocation;
  // Counts hand picks; lets a running detection notice one (clock-proof).
  const manualPickSeqRef = useRef(0);
  // Automatic-detection bookkeeping (see the detection section below).
  const lastDetectAtRef = useRef(0);
  const hiddenAtRef = useRef(0);
  const detectInFlightRef = useRef(false);
  // When the customer last chose an address by hand (drawer, search, saved).
  const manualPickAtRef = useRef(
    currentLocation?.source === "manual" ? Number(getJSON(STORAGE_KEY, null)?.savedAt) || 0 : 0,
  );

  // Update the current location.
  // By default this does NOT change saved addresses; only explicit
  // address actions should touch the saved list.
  // `source`: "manual" (customer picked it) or "gps" (detected).
  const updateLocation = useCallback(
    (newLoc, { persist = true, updateSavedHome = false, source = "manual" } = {}) => {
      const next = { ...newLoc, source };
      delete next.isPlaceholder;
      setCurrentLocation(next);
      if (source === "manual" && persist) {
        manualPickAtRef.current = Date.now();
        manualPickSeqRef.current += 1;
      }

      if (updateSavedHome) {
        setSavedAddresses((prev) =>
          prev.map((addr) =>
            addr.label === "Home" ? { ...addr, address: newLoc.name } : addr,
          ),
        );
      }

      if (persist) {
        setJSON(
          STORAGE_KEY,
          {
            address: newLoc.name,
            city: newLoc.city,
            state: newLoc.state,
            pincode: newLoc.pincode,
            latitude: newLoc.latitude,
            longitude: newLoc.longitude,
            time: newLoc.time,
            source,
            savedAt: Date.now(),
          },
          { ttlMs: LOCATION_TTL_MS },
        );
      }
    },
    [],
  );

  const addAddress = (newAddress) => {
    setSavedAddresses((prev) => [
      ...prev,
      {
        id: Date.now().toString(),
        label: newAddress.label || "Other",
        address: newAddress.address,
        phone: newAddress.phone || "N/A",
        isCurrent: false,
      },
    ]);
  };

  const fallbackFromCoords = (latitude, longitude) => {
    const cur = currentLocationRef.current;
    return {
      name: `Lat ${Number(latitude).toFixed(5)}, Lng ${Number(longitude).toFixed(5)}`,
      time: cur?.time || "12-15 mins",
      // Never carry over the placeholder's empty / unrelated area details.
      city: cur?.isPlaceholder ? "" : cur?.city || "",
      state: cur?.isPlaceholder ? "" : cur?.state || "",
      pincode: cur?.isPlaceholder ? "" : cur?.pincode || "",
      latitude,
      longitude,
    };
  };

  /** Show a detected position: geocode it and make it the current location. */
  const applyDetectedPosition = async (latitude, longitude) => {
    const cur = currentLocationRef.current;
    // Same place as what is shown (and it was detected, with a real name):
    // just refresh the coordinates, skip the paid geocoding call.
    if (
      cur &&
      !cur.isPlaceholder &&
      cur.source === "gps" &&
      !String(cur.name || "").startsWith("Lat ") &&
      metersBetween(cur.latitude, cur.longitude, latitude, longitude) < SAME_PLACE_M
    ) {
      const loc = { ...cur, latitude, longitude };
      updateLocation(loc, { persist: true, source: "gps" });
      return { location: loc };
    }
    const { location, warning } = await addressForCoords(
      latitude,
      longitude,
      fallbackFromCoords(latitude, longitude),
    );
    updateLocation(location, { persist: true, source: "gps" });
    return { location, warning };
  };

  // "Use my current location" (a tap): one precise reading, then the address.
  const fetchAndCacheLocation = async () => {
    setIsFetchingLocation(true);
    setLocationError(null);
    try {
      let pos = await nativePosition();
      if (!pos) {
        pos = await browserPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
      }
      if (!pos.ok) {
        const message = pos.message || "Location permission denied";
        setLocationError(message);
        // code: 1 = permission denied, 2 = position unavailable (GPS off), 3 = timeout
        return { ok: false, error: message, code: pos.code };
      }
      const { location, warning } = await applyDetectedPosition(pos.lat, pos.lng);
      lastDetectAtRef.current = Date.now();
      return { ok: true, location, ...(warning ? { warning } : {}) };
    } finally {
      setIsFetchingLocation(false);
    }
  };

  const refreshAddresses = useCallback(async () => {
    // Skip if user is not logged in – getProfile would 401 and trigger axios reload loop
    if (!hasValidStoredAuthToken("auth_customer")) return;
    try {
      const { data } = await customerApi.getProfile();
      const profile = data?.result ?? data?.data ?? data;
      const raw = Array.isArray(profile?.addresses) ? profile.addresses : [];
      setSavedAddresses(
        raw.map((addr, idx) => ({
          id: addr._id ?? String(idx),
          label:
            (addr.label || "Home").charAt(0).toUpperCase() +
            (addr.label || "home").slice(1),
          address:
            addr.fullAddress ||
            [addr.landmark, addr.city, addr.state, addr.pincode]
              .filter(Boolean)
              .join(", ") ||
            "",
          location:
            addr?.location &&
              typeof addr.location.lat === "number" &&
              typeof addr.location.lng === "number" &&
              Number.isFinite(addr.location.lat) &&
              Number.isFinite(addr.location.lng)
              ? { lat: addr.location.lat, lng: addr.location.lng }
              : null,
          placeId: typeof addr?.placeId === "string" ? addr.placeId : null,
          phone: profile?.phone ?? "",
          isCurrent: idx === 0,
        })),
      );
    } catch {
      // If API fails, keep existing in-memory addresses.
    }
  }, []);

  // On mount: hydrate saved addresses from profile (only when customer is logged in)
  useEffect(() => {
    refreshAddresses();
  }, [refreshAddresses]);

  // ------------------------------------------------------------------
  // Automatic live-location detection, every time the app is opened.
  //
  // 1. A quick reading (cached / network, ~1 s) is shown straight away.
  // 2. A precise GPS reading follows and replaces it if it moved.
  // The browser asks for permission the first time by itself — no tap needed.
  // A popup only appears when that is impossible:
  //   "denied"  — location blocked for the app/site (fix in settings)
  //   "gps_off" — allowed, but the phone's Location (GPS) is off / no fix
  // "Not now" hides the popup for this visit only (sessionStorage).
  // ------------------------------------------------------------------
  const promptDismissedThisVisit = () => {
    try {
      return window.sessionStorage.getItem(LOCATION_PROMPT_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  };

  const openLocationPrompt = useCallback((reason) => {
    if (reason && promptDismissedThisVisit()) return;
    setLocationPromptReason(reason);
    setShowLocationPrompt(Boolean(reason));
  }, []);

  const setPlaceholderName = (name) =>
    setCurrentLocation((prev) => (prev?.isPlaceholder && prev.name !== name ? { ...prev, name } : prev));

  const detectRef = useRef(null);
  detectRef.current = async ({ trigger }) => {
    if (detectInFlightRef.current) return;
    if (typeof window === "undefined") return;

    const now = Date.now();
    const onCheckout = window.location?.pathname?.startsWith("/checkout");
    const hasRealLocation = !currentLocationRef.current?.isPlaceholder;
    // Never swap the address under a customer who is checking out, and on a
    // return from the background keep an address they picked by hand recently.
    if (hasRealLocation && onCheckout) return;
    if (
      hasRealLocation &&
      trigger === "resume" &&
      now - manualPickAtRef.current < MANUAL_PICK_HOLD_MS
    ) {
      return;
    }

    detectInFlightRef.current = true;
    setIsDetectingLocation(true);
    setPlaceholderName(DETECTING_NAME);
    const pickSeqAtStart = manualPickSeqRef.current;
    // The customer picked an address by hand while we were detecting.
    const overtaken = () => manualPickSeqRef.current !== pickSeqAtStart;

    try {
      // Native app: its GPS, with the WebView's geolocation as fallback.
      const native = await nativePosition();
      if (native) {
        if (!overtaken()) await applyDetectedPosition(native.lat, native.lng);
        lastDetectAtRef.current = Date.now();
        openLocationPrompt(null);
        return;
      }
      if (!navigator.geolocation) {
        setPlaceholderName(SELECT_NAME);
        return;
      }

      let state = null;
      try {
        state = (await navigator.permissions?.query({ name: "geolocation" }))?.state || null;
      } catch {
        state = null; // Permissions API not available (e.g. some iOS versions)
      }
      if (state === "denied") {
        setPlaceholderName(SELECT_NAME);
        openLocationPrompt("denied");
        return;
      }

      // 1) Quick fix (asks for permission the first time).
      const quick = await browserPosition({
        enableHighAccuracy: false,
        timeout: 8000,
        maximumAge: 2 * 60 * 1000,
      });
      if (quick.ok && !overtaken()) {
        await applyDetectedPosition(quick.lat, quick.lng);
        lastDetectAtRef.current = Date.now();
        openLocationPrompt(null);
      }
      if (!quick.ok && quick.code === 1) {
        setPlaceholderName(SELECT_NAME);
        openLocationPrompt("denied");
        return;
      }

      // 2) Precise GPS fix.
      const precise = await browserPosition({
        enableHighAccuracy: true,
        timeout: 20000,
        maximumAge: 0,
      });
      if (precise.ok) {
        if (overtaken()) return;
        const shown = currentLocationRef.current;
        const moved = metersBetween(shown?.latitude, shown?.longitude, precise.lat, precise.lng);
        if (!quick.ok || moved >= REFINE_MIN_MOVE_M) {
          await applyDetectedPosition(precise.lat, precise.lng);
        }
        lastDetectAtRef.current = Date.now();
        openLocationPrompt(null);
        return;
      }
      if (quick.ok) return; // the quick fix is good enough

      setPlaceholderName(SELECT_NAME);
      openLocationPrompt(precise.code === 1 ? "denied" : "gps_off");
    } finally {
      detectInFlightRef.current = false;
      setIsDetectingLocation(false);
    }
  };

  useEffect(() => {
    // Cold start: detect right away.
    detectRef.current?.({ trigger: "open" });

    const onReturn = () => {
      if (document.visibilityState === "hidden") {
        hiddenAtRef.current = Date.now();
        return;
      }
      const now = Date.now();
      const awayLongEnough =
        hiddenAtRef.current && now - hiddenAtRef.current >= RESUME_REDETECT_MS;
      const stale = now - lastDetectAtRef.current >= STALE_DETECTION_MS;
      hiddenAtRef.current = 0;
      if (awayLongEnough || stale) {
        detectRef.current?.({ trigger: "resume" });
      }
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);

    // Location switched on in settings while the app is open: pick it up.
    let permissionStatus = null;
    const onPermissionChange = () => {
      if (permissionStatus?.state === "granted") detectRef.current?.({ trigger: "open" });
    };
    navigator.permissions
      ?.query({ name: "geolocation" })
      .then((status) => {
        permissionStatus = status;
        status.addEventListener?.("change", onPermissionChange);
      })
      .catch(() => {});

    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      permissionStatus?.removeEventListener?.("change", onPermissionChange);
    };
  }, []);

  // While the "turn on location" popup is up, retry when the customer comes
  // back from their phone settings.
  useEffect(() => {
    if (!showLocationPrompt) return undefined;
    const onVisible = () => {
      if (document.visibilityState === "visible") detectRef.current?.({ trigger: "open" });
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [showLocationPrompt]);

  const dismissLocationPrompt = () => {
    try {
      window.sessionStorage.setItem(LOCATION_PROMPT_DISMISSED_KEY, "1");
    } catch {
      // Stays dismissed until the page reloads.
    }
    setLocationPromptReason(null);
    setShowLocationPrompt(false);
  };

  // Called from the popup button (a user tap, so the browser may show its dialog).
  const requestLocationPermission = async () => {
    const result = await fetchAndCacheLocation();
    if (result?.ok) {
      setLocationPromptReason(null);
      setShowLocationPrompt(false);
      return;
    }
    setLocationPromptReason(result?.code === 1 ? "denied" : "gps_off");
    setShowLocationPrompt(true);
  };

  // Dynamic delivery ETA for the selected location.
  //
  // The header used to show a hard-coded "12-15 mins" regardless of where the
  // customer was. Whenever the coordinates change we ask the server for the
  // distance-derived promise from the nearest store that actually serves the
  // point, and patch `time` in place — every existing `updateLocation` call
  // site keeps working, its placeholder is simply corrected a moment later.
  //
  // We only touch `time`, never the coordinates, so this can never feed back
  // into itself.
  useEffect(() => {
    const lat = currentLocation?.latitude;
    const lng = currentLocation?.longitude;
    if (typeof lat !== "number" || typeof lng !== "number") return;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    let cancelled = false;
    customerApi
      .getDeliveryEta(lat, lng)
      .then((res) => {
        if (cancelled || !res.data?.success) return;
        const label = res.data.result?.eta?.label;
        if (!label) return;
        setCurrentLocation((prev) => (prev.time === label ? prev : { ...prev, time: label }));
      })
      .catch(() => { });

    return () => {
      cancelled = true;
    };
  }, [currentLocation?.latitude, currentLocation?.longitude]);

  const locationValue = useMemo(() => ({
    currentLocation,
    savedAddresses,
    updateLocation,
    addAddress,
    refreshAddresses,
    isFetchingLocation,
    isDetectingLocation,
    locationError,
    refreshLocation: fetchAndCacheLocation,
    showLocationPrompt,
    requestLocationPermission,
    dismissLocationPrompt,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [currentLocation, savedAddresses, isFetchingLocation, isDetectingLocation, locationError, refreshAddresses]);

  return (
    <LocationContext.Provider value={locationValue}>
      {children}
      {showLocationPrompt && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 p-4" role="presentation">
          <section
            aria-labelledby="location-permission-title"
            aria-describedby="location-permission-description"
            aria-modal="true"
            role="dialog"
            className="w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-2xl"
          >
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
              <span aria-hidden="true" className="text-2xl">⌖</span>
            </div>
            <h2 id="location-permission-title" className="text-xl font-bold text-slate-900">
              {locationPromptReason === "denied"
                ? "Location access is blocked"
                : locationPromptReason === "gps_off"
                  ? "Your location is turned off"
                  : "Turn on your location"}
            </h2>
            <p id="location-permission-description" className="mt-2 text-sm leading-6 text-slate-600">
              {locationPromptReason === "denied"
                ? "Allow location for this app in your phone or browser settings (Settings → Apps / Site settings → Location → Allow), then tap Try again."
                : locationPromptReason === "gps_off"
                  ? "Turn on Location (GPS) from your phone's quick settings, then tap Try again so we can show shops near you."
                  : "Allow location so we can show shops near you and deliver to the right place."}
            </p>
            <button
              type="button"
              onClick={requestLocationPermission}
              disabled={isFetchingLocation}
              className="mt-5 w-full rounded-xl bg-emerald-700 px-4 py-3 font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              {isFetchingLocation
                ? "Checking location…"
                : locationPromptReason === "permission"
                  ? "Allow location"
                  : "Try again"}
            </button>
            <button
              type="button"
              onClick={dismissLocationPrompt}
              className="mt-2 w-full rounded-xl px-4 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
            >
              Not now
            </button>
          </section>
        </div>
      )}
    </LocationContext.Provider>
  );
};

export const useLocation = () => {
  const context = useContext(LocationContext);
  if (context === undefined) {
    throw new Error("useLocation must be used within a LocationProvider");
  }
  return context;
};
