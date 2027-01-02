import { useCallback, useEffect, useMemo, useRef, useState, memo } from "react";
import { GoogleMap, useJsApiLoader, Marker } from "@react-google-maps/api";
import { Crosshair, Loader2, LocateOff, MapPin, Maximize2, Navigation, RotateCw } from "lucide-react";
import customerPin from "@/assets/customer-pin.png";
import { deliveryApi } from "../services/deliveryApi";
import storePin from "@/assets/store-pin.png";
import { getCachedDeliveryPartnerLocation } from "../utils/deliveryLastLocation";
import { useLiveRiderLocation } from "../utils/useLiveRiderLocation";
import { useCompassHeading } from "../utils/useCompassHeading";
import { GOOGLE_MAPS_LIBRARIES, GOOGLE_MAPS_SCRIPT_ID } from "@/core/services/googleMapsLoader";
import { pickRiderFacing, useRiderMarkerIcon } from "@/shared/hooks/useRiderMarkerIcon";

const ROUTE_REFRESH_THRESHOLD_M = 150;
const ROUTE_REFRESH_INTERVAL_MS = 10 * 60 * 1000;
const ROUTE_REQUOTE_DRIFT_M = 400;
const ROUTE_REQUOTE_MIN_GAP_MS = 30 * 1000;
const RECENTER_INTERVAL_MS = 15000;
const RIDER_FOCUS_RADIUS_M = 500;
const LOCATION_POST_INTERVAL_MS = 5000;
// Rider counts as "on the route" within this distance of the drawn line.
const ON_ROUTE_TOLERANCE_M = 120;
// After the rider pans the map, stop auto-following for this long.
const USER_PAN_PAUSE_MS = 30 * 1000;
// Navigation view: street-level zoom that follows the rider.
const NAV_ZOOM = 17;
// Below this zoom Google hides most shop, landmark and street names. The
// auto-framed view never goes further out; only "Overview" shows the whole route.
const MIN_LABEL_ZOOM = 15;
const STREET_ZOOM = 16;
// Glide the bike between GPS fixes instead of jumping (ms).
const MARKER_GLIDE_MAX_MS = 1200;
// Jumps longer than this are not animated (e.g. first real fix after a cached one).
const MARKER_TELEPORT_M = 400;
// One tap on "Turn" turns the scooter this much.
const TURN_STEP_DEG = 45;

// Container style will be 100% to fill parent
const containerStyle = {
  width: "100%",
  height: "100%",
  minHeight: "200px",
};

/** GeoJSON [lng, lat] → { lat, lng } */
function coordsToLatLng(coords) {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const [lng, lat] = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

function distanceMeters(from, to) {
  if (!from || !to) return null;
  if (
    typeof from.lat !== "number" ||
    typeof from.lng !== "number" ||
    typeof to.lat !== "number" ||
    typeof to.lng !== "number" ||
    !Number.isFinite(from.lat) ||
    !Number.isFinite(from.lng) ||
    !Number.isFinite(to.lat) ||
    !Number.isFinite(to.lng)
  ) {
    return null;
  }

  const r = 6371000;
  const dLat = ((to.lat - from.lat) * Math.PI) / 180;
  const dLng = ((to.lng - from.lng) * Math.PI) / 180;
  const lat1 = (from.lat * Math.PI) / 180;
  const lat2 = (to.lat * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function destinationForPhase(order, phase) {
  const isReturn = order?.returnStatus && order.returnStatus !== "none";
  if (phase === "pickup") {
    if (isReturn) {
      const loc = order?.address?.location;
      if (
        loc &&
        typeof loc.lat === "number" &&
        typeof loc.lng === "number" &&
        Number.isFinite(loc.lat) &&
        Number.isFinite(loc.lng)
      ) {
        return { lat: loc.lat, lng: loc.lng };
      }
      return null;
    }
    // Athreya Express: go to the sender's address, not the anchor shop.
    if (order?.orderType === "custom_pickup") {
      const p = order?.pickupAddress?.location;
      return typeof p?.lat === "number" &&
        typeof p?.lng === "number" &&
        Number.isFinite(p.lat) &&
        Number.isFinite(p.lng)
        ? { lat: p.lat, lng: p.lng }
        : null;
    }
    return coordsToLatLng(order?.seller?.location?.coordinates);
  }
  if (isReturn) {
    return coordsToLatLng(order?.seller?.location?.coordinates);
  }
  const loc = order?.address?.location;
  if (
    loc &&
    typeof loc.lat === "number" &&
    typeof loc.lng === "number" &&
    Number.isFinite(loc.lat) &&
    Number.isFinite(loc.lng)
  ) {
    return { lat: loc.lat, lng: loc.lng };
  }
  return null;
}

/** Where the rider is heading in this phase, for the on-map address card. */
function destinationInfoForPhase(order, phase) {
  const isReturn = order?.returnStatus && order.returnStatus !== "none";
  const seller = order?.seller || {};
  const sellerAddress = [seller.shopName, seller.address].filter(Boolean).join(", ");
  const customer = order?.address || {};
  const customerAddress = [customer.address, customer.landmark].filter(Boolean).join(", ");

  if (phase === "pickup") {
    if (isReturn) return { title: "Pick up from customer", name: customer.name, address: customerAddress };
    if (order?.orderType === "custom_pickup") {
      const p = order?.pickupAddress || {};
      return {
        title: "Pick up from sender",
        name: p.name,
        address: [p.address, p.landmark].filter(Boolean).join(", "),
      };
    }
    return { title: "Pick up from store", name: seller.shopName, address: seller.address || sellerAddress };
  }
  if (isReturn) return { title: "Return to store", name: seller.shopName, address: seller.address || sellerAddress };
  return { title: "Deliver to customer", name: customer.name, address: customerAddress };
}

// Project onto each road segment so a long stretch cannot skip its next turn.
function nearestPathIndex(path, point) {
  const scale = Math.cos(point.lat * Math.PI / 180);
  let index = -1;
  let distance = Infinity;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i], b = path[i + 1];
    const dx = (b.lng() - a.lng()) * scale;
    const dy = b.lat() - a.lat();
    const lengthSq = dx * dx + dy * dy;
    if (!lengthSq) continue;
    const dot = (point.lng - a.lng()) * scale * dx + (point.lat - a.lat()) * dy;
    const t = Math.max(0, Math.min(1, dot / lengthSq));
    const d = distanceMeters({
      lat: a.lat() + t * dy,
      lng: a.lng() + t * (b.lng() - a.lng()),
    }, point);
    if (d != null && d <= distance) {
      distance = d;
      index = t === 1 ? i + 1 : i;
    }
  }
  return { index, distance };
}

/**
 * Live tracking map: rider + one road route from GET /orders/workflow/:orderId/route.
 * Uses a single native google.maps.Polyline (ref) so the React wrapper cannot leave
 * duplicate overlays. No geodesic rider→dest line — that caused a second “straight” path.
 */
const DeliveryTrackingMapComponent = ({
  orderId,
  phase,
  order,
  onRouteStatsChange,
  // Optional: show a "Navigate" button that opens the in-app full-screen map.
  onNavigate,
  // Optional heading for the address card (e.g. "Pick up from customer").
  destinationTitle,
  // "overview": whole route in view (order page). "navigate": full-screen,
  // street-level view that follows the rider like a navigation app.
  mode = "overview",
}) => {
  const isNavigate = mode === "navigate";
  const mapRef = useRef(null);
  const routePolylineRef = useRef(null);
  const [mapInstance, setMapInstance] = useState(null);
  const [routeData, setRouteData] = useState(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const lastFetchRef = useRef({ at: 0, phase: null, orderId: null });
  const routeOriginRef = useRef(null);
  const lastLocationPostRef = useRef(0);
  const locationInFlightRef = useRef(false);
  const locationAbortRef = useRef(null);
  const orderIdRef = useRef(orderId);
  orderIdRef.current = orderId;

  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";

  const { isLoaded, loadError } = useJsApiLoader({
    id: GOOGLE_MAPS_SCRIPT_ID,
    googleMapsApiKey: apiKey,
    libraries: GOOGLE_MAPS_LIBRARIES,
  });

  // Send the rider's position to the server (customer tracking), at most every 5s.
  const postFix = useCallback(({ lat, lng, accuracy, heading, speed }) => {
    const now = Date.now();
    if (now - lastLocationPostRef.current < LOCATION_POST_INTERVAL_MS) return;
    if (locationInFlightRef.current) return;
    lastLocationPostRef.current = now;
    locationInFlightRef.current = true;
    if (locationAbortRef.current) locationAbortRef.current.abort();
    const controller = new AbortController();
    locationAbortRef.current = controller;
    deliveryApi
      .postLocation(
        { lat, lng, accuracy, heading, speed, orderId: orderIdRef.current || null },
        { signal: controller.signal, timeout: 8000 },
      )
      .catch(() => {})
      .finally(() => {
        locationInFlightRef.current = false;
        if (locationAbortRef.current === controller) locationAbortRef.current = null;
      });
  }, []);

  const { rider, motion: gpsMotion, status: gpsStatus } = useLiveRiderLocation(postFix);
  // Kept in a ref so fetchRoute stays stable across GPS ticks.
  const riderRef = useRef(rider);
  riderRef.current = rider;

  useEffect(
    () => () => {
      if (locationAbortRef.current) {
        locationAbortRef.current.abort();
        locationAbortRef.current = null;
      }
      locationInFlightRef.current = false;
    },
    [],
  );

  const routeAbortRef = useRef(null);
  const routeInFlightRef = useRef(false);

  // `force` skips the "route is still fresh" check (used when the rider leaves the route).
  const fetchRoute = useCallback(async (force = false) => {
    const currentRider = riderRef.current;
    if (!orderId || !currentRider) return;
    if (routeInFlightRef.current) return;
    const now = Date.now();
    const sameRouteContext =
      lastFetchRef.current.phase === phase &&
      lastFetchRef.current.orderId === orderId;
    const originDrift =
      routeOriginRef.current && currentRider
        ? distanceMeters(routeOriginRef.current, currentRider)
        : null;

    if (
      force !== true &&
      sameRouteContext &&
      lastFetchRef.current.at &&
      now - lastFetchRef.current.at < ROUTE_REFRESH_INTERVAL_MS &&
      (originDrift === null || originDrift < ROUTE_REFRESH_THRESHOLD_M)
    ) {
      return;
    }

    lastFetchRef.current = { at: now, phase, orderId };
    routeInFlightRef.current = true;

    if (routeAbortRef.current) routeAbortRef.current.abort();
    const controller = new AbortController();
    routeAbortRef.current = controller;

    setRouteLoading(true);
    try {
      const res = await deliveryApi.getOrderRoute(orderId, {
        phase,
        originLat: currentRider.lat,
        originLng: currentRider.lng,
        _t: now,
      }, { signal: controller.signal });
      if (res.data?.success) {
        const nextRoute = res.data.result || res.data.data || null;
        setRouteData(nextRoute);
        routeOriginRef.current = { lat: currentRider.lat, lng: currentRider.lng };
      }
    } catch {
      setRouteData((prev) => prev || { degraded: true });
    } finally {
      routeInFlightRef.current = false;
      if (routeAbortRef.current === controller) routeAbortRef.current = null;
      setRouteLoading(false);
    }
  // Stable — uses riderRef so GPS ticks don't recreate this callback
  }, [orderId, phase]);

  useEffect(() => {
    setRouteData((prev) => (prev?.phase === phase ? prev : null));
    lastFetchRef.current = { at: 0, phase: null, orderId: null };
    routeOriginRef.current = null;
  }, [orderId, phase]);

  useEffect(() => {
    if (!rider) return undefined;
    fetchRoute();
    const iv = setInterval(fetchRoute, ROUTE_REFRESH_INTERVAL_MS);
    return () => {
      clearInterval(iv);
      if (routeAbortRef.current) {
        routeAbortRef.current.abort();
        routeAbortRef.current = null;
      }
      routeInFlightRef.current = false;
    };
  // rider in deps only to trigger initial fetch when location first becomes available
  // fetchRoute is stable (doesn't depend on rider state)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!rider, fetchRoute, phase, orderId]);

  // The ETA itself is kept live from GPS (see shared/utils/eta.js), so we only
  // pay for a fresh Directions quote when the rider has strayed far enough that
  // the drawn route + road ratio no longer describe where they are.
  useEffect(() => {
    if (!rider || !routeOriginRef.current) return;
    const drift = distanceMeters(routeOriginRef.current, rider);
    if (
      drift != null &&
      drift >= ROUTE_REQUOTE_DRIFT_M &&
      Date.now() - lastFetchRef.current.at > ROUTE_REQUOTE_MIN_GAP_MS
    ) {
      fetchRoute();
    }
  }, [rider, fetchRoute]);

  const isReturn = order?.returnStatus && order.returnStatus !== "none";
  // Use order address location, fall back to the destination resolved by the route API
  const dest = useMemo(() => {
    const fromOrder = destinationForPhase(order, phase);
    if (fromOrder) return fromOrder;
    // routeData may contain the resolved destination (set by backend geocode fallback)
    const rd = routeData?.destination;
    if (rd && typeof rd.lat === "number" && typeof rd.lng === "number") {
      return { lat: rd.lat, lng: rd.lng };
    }
    return null;
  }, [order, phase, routeData]);

  useEffect(() => {
    if (typeof onRouteStatsChange !== "function") return undefined;
    onRouteStatsChange({
      phase,
      rider,
      destination: dest,
      routeOrigin: routeData?.origin || routeOriginRef.current || null,
      routeDurationSeconds: Number(routeData?.duration) || null,
      routeDistanceMeters:
        Number(routeData?.distanceMeters ?? routeData?.distance) || null,
    });
    return undefined;
  }, [onRouteStatsChange, phase, rider, dest, routeData]);

  const decodedPath = useMemo(() => {
    const encoded = routeData?.polyline;
    if (!encoded || !isLoaded || !mapInstance) return null;
    try {
      const decode = window.google?.maps?.geometry?.encoding?.decodePath;
      if (!decode) return null;
      return decode(encoded);
    } catch {
      return null;
    }
  }, [routeData?.polyline, isLoaded, mapInstance]);

  /**
   * The part of the road route still ahead of the rider (Zomato-style: the line
   * shrinks as they ride). If the rider is off the route, the full route is
   * shown and a fresh one is requested (see effect below).
   */
  const { linePath, offRouteMeters } = useMemo(() => {
    if (!decodedPath?.length) return { linePath: [], offRouteMeters: null };
    if (!rider || !window.google?.maps) return { linePath: decodedPath, offRouteMeters: null };
    const { index, distance } = nearestPathIndex(decodedPath, rider);
    if (index < 0 || distance > ON_ROUTE_TOLERANCE_M) {
      return { linePath: decodedPath, offRouteMeters: distance };
    }
    const ahead = decodedPath.slice(index + 1);
    return {
      linePath: [new window.google.maps.LatLng(rider.lat, rider.lng), ...ahead],
      offRouteMeters: distance,
    };
  }, [decodedPath, rider]);

  // Re-route when the rider has clearly left the drawn route.
  useEffect(() => {
    if (offRouteMeters == null || offRouteMeters <= ON_ROUTE_TOLERANCE_M) return;
    if (Date.now() - lastFetchRef.current.at < ROUTE_REQUOTE_MIN_GAP_MS) return;
    fetchRoute(true);
  }, [offRouteMeters, fetchRoute]);

  const destinationInfo = useMemo(() => {
    const info = destinationInfoForPhase(order, phase);
    return destinationTitle ? { ...info, title: destinationTitle } : info;
  }, [order, phase, destinationTitle]);

  const [following, setFollowing] = useState(true);
  // Point the scooter where the rider really faces (see pickRiderFacing).
  const compassHeading = useCompassHeading();
  // Direction set by the rider with the "Turn" button, until they ride off.
  const [manualHeading, setManualHeading] = useState(null);
  useEffect(() => {
    if (gpsMotion.moving) setManualHeading(null);
  }, [gpsMotion.moving]);
  const riderHeading = useMemo(
    () =>
      pickRiderFacing({
        moving: gpsMotion.moving,
        travelHeading: gpsMotion.heading,
        manualHeading,
        compassHeading,
        path: linePath,
        rider,
        destination: dest,
      }),
    [linePath, rider, dest, gpsMotion.heading, gpsMotion.moving, manualHeading, compassHeading],
  );
  // Google image markers stay screen-aligned when the vector camera rotates.
  // Read the actual camera angle so raster fallback still shows true travel.
  const [cameraHeading, setCameraHeading] = useState(0);
  const followHeading = isNavigate && following && Number.isFinite(riderHeading)
    ? Math.round(riderHeading / 5) * 5 % 360
    : null;
  useEffect(() => {
    if (!mapInstance) return;
    const sync = () => setCameraHeading(mapInstance.getHeading() ?? 0);
    const orient = () => {
      if (followHeading != null && mapInstance.getRenderingType() === "VECTOR") mapInstance.setHeading(followHeading);
      sync();
    };
    const angle = mapInstance.addListener("heading_changed", sync);
    const renderer = mapInstance.addListener("renderingtype_changed", orient);
    orient();
    return () => {
      angle.remove();
      renderer.remove();
    };
  }, [mapInstance, followHeading]);
  const riderMarkerIcon = useRiderMarkerIcon(isLoaded,
    riderHeading == null ? null : (riderHeading - cameraHeading + 360) % 360,
  );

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

  // Only the first centre goes to <GoogleMap>: passing a centre that changes on
  // every GPS fix made the map snap back and fight the rider's own panning.
  // The camera effects below move the map from then on.
  const [initialCenter] = useState(
    () => riderRef.current || destinationForPhase(order, phase) || { lat: 20.5937, lng: 78.9629 },
  );

  const onMapLoad = useCallback((map) => {
    mapRef.current = map;
    setMapInstance(map);
  }, []);

  const focusOnRider500m = useCallback((map, riderLocation) => {
    if (!map || !window.google?.maps?.geometry?.spherical || !riderLocation) return;

    const center = new window.google.maps.LatLng(riderLocation.lat, riderLocation.lng);
    const bounds = new window.google.maps.LatLngBounds();
    [0, 90, 180, 270].forEach((heading) => {
      const edge = window.google.maps.geometry.spherical.computeOffset(
        center,
        RIDER_FOCUS_RADIUS_M,
        heading,
      );
      bounds.extend(edge);
    });
    map.fitBounds(bounds, 24);
  }, []);

  // Route line: a dark outline under a bright blue line (easier to see on a
  // phone in sunlight). Both overlays are created once and only their path is
  // updated as the rider moves, so there is never a second/stale line.
  const routeOutlineRef = useRef(null);
  useEffect(() => {
    if (!isLoaded || !mapInstance || !window.google?.maps) return undefined;
    routeOutlineRef.current = new window.google.maps.Polyline({
      strokeColor: "#1e3a8a",
      strokeOpacity: 0.9,
      strokeWeight: 9,
      map: mapInstance,
      zIndex: 9,
    });
    routePolylineRef.current = new window.google.maps.Polyline({
      strokeColor: "#2563eb",
      strokeOpacity: 1,
      strokeWeight: 5,
      map: mapInstance,
      zIndex: 10,
    });
    return () => {
      routeOutlineRef.current?.setMap(null);
      routePolylineRef.current?.setMap(null);
      routeOutlineRef.current = null;
      routePolylineRef.current = null;
    };
  }, [isLoaded, mapInstance]);

  useEffect(() => {
    const path = linePath?.length ? linePath : [];
    routeOutlineRef.current?.setPath(path);
    routePolylineRef.current?.setPath(path);
  }, [linePath]);

  // Rider marker: a native marker that glides between GPS fixes (a React
  // <Marker> re-rendered per frame would be far too heavy).
  const riderMarkerRef = useRef(null);
  const markerAnimRef = useRef(null);
  useEffect(() => {
    if (!isLoaded || !mapInstance || !window.google?.maps) return undefined;
    const marker = new window.google.maps.Marker({
      map: mapInstance,
      zIndex: 1000,
      title: "Your location",
      clickable: false,
      // A single, constantly moving marker renders smoother as a DOM image.
      optimized: false,
    });
    riderMarkerRef.current = marker;
    return () => {
      if (markerAnimRef.current) cancelAnimationFrame(markerAnimRef.current.frame);
      markerAnimRef.current = null;
      marker.setMap(null);
      riderMarkerRef.current = null;
    };
  }, [isLoaded, mapInstance]);

  useEffect(() => {
    if (riderMarkerIcon) riderMarkerRef.current?.setIcon(riderMarkerIcon);
  }, [riderMarkerIcon, mapInstance]);

  useEffect(() => {
    const marker = riderMarkerRef.current;
    if (!marker || !rider) return;
    const target = new window.google.maps.LatLng(rider.lat, rider.lng);
    const from = marker.getPosition();
    if (markerAnimRef.current) cancelAnimationFrame(markerAnimRef.current.frame);
    const jump = from
      ? distanceMeters({ lat: from.lat(), lng: from.lng() }, rider)
      : Infinity;
    if (!from || jump == null || jump > MARKER_TELEPORT_M || jump < 0.5) {
      marker.setPosition(target);
      markerAnimRef.current = null;
      return;
    }
    const now = performance.now();
    // Glide over roughly the time since the previous fix (capped).
    const duration = Math.min(
      MARKER_GLIDE_MAX_MS,
      Math.max(300, now - (markerAnimRef.current?.startedAt ?? now - MARKER_GLIDE_MAX_MS)),
    );
    const startLat = from.lat();
    const startLng = from.lng();
    const anim = { startedAt: now, frame: 0 };
    const attached = offRouteMeters != null && offRouteMeters <= ON_ROUTE_TOLERANCE_M;
    const step = (t) => {
      const k = Math.min(1, (t - now) / duration);
      const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; // ease in-out
      marker.setPosition(
        new window.google.maps.LatLng(
          startLat + (rider.lat - startLat) * e,
          startLng + (rider.lng - startLng) * e,
        ),
      );
      if (attached) {
        for (const line of [routeOutlineRef.current, routePolylineRef.current]) {
          const path = line?.getPath();
          if (path?.getLength()) path.setAt(0, marker.getPosition());
        }
      }
      if (k < 1) anim.frame = requestAnimationFrame(step);
    };
    anim.frame = requestAnimationFrame(step);
    markerAnimRef.current = anim;
    return () => cancelAnimationFrame(anim.frame);
  }, [rider, mapInstance, offRouteMeters]);

  // Remaining distance along the road (shrinks as the rider moves).
  const remainingMeters = useMemo(() => {
    if (routeData?.degraded) return null;
    const spherical = window.google?.maps?.geometry?.spherical;
    if (
      spherical &&
      linePath?.length > 1 &&
      offRouteMeters != null &&
      offRouteMeters <= ON_ROUTE_TOLERANCE_M
    ) {
      return spherical.computeLength(linePath);
    }
    const quoted = Number(routeData?.distanceMeters ?? routeData?.distance);
    return Number.isFinite(quoted) && quoted > 0 ? quoted : null;
  }, [linePath, offRouteMeters, routeData]);

  // Camera.
  //  - navigate: street-level, follows the rider on every fix (like Zomato /
  //    Google Maps navigation). Dragging the map pauses following until the
  //    rider taps "Re-centre".
  //  - overview: rider + remaining route + destination stay in view; re-fits
  //    when the rider leaves the visible area, and every 15s.
  const userPannedAtRef = useRef(0);

  useEffect(() => {
    if (!mapInstance || !window.google?.maps) return undefined;
    const listener = mapInstance.addListener("dragstart", () => {
      userPannedAtRef.current = Date.now();
      setFollowing(false);
    });
    return () => listener.remove();
  }, [mapInstance]);

  // Overview mode resumes following by itself after a pause.
  useEffect(() => {
    if (following || isNavigate) return undefined;
    const id = setTimeout(() => setFollowing(true), USER_PAN_PAUSE_MS);
    return () => clearTimeout(id);
  }, [following, isNavigate]);

  const fitRouteInView = useCallback((wholeRoute = false) => {
    const map = mapRef.current;
    if (!map || !window.google?.maps) return;
    const points = [...(linePath || [])];
    if (rider) points.push(new window.google.maps.LatLng(rider.lat, rider.lng));
    if (dest) points.push(new window.google.maps.LatLng(dest.lat, dest.lng));
    if (points.length < 2) {
      if (rider) focusOnRider500m(map, rider);
      return;
    }
    const bounds = new window.google.maps.LatLngBounds();
    points.forEach((p) => bounds.extend(p));
    // Extra top padding leaves room for the address card.
    map.fitBounds(bounds, { top: 110, right: 40, bottom: 48, left: 40 });
    if (wholeRoute) return;
    const keepStreetLevel = () => {
      if ((map.getZoom() ?? 0) >= MIN_LABEL_ZOOM) return;
      map.panTo(rider || dest);
      map.setZoom(STREET_ZOOM);
    };
    keepStreetLevel();
    // fitBounds may finish its zoom a moment later.
    window.google.maps.event.addListenerOnce(map, "idle", keepStreetLevel);
  }, [linePath, rider, dest, focusOnRider500m]);

  const fitRouteInViewRef = useRef(fitRouteInView);
  fitRouteInViewRef.current = fitRouteInView;

  const followRider = useCallback((snapZoom = false) => {
    const map = mapRef.current;
    const r = riderRef.current;
    if (!map || !r) return;
    if (snapZoom || (map.getZoom() ?? 0) < NAV_ZOOM - 2) map.setZoom(NAV_ZOOM);
    map.panTo(r);
  }, []);

  // Navigate: follow on every fix.
  useEffect(() => {
    if (!isNavigate || !following || !rider || !mapInstance) return;
    followRider(false);
  }, [isNavigate, following, rider, mapInstance, followRider]);

  // Overview: fit when the route (or destination) first appears / changes.
  useEffect(() => {
    if (isNavigate) return;
    fitRouteInViewRef.current();
  }, [isNavigate, decodedPath, dest?.lat, dest?.lng, mapInstance]);

  // Overview: re-fit as soon as the rider is about to leave the visible area.
  useEffect(() => {
    if (isNavigate || !following || !rider || !mapInstance) return;
    const bounds = mapInstance.getBounds?.();
    if (!bounds) return;
    const ne = bounds.getNorthEast();
    const sw = bounds.getSouthWest();
    const padLat = (ne.lat() - sw.lat()) * 0.12;
    const padLng = (ne.lng() - sw.lng()) * 0.12;
    const inside =
      rider.lat < ne.lat() - padLat &&
      rider.lat > sw.lat() + padLat &&
      rider.lng < ne.lng() - padLng &&
      rider.lng > sw.lng() + padLng;
    if (!inside) fitRouteInViewRef.current();
  }, [isNavigate, following, rider, mapInstance]);

  // Overview: and keep the remaining route framed periodically.
  useEffect(() => {
    if (!isLoaded || isNavigate || !following) return undefined;
    const id = setInterval(() => fitRouteInViewRef.current(), RECENTER_INTERVAL_MS);
    return () => clearInterval(id);
  }, [isLoaded, isNavigate, following]);

  const recenter = useCallback(() => {
    userPannedAtRef.current = 0;
    setFollowing(true);
    if (isNavigate) followRider(true);
    else fitRouteInViewRef.current();
  }, [isNavigate, followRider]);

  const showOverview = useCallback(() => {
    setFollowing(false);
    fitRouteInViewRef.current(true);
  }, []);

  const followingRef = useRef(following);
  followingRef.current = following;
  const isNavigateRef = useRef(isNavigate);
  isNavigateRef.current = isNavigate;

  // Add resize observer to handle dynamic height changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !window.google) return undefined;

    const handleResize = () => {
      window.google.maps.event.trigger(map, 'resize');
      // Re-frame after a size change (unless the rider is looking around).
      try {
        if (!followingRef.current) return;
        if (isNavigateRef.current) {
          const r = riderRef.current;
          if (r) map.panTo(r);
        } else {
          fitRouteInViewRef.current();
        }
      } catch {
        /* ignore */
      }
    };

    // Listen for window resize events
    window.addEventListener('resize', handleResize);

    // Create a resize observer for the map container
    const mapContainer = map.getDiv()?.parentElement;
    let resizeObserver;

    if (mapContainer && window.ResizeObserver) {
      resizeObserver = new ResizeObserver(() => {
        handleResize();
      });
      resizeObserver.observe(mapContainer);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
    };
  // Only re-attach when the map changes; GPS ticks must not re-trigger a fit.
  }, [mapInstance]);

  if (!apiKey) {
    return (
      <div className="relative w-full h-48 bg-slate-100 rounded-2xl flex items-center justify-center text-center px-4">
        <p className="text-[14px] text-slate-700">
          Set <code className="font-mono">VITE_GOOGLE_MAPS_API_KEY</code> to show live
          tracking.
        </p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="relative w-full h-48 bg-rose-50 rounded-2xl flex items-center justify-center text-[14px] text-rose-700 px-4">
        Map failed to load. Check the API key and billing.
      </div>
    );
  }

  if (!isLoaded) {
    return (
      <div className="relative w-full h-48 bg-slate-50 rounded-2xl flex items-center justify-center">
        <Loader2 className="animate-spin text-primary" size={28} />
      </div>
    );
  }

  return (
    <div className="relative w-full h-full overflow-hidden bg-slate-100">
      <GoogleMap
        mapContainerStyle={containerStyle}
        center={initialCenter}
        zoom={isNavigate ? NAV_ZOOM : 14}
        onLoad={onMapLoad}
        options={{
          renderingType: isNavigate ? "VECTOR" : "RASTER",
          headingInteractionEnabled: false,
          tiltInteractionEnabled: false,
          tilt: 0,
          disableDefaultUI: true,
          zoomControl: true,
          gestureHandling: "greedy",
          clickableIcons: false,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
        }}
      >
        {dest && (
          <Marker
            position={dest}
            title={
              phase === "pickup"
                ? isReturn
                  ? "Pickup (customer)"
                  : order?.orderType === "custom_pickup"
                    ? "Pickup (sender)"
                    : "Pickup (store)"
                : isReturn
                  ? "Drop (seller)"
                  : "Drop (customer)"
            }
            icon={
              phase === "pickup"
                ? isReturn || order?.orderType === "custom_pickup"
                  ? customerMarkerIcon
                  : storeMarkerIcon
                : isReturn
                  ? storeMarkerIcon
                  : customerMarkerIcon
            }
          />
        )}
      </GoogleMap>
      {/* Where the rider is heading (Zomato-style address card) */}
      {destinationInfo?.address && (
        <div className="absolute top-2 left-2 right-2 flex items-start gap-2 rounded-xl border border-slate-200 bg-white/95 p-2.5 shadow-md backdrop-blur">
          <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-black uppercase tracking-wider text-slate-500">
              {destinationInfo.title}
              {remainingMeters != null
                ? remainingMeters < 1000
                  ? ` · ${Math.max(0, Math.round(remainingMeters / 10) * 10)} m`
                  : ` · ${(remainingMeters / 1000).toFixed(1)} km`
                : ""}
            </p>
            {destinationInfo.name && (
              <p className="truncate text-sm font-bold text-slate-900">{destinationInfo.name}</p>
            )}
            <p className="line-clamp-2 text-xs leading-snug text-slate-600">{destinationInfo.address}</p>
          </div>
          {/* In-app navigation only: never hand the rider off to an external maps app. */}
          {typeof onNavigate === "function" && dest && (
            <button
              type="button"
              onClick={onNavigate}
              className="flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-2 text-xs font-bold text-white"
            >
              <Navigation className="h-3.5 w-3.5" /> Navigate
            </button>
          )}
        </div>
      )}
      {/* Map controls: back to following the rider / see the whole route. */}
      <div className="absolute bottom-24 right-2 flex flex-col gap-2">
        {!following && (
          <button
            type="button"
            onClick={recenter}
            className="flex items-center gap-1.5 rounded-full bg-blue-600 px-3.5 py-2.5 text-xs font-bold text-white shadow-lg"
          >
            <Crosshair className="h-4 w-4" /> Re-centre
          </button>
        )}
        {isNavigate && following && (
          <button
            type="button"
            onClick={showOverview}
            className="flex items-center gap-1.5 rounded-full bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700 shadow-lg border border-slate-200"
          >
            <Maximize2 className="h-4 w-4" /> Overview
          </button>
        )}
      </div>
      {/* Standing still: the rider can turn the scooter by hand. While riding
          it follows the real direction of travel. */}
      {isNavigate && rider && !gpsMotion.moving && (
        <div className="absolute bottom-24 left-2 flex flex-col items-start gap-2">
          {manualHeading != null && (
            <button
              type="button"
              onClick={() => setManualHeading(null)}
              className="rounded-full border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700 shadow-lg"
            >
              Auto
            </button>
          )}
          <button
            type="button"
            onClick={() => setManualHeading(((riderHeading ?? 0) + TURN_STEP_DEG) % 360)}
            className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-bold text-slate-700 shadow-lg"
          >
            <RotateCw className="h-4 w-4" /> Turn
          </button>
        </div>
      )}
      {gpsStatus !== "ok" && (
        <div className="absolute bottom-2 left-2 right-28 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50/95 px-2.5 py-1.5 text-xs font-semibold text-amber-900 shadow-sm">
          <LocateOff className="h-4 w-4 shrink-0" />
          {gpsStatus === "denied"
            ? "Location is off. Allow location for this app to update your position."
            : "Waiting for GPS… move to open sky if this stays."}
        </div>
      )}
      <div className="absolute bottom-2 right-2 bg-white/95 backdrop-blur px-2 py-1 rounded-md text-[13.5px] text-slate-600 font-bold border border-slate-200 shadow-sm">
        {routeLoading ? "Updating route…" : isNavigate ? "Navigation" : "Tracking View"}
      </div>
      {routeData?.degraded && (
        <div className="absolute top-24 left-2 bg-amber-50/95 text-amber-900 text-[13.5px] px-2 py-1 rounded border border-amber-200 max-w-[85%] leading-snug">
          Route unavailable right now. Check that <strong>Routes API</strong> is
          enabled for the backend <span className="font-mono">GOOGLE_MAPS_API_KEY</span>{" "}
          (billing on). The server log shows Google&apos;s exact error.
        </div>
      )}
    </div>
  );
}


// Memoized export to prevent unnecessary re-renders and reduce Google Maps API costs
const DeliveryTrackingMap = memo(DeliveryTrackingMapComponent, (prevProps, nextProps) => {
  // Only re-render if these props actually change
  const destPrev = destinationForPhase(prevProps.order, prevProps.phase);
  const destNext = destinationForPhase(nextProps.order, nextProps.phase);

  return (
    prevProps.orderId === nextProps.orderId &&
    prevProps.phase === nextProps.phase &&
    prevProps.mode === nextProps.mode &&
    destPrev?.lat === destNext?.lat &&
    destPrev?.lng === destNext?.lng
  );
});

DeliveryTrackingMap.displayName = 'DeliveryTrackingMap';

export default DeliveryTrackingMap;
