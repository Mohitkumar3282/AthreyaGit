/*
 * Keeps the rider's position on the server fresh while the app is on screen.
 * New orders are offered by distance, so an old position means a late alert or
 * none at all.
 *
 * `watchPosition` alone was not enough: in the Android app it can stay silent
 * after the app was in the background, and it may not report a phone that is
 * standing still. So the position is also asked for directly when the app is
 * opened, every time it comes back on screen, and when nothing was sent for a
 * while; if the web view cannot answer, the Flutter app is asked.
 */

const HEARTBEAT_MS = 15000;
/** Nothing sent for this long: ask for the position ourselves. */
const QUIET_MS = 45000;
// Cell-tower fixes (often 1-3 km off) must not overwrite a recent GPS fix.
const COARSE_ACCURACY_M = 500;
const GOOD_FIX_TRUST_MS = 60000;
const WATCH_OPTIONS = { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 };
const ASK_OPTIONS = { enableHighAccuracy: true, maximumAge: 10000, timeout: 10000 };

/**
 * @param {object} deps
 * @param {Geolocation} [deps.geo]
 * @param {() => Promise<object>} [deps.askNative] position from the Flutter app
 * @param {(lat: number, lng: number, accuracy: number|null) => void} deps.save every usable fix
 * @param {(lat: number, lng: number, accuracy: number|null) => void} deps.post fixes for the server
 * @returns {() => void} stop
 */
export function startRiderLocationHeartbeat({ geo, askNative, save, post }) {
  let stopped = false;
  let watchId = null;
  let asking = false;
  let lastPostAt = 0;
  let lastGoodAt = 0;

  const hidden = () => document.visibilityState === "hidden";

  const onFix = (lat, lng, rawAccuracy) => {
    if (stopped || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (lat === 0 && lng === 0) return; // a failed native read
    const accuracy = Number.isFinite(rawAccuracy) ? rawAccuracy : null;
    const now = Date.now();
    if (accuracy != null && accuracy > COARSE_ACCURACY_M) {
      if (now - lastGoodAt < GOOD_FIX_TRUST_MS) return;
    } else {
      lastGoodAt = now;
    }
    save(lat, lng, accuracy);
    if (hidden() || now - lastPostAt < HEARTBEAT_MS) return;
    lastPostAt = now;
    post(lat, lng, accuracy);
  };

  const onPosition = (pos) =>
    onFix(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);

  const askFlutter = async () => {
    try {
      const loc = askNative ? await askNative() : null;
      if (loc) {
        onFix(
          Number(loc.lat ?? loc.latitude),
          Number(loc.lng ?? loc.longitude),
          Number(loc.accuracy ?? NaN),
        );
      }
    } catch {
      /* no position available: tried again later */
    } finally {
      asking = false;
    }
  };

  const ask = () => {
    if (asking || stopped || hidden()) return;
    asking = true;
    if (!geo) {
      askFlutter();
      return;
    }
    geo.getCurrentPosition(
      (pos) => {
        asking = false;
        onPosition(pos);
      },
      askFlutter,
      ASK_OPTIONS,
    );
  };

  const startWatch = () => {
    if (!geo) return;
    if (watchId != null) geo.clearWatch(watchId);
    watchId = geo.watchPosition(onPosition, () => {}, WATCH_OPTIONS);
  };

  const onVisible = () => {
    if (hidden()) return;
    startWatch();
    ask();
  };

  const timer = setInterval(() => {
    if (Date.now() - lastPostAt >= QUIET_MS) ask();
  }, HEARTBEAT_MS);
  document.addEventListener("visibilitychange", onVisible);
  startWatch();
  ask();

  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
    if (geo && watchId != null) geo.clearWatch(watchId);
  };
}
