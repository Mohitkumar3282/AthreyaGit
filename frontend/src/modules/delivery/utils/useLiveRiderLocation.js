import { useEffect, useRef, useState } from "react";
import appZetoBridge from "@/lib/appZetoBridge";
import {
  getCachedDeliveryPartnerLocation,
  saveDeliveryPartnerLocation,
} from "./deliveryLastLocation";

/*
 * Live rider GPS for the tracking map, built to keep updating inside the
 * Android app's WebView where a plain `watchPosition` often stalls:
 *
 *  - high-accuracy watch with no cached fixes (maximumAge 0)
 *  - watchdog: no fix for a few seconds -> one-shot reading, plus the
 *    position the layout's background watcher saved, plus (in the app) the
 *    native location from Flutter
 *  - the watch is restarted after an error and whenever the app returns to
 *    the foreground
 *  - fixes that are older, or much less accurate than a recent good fix, are
 *    dropped so the bike does not jump around
 */

const WATCH_OPTIONS = { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 };
const ONE_SHOT_OPTIONS = { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 };
const WATCHDOG_TICK_MS = 3000;
// No fix for this long -> actively ask for one.
const STALL_MS = 6000;
// Show "waiting for GPS" after this long without any fix.
const SEARCHING_MS = 20000;
const WATCH_RESTART_DELAY_MS = 4000;
const NATIVE_POLL_GAP_MS = 8000;
// A fix this much worse than a recent good one is ignored...
const POOR_ACCURACY_M = 150;
// ...as long as that good fix is younger than this. (20s was too short: in a
// WebView the GPS watch often stalls longer than that, and the next reading
// was a coarse cell-tower fix that threw the bike hundreds of metres away.)
const GOOD_FIX_TRUST_MS = 60000;
// Cell-tower / Wi-Fi fixes (often 1-3 km off) are only used when we have had
// no position at all for this long.
const COARSE_ACCURACY_M = 1000;
const COARSE_FALLBACK_AFTER_MS = 2 * 60 * 1000;
// A reading whose own timestamp is older than this is a cached fix, not live.
const STALE_FIX_MS = 30000;
// Faster than this (m/s, about 5 km/h) the GPS direction of travel is reliable.
const MOVING_SPEED = 1.4;

function bearingBetween(a, b) {
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function metersBetween(a, b) {
  const r = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * @param {(fix: {lat:number,lng:number,accuracy:number|null,heading:number|null,speed:number|null}) => void} [onFix]
 *        called for every accepted fix (used to post the location to the server)
 * @returns {{ rider: {lat,lng}|null, motion: {heading:number|null, moving:boolean},
 *             status: 'ok'|'searching'|'denied' }}
 */
export function useLiveRiderLocation(onFix) {
  const [live, setLive] = useState(() => {
    const c = getCachedDeliveryPartnerLocation();
    return {
      rider: c ? { lat: c.lat, lng: c.lng } : null,
      motion: { heading: null, moving: false },
    };
  });
  const [status, setStatus] = useState("ok");
  const lastRef = useRef({ at: 0, pos: null, accuracy: null, goodAt: 0, heading: null, moving: false });
  const onFixRef = useRef(onFix);
  useEffect(() => {
    onFixRef.current = onFix;
  }, [onFix]);

  useEffect(() => {
    if (typeof navigator === "undefined") return undefined;
    const geo = navigator.geolocation;
    let disposed = false;
    let watchId = null;
    let restartTimer = null;
    let oneShotInFlight = false;
    let nativeInFlight = false;
    let lastNativeAt = 0;
    let permissionDenied = false;
    const startedAt = Date.now();

    const accept = ({ lat, lng, accuracy, heading, speed, timestamp }) => {
      if (disposed || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
      if (lat === 0 && lng === 0) return; // "null island": a failed native read
      const last = lastRef.current;
      const now = Date.now();
      // Order readings by when they reached us. The fix's own timestamp is
      // unreliable on many Android phones (GPS clock skew, other epochs);
      // ordering by it froze the bike for good once a native/saved reading
      // stamped with Date.now() got ahead of the GPS clock. It is only used
      // to drop cached fixes that are clearly old, when it looks sane.
      if (
        Number.isFinite(timestamp) &&
        Math.abs(now - timestamp) < 24 * 60 * 60 * 1000 &&
        now - timestamp > STALE_FIX_MS
      ) {
        return;
      }
      const at = now;
      const acc = Number.isFinite(accuracy) && accuracy > 0 ? accuracy : null;
      if (
        acc != null &&
        acc > POOR_ACCURACY_M &&
        last.goodAt &&
        now - last.goodAt < GOOD_FIX_TRUST_MS
      ) {
        return;
      }
      if (
        acc != null &&
        acc > COARSE_ACCURACY_M &&
        last.pos &&
        now - last.at < COARSE_FALLBACK_AFTER_MS
      ) {
        return;
      }

      const next = { lat, lng };
      const moved = last.pos ? metersBetween(last.pos, next) : Infinity;
      // Really riding, or standing still with the GPS drifting a little? Some
      // readings carry no speed: then judge by a clear change of position.
      const moving = Number.isFinite(speed)
        ? speed > MOVING_SPEED
        : Boolean(last.pos) && moved >= Math.max(8, acc ?? 0);
      // Direction of travel: GPS heading while moving, else from the last fix.
      let dir = null;
      if (moving && Number.isFinite(heading)) dir = heading;
      else if (moving && last.pos && moved >= 3) dir = bearingBetween(last.pos, next);
      const motion = { heading: dir ?? last.heading, moving };

      lastRef.current = {
        at,
        pos: next,
        accuracy: acc,
        goodAt: acc != null && acc <= POOR_ACCURACY_M ? Date.now() : last.goodAt,
        heading: motion.heading,
        moving,
      };
      permissionDenied = false;
      setStatus("ok");
      saveDeliveryPartnerLocation(lat, lng, acc);
      // Skip re-rendering for sub-metre jitter while standing still.
      if (moved >= 1) setLive({ rider: next, motion });
      else if (moving !== last.moving) setLive((prev) => ({ ...prev, motion }));
      onFixRef.current?.({
        lat,
        lng,
        accuracy: acc,
        heading: Number.isFinite(heading) ? heading : null,
        speed: Number.isFinite(speed) ? speed : null,
      });
    };

    const fromPosition = (pos) =>
      accept({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        heading: pos.coords.heading,
        speed: pos.coords.speed,
        timestamp: pos.timestamp,
      });

    const onError = (err) => {
      if (disposed) return;
      if (err?.code === 1) {
        permissionDenied = true;
        setStatus("denied");
      }
      // Timeouts / unavailable: the watch may now be dead in a WebView.
      scheduleRestart();
    };

    function startWatch() {
      if (!geo || disposed) return;
      if (watchId != null) geo.clearWatch(watchId);
      try {
        watchId = geo.watchPosition(fromPosition, onError, WATCH_OPTIONS);
      } catch {
        watchId = null;
      }
    }

    function scheduleRestart() {
      if (restartTimer || disposed) return;
      restartTimer = setTimeout(() => {
        restartTimer = null;
        startWatch();
      }, WATCH_RESTART_DELAY_MS);
    }

    const askOnce = () => {
      if (!geo || oneShotInFlight) return;
      oneShotInFlight = true;
      geo.getCurrentPosition(
        (pos) => {
          oneShotInFlight = false;
          fromPosition(pos);
        },
        (err) => {
          oneShotInFlight = false;
          if (err?.code === 1 && !disposed) {
            permissionDenied = true;
            setStatus("denied");
          }
        },
        ONE_SHOT_OPTIONS,
      );
    };

    const askNative = () => {
      if (!appZetoBridge.isFlutterApp() || nativeInFlight) return;
      if (Date.now() - lastNativeAt < NATIVE_POLL_GAP_MS) return;
      nativeInFlight = true;
      lastNativeAt = Date.now();
      appZetoBridge
        .getLocation()
        .then((loc) => {
          const lat = Number(loc?.lat ?? loc?.latitude);
          const lng = Number(loc?.lng ?? loc?.longitude);
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            accept({ lat, lng, accuracy: Number(loc?.accuracy), timestamp: Date.now() });
          }
        })
        .catch(() => {})
        .finally(() => {
          nativeInFlight = false;
        });
    };

    // The layout keeps a background watcher that saves fixes to storage.
    const takeSavedFix = () => {
      const c = getCachedDeliveryPartnerLocation(STALL_MS * 2);
      const lastPos = lastRef.current.pos;
      // Skip our own last fix, which `accept` itself saved.
      if (lastPos && c && lastPos.lat === c.lat && lastPos.lng === c.lng) return;
      if (c && c.savedAt > lastRef.current.at) {
        accept({ lat: c.lat, lng: c.lng, accuracy: c.accuracy, timestamp: c.savedAt });
      }
    };

    const watchdog = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      const sinceFix = Date.now() - (lastRef.current.at || startedAt);
      if (sinceFix < STALL_MS) return;
      if (lastRef.current.moving) {
        // No news for a while: do not keep showing the rider as riding.
        lastRef.current.moving = false;
        setLive((prev) => ({ ...prev, motion: { ...prev.motion, moving: false } }));
      }
      takeSavedFix();
      askOnce();
      if (permissionDenied || sinceFix > STALL_MS * 2) askNative();
      if (sinceFix > SEARCHING_MS && !permissionDenied) setStatus("searching");
      // A watch that has gone quiet for long is usually dead: restart it.
      if (sinceFix > SEARCHING_MS) scheduleRestart();
    }, WATCHDOG_TICK_MS);

    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      startWatch();
      askOnce();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);

    startWatch();
    askOnce();
    if (!geo) askNative();

    return () => {
      disposed = true;
      clearInterval(watchdog);
      if (restartTimer) clearTimeout(restartTimer);
      if (watchId != null && geo) geo.clearWatch(watchId);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);

  return { rider: live.rider, motion: live.motion, status };
}
