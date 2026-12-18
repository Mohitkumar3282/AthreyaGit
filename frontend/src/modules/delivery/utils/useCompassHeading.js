import { useEffect, useState } from "react";

/*
 * Which way the phone is facing (compass degrees: 0 = north, 90 = east), so
 * the rider's scooter turns on the map when the rider turns while standing.
 * null when the phone has no compass or does not share it.
 */

const RAD = Math.PI / 180;
// Ignore changes smaller than this, so the scooter does not tremble.
const MIN_CHANGE_DEG = 8;
const MIN_UPDATE_GAP_MS = 150;
// How quickly the smoothed direction follows the sensor (0-1 per reading).
const SMOOTHING = 0.2;

const normalize = (deg) => ((deg % 360) + 360) % 360;

/** Smallest angle between two directions (0-180). */
export function angleBetween(a, b) {
  const d = Math.abs(normalize(a) - normalize(b));
  return d > 180 ? 360 - d : d;
}

/**
 * Compass direction from the phone's orientation angles. Works with the phone
 * lying flat in the hand and standing upright in a bike holder: flat, the top
 * edge shows the direction; upright, the back of the phone does.
 */
export function headingFromOrientation({ alpha, beta, gamma }, screenAngle = 0) {
  if (![alpha, beta, gamma].every(Number.isFinite)) return null;
  const [sa, ca] = [Math.sin(alpha * RAD), Math.cos(alpha * RAD)];
  const [sb, cb] = [Math.sin(beta * RAD), Math.cos(beta * RAD)];
  const [sg, cg] = [Math.sin(gamma * RAD), Math.cos(gamma * RAD)];
  const [ss, cs] = [Math.sin(screenAngle * RAD), Math.cos(screenAngle * RAD)];
  // East and north parts of the phone's right side, top edge and screen side.
  const right = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg];
  const top = [-sa * cb, ca * cb];
  const front = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg];
  const east = top[0] * cs + right[0] * ss - front[0];
  const north = top[1] * cs + right[1] * ss - front[1];
  if (Math.hypot(east, north) < 0.1) return null;
  return normalize(Math.atan2(east, north) / RAD);
}

function readHeading(event) {
  const screenAngle = Number(window.screen?.orientation?.angle ?? window.orientation) || 0;
  if (Number.isFinite(event.webkitCompassHeading)) {
    // iPhone
    if (event.webkitCompassAccuracy < 0) return null;
    return normalize(event.webkitCompassHeading + screenAngle);
  }
  // Without `absolute`, 0 is just "wherever the phone was", not north.
  if (event.type !== "deviceorientationabsolute" && event.absolute !== true) return null;
  return headingFromOrientation(event, screenAngle);
}

export function useCompassHeading() {
  const [heading, setHeading] = useState(null);

  useEffect(() => {
    if (typeof window === "undefined" || !("DeviceOrientationEvent" in window)) return undefined;
    const eventName =
      "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
    let smooth = null; // [east, north], so 359° -> 1° does not spin round
    let shown = null;
    let shownAt = 0;

    const onOrientation = (event) => {
      const raw = readHeading(event);
      if (raw == null) return;
      const v = [Math.sin(raw * RAD), Math.cos(raw * RAD)];
      smooth = smooth
        ? [smooth[0] + (v[0] - smooth[0]) * SMOOTHING, smooth[1] + (v[1] - smooth[1]) * SMOOTHING]
        : v;
      const next = normalize(Math.atan2(smooth[0], smooth[1]) / RAD);
      const now = Date.now();
      if (shown != null && (now - shownAt < MIN_UPDATE_GAP_MS || angleBetween(shown, next) < MIN_CHANGE_DEG)) {
        return;
      }
      shown = next;
      shownAt = now;
      setHeading(next);
    };
    window.addEventListener(eventName, onOrientation);

    // iPhone shares the compass only after asking, and only from a tap.
    const ask = window.DeviceOrientationEvent.requestPermission;
    const onTap = () => {
      window.DeviceOrientationEvent.requestPermission().catch(() => {});
    };
    if (typeof ask === "function") window.addEventListener("click", onTap, { once: true });

    return () => {
      window.removeEventListener(eventName, onOrientation);
      window.removeEventListener("click", onTap);
    };
  }, []);

  return heading;
}
