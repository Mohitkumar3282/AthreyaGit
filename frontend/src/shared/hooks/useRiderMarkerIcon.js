import { useEffect, useMemo, useState } from "react";
import deliveryIcon from "@/assets/deliveryIcon.png";

/*
 * Rider marker that points where the rider is going.
 *
 * deliveryIcon.png is a top-down scooter facing UP (north). Google Maps image
 * markers cannot be rotated, so the icon is drawn rotated onto a canvas and
 * handed to the marker as a data URL (cached per 10° step).
 */

// Displayed size of the un-rotated scooter (same as the old static icon).
const ICON_W = 44;
const ICON_H = 64;
// Square box that fits the scooter at any angle.
const BOX = Math.ceil(Math.hypot(ICON_W, ICON_H));
const PIXEL_RATIO = 2; // draw at 2x so it stays sharp on phones
const STEP_DEG = 10;
// How far along the route to look when deciding the direction.
const LOOK_AHEAD_M = 30;
// Rider counts as "on the route" within this distance of the drawn line.
const ON_ROUTE_TOLERANCE_M = 120;

const readLat = (p) => (typeof p?.lat === "function" ? p.lat() : p?.lat);
const readLng = (p) => (typeof p?.lng === "function" ? p.lng() : p?.lng);

function isPoint(p) {
  return Number.isFinite(readLat(p)) && Number.isFinite(readLng(p));
}

function distanceM(a, b) {
  const r = 6371000;
  const lat1 = (readLat(a) * Math.PI) / 180;
  const lat2 = (readLat(b) * Math.PI) / 180;
  const dLat = lat2 - lat1;
  const dLng = ((readLng(b) - readLng(a)) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Compass bearing in degrees (0 = north, 90 = east) from `from` to `to`. */
export function bearingDegrees(from, to) {
  if (!isPoint(from) || !isPoint(to)) return null;
  const lat1 = (readLat(from) * Math.PI) / 180;
  const lat2 = (readLat(to) * Math.PI) / 180;
  const dLng = ((readLng(to) - readLng(from)) * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Direction of the road route just ahead of the rider, so the scooter points
 * along the drawn line. Returns null when the rider is not on the route.
 */
export function routeAheadBearing(path, rider) {
  if (!Array.isArray(path) || path.length < 2 || !isPoint(rider)) return null;
  let nearest = -1;
  let nearestDist = Infinity;
  for (let i = 0; i < path.length; i += 1) {
    const d = distanceM(path[i], rider);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = i;
    }
  }
  if (nearest < 0 || nearestDist > ON_ROUTE_TOLERANCE_M) return null;
  // First vertex after the nearest one that is far enough away to give a
  // stable direction (tiny steps right next to the rider are noisy).
  for (let i = nearest + 1; i < path.length; i += 1) {
    if (distanceM(path[i], rider) >= LOOK_AHEAD_M) return bearingDegrees(rider, path[i]);
  }
  // Almost at the end of the route: use the last segment's direction.
  return bearingDegrees(path[path.length - 2], path[path.length - 1]);
}

/**
 * Best available heading: the route ahead, then the phone's GPS heading while
 * moving, then the straight-line direction to the destination.
 */
export function pickRiderHeading({ path, rider, destination, gpsHeading, gpsSpeed }) {
  const onRoute = routeAheadBearing(path, rider);
  if (onRoute != null) return onRoute;
  if (Number.isFinite(gpsHeading) && Number.isFinite(gpsSpeed) && gpsSpeed > 1) return gpsHeading;
  return bearingDegrees(rider, destination);
}

/**
 * Direction for the rider's own map: where they really face, not where the
 * route goes (the scooter used to follow the blue line even when the rider
 * stood or rode the other way).
 *  1. riding: the GPS direction of travel
 *  2. the direction the rider set by hand
 *  3. standing: the phone's compass
 *  4. no compass: the last direction of travel, then the route ahead
 */
export function pickRiderFacing({ moving, travelHeading, manualHeading, compassHeading, path, rider, destination }) {
  if (moving && Number.isFinite(travelHeading)) return travelHeading;
  if (Number.isFinite(manualHeading)) return manualHeading;
  if (Number.isFinite(compassHeading)) return compassHeading;
  if (Number.isFinite(travelHeading)) return travelHeading;
  return pickRiderHeading({ path, rider, destination });
}

let sourceImagePromise = null;
function loadSourceImage() {
  if (!sourceImagePromise) {
    sourceImagePromise = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = deliveryIcon;
    }).catch((err) => {
      sourceImagePromise = null;
      throw err;
    });
  }
  return sourceImagePromise;
}

const rotatedUrlCache = new Map();
function rotatedIconUrl(img, deg) {
  if (rotatedUrlCache.has(deg)) return rotatedUrlCache.get(deg);
  const size = BOX * PIXEL_RATIO;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.translate(size / 2, size / 2);
  ctx.rotate((deg * Math.PI) / 180);
  const w = ICON_W * PIXEL_RATIO;
  const h = ICON_H * PIXEL_RATIO;
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  const url = canvas.toDataURL("image/png");
  rotatedUrlCache.set(deg, url);
  return url;
}

/**
 * Marker icon for the rider, rotated to `headingDeg` (compass degrees).
 * With no heading it falls back to the plain north-facing scooter.
 */
export function useRiderMarkerIcon(isLoaded, headingDeg) {
  const step = Number.isFinite(headingDeg)
    ? (Math.round(headingDeg / STEP_DEG) * STEP_DEG) % 360
    : null;
  // The scooter picture, once decoded (needed to draw rotated copies).
  const [img, setImg] = useState(null);

  useEffect(() => {
    if (!isLoaded || img) return undefined;
    let cancelled = false;
    loadSourceImage()
      .then((loaded) => {
        if (!cancelled) setImg(loaded);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isLoaded, img]);

  return useMemo(() => {
    if (!isLoaded || !window.google?.maps) return undefined;
    const { Size, Point } = window.google.maps;
    if (step == null || !img) {
      return {
        url: deliveryIcon,
        scaledSize: new Size(ICON_W, ICON_H),
        anchor: new Point(ICON_W / 2, ICON_H / 2),
      };
    }
    return {
      url: rotatedIconUrl(img, step),
      scaledSize: new Size(BOX, BOX),
      anchor: new Point(BOX / 2, BOX / 2),
    };
  }, [isLoaded, img, step]);
}
