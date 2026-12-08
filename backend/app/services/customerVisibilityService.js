import Seller from "../models/seller.js";
import { calculateDistance } from "../utils/helper.js";
import { buildKey, getOrSet, getTTL, delPattern } from "./cacheService.js";

const MAX_SELLER_SEARCH_DISTANCE_M = 100000;

export function parseCustomerCoordinates(query = {}) {
  const lat = Number(query.lat);
  const lng = Number(query.lng);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { valid: false, lat: null, lng: null };
  }

  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { valid: false, lat: null, lng: null };
  }

  return { valid: true, lat, lng };
}

/**
 * Round lat/lng to 4 decimal places (~11m precision) for cache key.
 * This groups nearby requests into the same cache bucket.
 */
function buildNearbySellersKey(lat, lng) {
  const rLat = Number(lat).toFixed(4);
  const rLng = Number(lng).toFixed(4);
  return buildKey("sellers", "nearby", `${rLat}:${rLng}`);
}

/**
 * Customers see a shop only when admin has it Active and the seller has it
 * Online. Shop lists are cached for a few minutes — call this after either
 * switch changes so customers see the change right away.
 */
export async function clearSellerVisibilityCaches() {
  await Promise.allSettled([
    delPattern(buildKey("sellers", "nearby", "*")),
    delPattern(buildKey("sellers", "nearby_all", "*")),
    delPattern(buildKey("sellers", "all_active_all")),
  ]);
}

export async function getNearbySellerIdsForCustomer(lat, lng) {
  const fetchFn = async () => {
    const sellers = await Seller.find({
      // Admin "Active" switch AND the seller's own Online switch.
      isActive: true,
      manuallyClosed: { $ne: true },
      location: {
        $near: {
          $geometry: {
            type: "Point",
            coordinates: [lng, lat],
          },
          $maxDistance: MAX_SELLER_SEARCH_DISTANCE_M,
        },
      },
    })
      .select("_id location serviceRadius")
      .lean();

    return sellers
      .filter((seller) => {
        const coords = seller?.location?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) return false;
        const [sellerLng, sellerLat] = coords;
        if (!Number.isFinite(sellerLat) || !Number.isFinite(sellerLng)) {
          return false;
        }
        const distanceKm = calculateDistance(lat, lng, sellerLat, sellerLng);
        return distanceKm <= (seller.serviceRadius || 5);
      })
      .map((seller) => String(seller._id));
  };

  return getOrSet(buildNearbySellersKey(lat, lng), fetchFn, getTTL("nearbySellers"));
}
