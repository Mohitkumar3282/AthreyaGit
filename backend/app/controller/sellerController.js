import Seller from "../models/seller.js";
import Transaction from "../models/transaction.js";
import { handleResponse, calculateDistance } from "../utils/helper.js";
import mongoose from "mongoose";
import { invalidateSellerName } from "../services/entityNameCache.js";
import { getShopStatus } from "../services/shopHoursService.js";
import { deleteSellerAccount } from "../services/accountDeletionService.js";
import { buildKey, getOrSet, getTTL } from "../services/cacheService.js";
import { clearSellerVisibilityCaches } from "../services/customerVisibilityService.js";
import {
  computeSellerTxnBalances,
  loadSellerTransactions,
} from "../services/seller/sellerEarningsAmount.js";

// Shops stay listed when closed; status is computed live from store timings
// (the cached rows may be up to a few minutes old).
const withShopStatus = (seller) => {
  const status = getShopStatus(seller);
  return { ...seller, isOpen: status.isOpen, closedMessage: status.closedMessage };
};

/* ===============================
   GET NEARBY SELLERS
================================ */
export const getNearbySellers = async (req, res) => {
  try {
    const { lat, lng } = req.query;

    if (!lat || !lng) {
      const cacheKey = buildKey("sellers", "all_active_all");
      const sellers = await getOrSet(
        cacheKey,
        async () => {
          return Seller.find({
            isActive: true,
            isVerified: true,
            manuallyClosed: { $ne: true }, // seller switched Offline
          }).lean();
        },
        getTTL("nearbySellers")
      );
      return handleResponse(
        res,
        200,
        "All active sellers fetched successfully",
        sellers.map(withShopStatus),
      );
    }

    const customerLat = Number(lat);
    const customerLng = Number(lng);

    const rLat = customerLat.toFixed(4);
    const rLng = customerLng.toFixed(4);
    const cacheKey = buildKey("sellers", "nearby_all", `${rLat}:${rLng}`);

    const nearbySellers = await getOrSet(
      cacheKey,
      async () => {
        const sellers = await Seller.find({
          isActive: true,
          isVerified: true,
          manuallyClosed: { $ne: true }, // seller switched Offline
          location: {
            $near: {
              $geometry: {
                type: "Point",
                coordinates: [customerLng, customerLat],
              },
              $maxDistance: 100000, // 100km max search area for performance
            },
          },
        }).lean();

        return sellers.filter((seller) => {
          const sellerLng = seller.location.coordinates[0];
          const sellerLat = seller.location.coordinates[1];
          const distance = calculateDistance(
            customerLat,
            customerLng,
            sellerLat,
            sellerLng,
          );

          // Add distance to seller object for frontend
          seller.distance = distance;

          return distance <= (seller.serviceRadius || 5);
        });
      },
      getTTL("nearbySellers")
    );

    return handleResponse(
      res,
      200,
      "Nearby sellers fetched successfully",
      nearbySellers.map(withShopStatus),
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   REQUEST WITHDRAWAL (Seller)
================================ */
export const requestWithdrawal = async (req, res) => {
  try {
    const sellerId = req.user.id;
    const { amount } = req.body;

    if (!amount || amount <= 0) {
      return handleResponse(res, 400, "Please enter a valid amount");
    }

    // 1. Calculate current available balance — same rule as the Earnings
    // page (order rows count only the seller's product share).
    const transactions = await loadSellerTransactions(sellerId);
    const { settledBalance, pendingPayouts } = computeSellerTxnBalances(transactions);

    const availableBalance = settledBalance - pendingPayouts;

    if (amount > availableBalance) {
      return handleResponse(
        res,
        400,
        `Insufficient balance. Available: ₹${availableBalance}`,
      );
    }

    // 2. Create Withdrawal Transaction
    // Withdrawals have negative amounts per the model comment
    const withdrawal = await Transaction.create({
      user: sellerId,
      userModel: "Seller",
      type: "Withdrawal",
      amount: -Math.abs(amount),
      status: "Pending",
      reference: `WDR-${Date.now()}`,
    });

    return handleResponse(
      res,
      201,
      "Withdrawal request submitted successfully",
      withdrawal,
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   GET SELLER PROFILE
================================ */
export const getSellerProfile = async (req, res) => {
  try {
    const seller = await Seller.findById(req.user.id);
    if (!seller || seller.deletedAt) {
      return handleResponse(res, 404, "Seller not found");
    }
    return handleResponse(
      res,
      200,
      "Seller profile fetched successfully",
      { ...seller.toObject(), shopStatus: getShopStatus(seller) },
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   UPDATE SELLER PROFILE
================================ */
export const updateSellerProfile = async (req, res) => {
  try {
    const {
      name, shopName, phone, address, locality, pincode, city, state, lat, lng, radius,
      shopBanner, shopLogo, shopGallery, storeFrontImage, storeInteriorImages,
      businessDescription, storeTimings, contactNumber, minimumOrderAmount,
      deliveryFee, freeDeliveryAbove, hygieneAssured, rating, reviewCount, isOpen, category, isActive
    } = req.body;

    // Find seller
    const seller = await Seller.findById(req.user.id);
    if (!seller) {
      return handleResponse(res, 404, "Seller not found");
    }

    // Update fields if provided
    if (name !== undefined) seller.name = name;
    if (shopName !== undefined) seller.shopName = shopName;
    if (phone !== undefined) seller.phone = phone;
    if (address !== undefined) seller.address = address;
    if (locality !== undefined) seller.locality = locality;
    if (pincode !== undefined) seller.pincode = pincode;
    if (city !== undefined) seller.city = city;
    if (state !== undefined) seller.state = state;
    if (category !== undefined) seller.category = category;

    // Extended fields
    if (shopBanner !== undefined) seller.shopBanner = shopBanner;
    if (shopLogo !== undefined) seller.shopLogo = shopLogo;
    if (shopGallery !== undefined) seller.shopGallery = shopGallery;
    if (storeFrontImage !== undefined) seller.storeFrontImage = storeFrontImage;
    if (storeInteriorImages !== undefined) seller.storeInteriorImages = storeInteriorImages;
    if (businessDescription !== undefined) seller.businessDescription = businessDescription;
    // storeTimings are controlled by admin and applied automatically; seller
    // edits to them are ignored. The seller's own Online/Offline switch
    // (sent as `isOpen`) pauses the shop: Offline hides it from customers
    // until the seller turns it back on. Opening hours still apply when Online.
    if (contactNumber !== undefined) seller.contactNumber = contactNumber;
    if (minimumOrderAmount !== undefined) seller.minimumOrderAmount = Number(minimumOrderAmount);
    // deliveryFee / freeDeliveryAbove are intentionally ignored: delivery
    // charges are controlled only by admin (Fees & Charges, distance based).
    if (hygieneAssured !== undefined) seller.hygieneAssured = Boolean(hygieneAssured);
    if (rating !== undefined) seller.rating = Number(rating);
    if (reviewCount !== undefined) seller.reviewCount = Number(reviewCount);
    if (isOpen !== undefined) {
      seller.manuallyClosed = !(isOpen === true || isOpen === "true");
    }
    seller.isOpen = getShopStatus(seller).isOpen;
    // `isActive` is the admin's switch (Admin -> Active Sellers): a seller
    // cannot activate their own shop, so it is ignored here.

    // Validate and update geo data
    if (lat !== undefined && lng !== undefined) {
      if (lat < -90 || lat > 90)
        return handleResponse(res, 400, "Invalid latitude");
      if (lng < -180 || lng > 180)
        return handleResponse(res, 400, "Invalid longitude");

      seller.location = {
        type: "Point",
        coordinates: [Number(lng), Number(lat)],
      };
    }

    if (radius !== undefined) {
      if (radius < 1 || radius > 100)
        return handleResponse(res, 400, "Radius must be between 1 and 100 km");
      seller.serviceRadius = Number(radius);
    }

    const updatedSeller = await seller.save();

    // Invalidate cached seller name in case shopName changed
    invalidateSellerName(req.user.id).catch((err) => {
      console.warn("[Seller] Name cache invalidation failed:", err.message);
    });

    // Invalidate cached shop lists so changes (e.g. Online/Offline) reflect
    // for customers immediately.
    clearSellerVisibilityCaches().catch((err) => {
      console.warn("[Seller] Cache invalidation failed:", err.message);
    });

    return handleResponse(
      res,
      200,
      "Profile updated successfully",
      { ...updatedSeller.toObject(), shopStatus: getShopStatus(updatedSeller) },
    );
  } catch (error) {
    // Handle duplicate phone error
    if (error.code === 11000) {
      return handleResponse(res, 400, "Phone number already in use");
    }
    return handleResponse(res, 500, error.message);
  }
};

/* DELETE MY ACCOUNT (seller) */
export const deleteMySellerAccount = async (req, res) => {
  try {
    const result = await deleteSellerAccount(req.user.id, req.body?.confirm);
    if (!result.ok) return handleResponse(res, result.status, result.message);
    return handleResponse(res, 200, "Your account has been deleted");
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};
