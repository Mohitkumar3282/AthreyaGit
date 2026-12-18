/**
 * Persist last known rider coordinates (localStorage) and use as fallback when
 * getCurrentPosition fails (permission denied, timeout, GPS off).
 */

import { getJSON, setJSON, STORAGE_KEYS } from "@core/utils/storage";

const STORAGE_KEY = STORAGE_KEYS.DELIVERY_LAST_LOCATION;

/** Default: accept cached coords up to this age for API calls (geofencing may reject very stale). */
const DEFAULT_MAX_CACHE_AGE_MS = 20 * 60 * 1000; // 20 minutes
/** Cached fixes less precise than this are re-read from the GPS first. */
const PRECISE_CACHE_ACCURACY_M = 150;

export function saveDeliveryPartnerLocation(lat, lng, accuracy) {
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    return;
  }
  setJSON(STORAGE_KEY, {
    lat,
    lng,
    savedAt: Date.now(),
    // GPS accuracy in metres (null when unknown) — lets callers decide
    // whether a recent fix is precise enough for proximity checks.
    accuracy: Number.isFinite(accuracy) ? accuracy : null,
  });
}

/**
 * @param {number} [maxAgeMs] - ignore cache older than this
 * @returns {{ lat: number, lng: number, savedAt: number, accuracy: number|null } | null}
 */
export function getCachedDeliveryPartnerLocation(
  maxAgeMs = DEFAULT_MAX_CACHE_AGE_MS,
) {
  const o = getJSON(STORAGE_KEY, null);
  if (
    !o ||
    typeof o.lat !== "number" ||
    typeof o.lng !== "number" ||
    !Number.isFinite(o.lat) ||
    !Number.isFinite(o.lng)
  ) {
    return null;
  }
  const savedAt = typeof o.savedAt === "number" ? o.savedAt : 0;
  if (maxAgeMs > 0 && Date.now() - savedAt > maxAgeMs) return null;
  return {
    lat: o.lat,
    lng: o.lng,
    savedAt,
    accuracy: typeof o.accuracy === "number" ? o.accuracy : null,
  };
}

/**
 * Try live GPS (strict), then browser cached position (looser), then localStorage.
 * @param {(result: { lat: number, lng: number, fromCache: boolean }) => void} onSuccess
 * @param {() => void} [onHardFail] - no live fix and no valid localStorage
 * @param {{ maxCacheAgeMs?: number, geoOptions?: PositionOptions }} [options]
 */
export function getCurrentPositionWithCache(onSuccess, onHardFail, options = {}) {
  const maxCacheAgeMs =
    options.maxCacheAgeMs ?? DEFAULT_MAX_CACHE_AGE_MS;

  // Check cache first for faster slider transactions — but only a precise
  // fix: a coarse network fix (often 1 km+ off) fails the store / customer
  // distance checks even though the rider is standing right there.
  const cached = getCachedDeliveryPartnerLocation(maxCacheAgeMs);
  if (cached && (cached.accuracy == null || cached.accuracy <= PRECISE_CACHE_ACCURACY_M)) {
    onSuccess({ lat: cached.lat, lng: cached.lng, fromCache: true });
    // Still trigger geolocation in background to keep cache fresh, but do not block the UI
    if (typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) =>
          saveDeliveryPartnerLocation(
            pos.coords.latitude,
            pos.coords.longitude,
            pos.coords.accuracy,
          ),
        () => {},
        { enableHighAccuracy: true, maximumAge: 10000, timeout: 5000 }
      );
    }
    return;
  }

  const strictOpts = options.geoOptions ?? {
    enableHighAccuracy: true,
    maximumAge: 10000,
    timeout: 5000,
  };
  const looseOpts = {
    enableHighAccuracy: false,
    maximumAge: 120000,
    timeout: 4000,
  };

  const finishLive = (pos) => {
    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    saveDeliveryPartnerLocation(lat, lng, pos.coords.accuracy);
    onSuccess({ lat, lng, fromCache: false });
  };

  const tryLocalStorage = () => {
    const c = getCachedDeliveryPartnerLocation(maxCacheAgeMs);
    if (c) {
      onSuccess({ lat: c.lat, lng: c.lng, fromCache: true });
      return;
    }
    onHardFail?.(new Error("Could not get your location. Turn on GPS and try again."));
  };

  if (typeof navigator === "undefined" || !navigator.geolocation) {
    tryLocalStorage();
    return;
  }

  navigator.geolocation.getCurrentPosition(
    finishLive,
    () => {
      navigator.geolocation.getCurrentPosition(
        finishLive,
        tryLocalStorage,
        looseOpts,
      );
    },
    strictOpts,
  );
}
