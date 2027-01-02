import handleResponse from "../../utils/helper.js";
import getPagination from "../../utils/pagination.js";
import Seller from "../../models/seller.js";
import Order from "../../models/order.js";
import Product from "../../models/product.js";
import { getShopStatus, parseStoreTimings } from "../../services/shopHoursService.js";
import { clearSellerVisibilityCaches } from "../../services/customerVisibilityService.js";
import {
  getActiveSellersData,
  getSellerLocationsData,
  getSellerOptions,
} from "../../services/admin/sellerDirectoryService.js";

export const getSellerLocations = async (req, res) => {
  try {
    const {
      q = "",
      category = "all",
      city = "all",
      lifecycle = "all",
      mapLimit: rawMapLimit = "500",
      sort = "orders_desc",
    } = req.query;

    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 25,
      maxLimit: 100,
    });

    const data = await getSellerLocationsData({
      q,
      category,
      city,
      lifecycle,
      mapLimit: rawMapLimit,
      sort,
      page,
      limit,
      skip,
    });

    return handleResponse(res, 200, "Seller locations fetched successfully", data);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const getActiveSellers = async (req, res) => {
  try {
    const { q = "", category = "all", sort = "recent" } = req.query;
    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 20,
      maxLimit: 100,
    });

    const data = await getActiveSellersData({
      q,
      category,
      sort,
      page,
      limit,
      skip,
    });

    return handleResponse(res, 200, "Active sellers fetched successfully", data);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const getSellers = async (req, res) => {
  try {
    const sellers = await getSellerOptions();
    return handleResponse(res, 200, "Sellers fetched", sellers);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const getSellerById = async (req, res) => {
  try {
    const { id } = req.params;
    const seller = await Seller.findById(id).lean();
    if (!seller) {
      return handleResponse(res, 404, "Seller not found");
    }

    // Get order stats for this seller
    const orderStatsArray = await Order.aggregate([
      { $match: { seller: seller._id } },
      {
        $group: {
          _id: "$seller",
          totalOrders: { $sum: 1 },
          deliveredOrders: {
            $sum: { $cond: [{ $and: [{ $eq: ["$status", "delivered"] }, { $ne: ["$workflowStatus", "CANCELLED"] }] }, 1, 0] }
          },
          cancelledOrders: {
            $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] }
          },
          pendingOrders: {
            $sum: {
              $cond: [
                { $in: ["$status", ["pending", "confirmed", "packed", "out_for_delivery"]] },
                1, 0
              ]
            }
          },
          totalRevenue: {
            $sum: {
              $cond: [
                // Revenue from delivered orders only.
                { $and: [{ $eq: ["$status", "delivered"] }, { $ne: ["$workflowStatus", "CANCELLED"] }] },
                { $ifNull: ["$pricing.total", 0] },
                0
              ]
            }
          }
        }
      }
    ]);

    const orderStats = orderStatsArray[0] || {
      totalOrders: 0,
      deliveredOrders: 0,
      cancelledOrders: 0,
      pendingOrders: 0,
      totalRevenue: 0
    };

    // Get product stats
    const productStatsArray = await Product.aggregate([
      { $match: { sellerId: seller._id } },
      {
        $group: {
          _id: "$sellerId",
          totalProducts: { $sum: 1 },
          activeProducts: {
            $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] }
          }
        }
      }
    ]);

    const productStats = productStatsArray[0] || {
      totalProducts: 0,
      activeProducts: 0
    };

    const joinedDate = new Date(seller.createdAt).toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric"
    });

    const responseData = {
      ...seller,
      id: String(seller._id),
      manuallyClosed: seller.manuallyClosed === true,
      isOpenNow: getShopStatus(seller).isOpen,
      joinedDate,
      walletBalance: seller.walletBalance || 0,
      totalOrders: orderStats.totalOrders,
      deliveredOrders: orderStats.deliveredOrders,
      cancelledOrders: orderStats.cancelledOrders,
      pendingOrders: orderStats.pendingOrders,
      totalRevenue: orderStats.totalRevenue,
      totalProducts: productStats.totalProducts,
      activeProducts: productStats.activeProducts,
      coords: {
        lat: seller.location?.coordinates[1] || 0,
        lng: seller.location?.coordinates[0] || 0
      }
    };

    return handleResponse(res, 200, "Seller details fetched successfully", responseData);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const updateSellerByAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;
    const seller = await Seller.findById(id);
    if (!seller) {
      return handleResponse(res, 404, "Seller not found");
    }

    // Apply updates
    Object.keys(updateData).forEach((key) => {
      if (updateData[key] !== undefined) {
        seller[key] = updateData[key];
      }
    });

    if (updateData.lat !== undefined && updateData.lng !== undefined) {
      seller.location = {
        type: "Point",
        coordinates: [Number(updateData.lng), Number(updateData.lat)],
      };
    }

    if (updateData.storeTimings !== undefined) {
      if (!parseStoreTimings(updateData.storeTimings)) {
        return handleResponse(res, 400, "Shop timings must look like '7:00 AM - 11:00 AM'");
      }
    }
    // Open/closed always follows the timings (never set by hand).
    seller.isOpen = getShopStatus(seller).isOpen;

    const updatedSeller = await seller.save();
    if (
      updateData.storeTimings !== undefined ||
      updateData.isActive !== undefined ||
      updateData.manuallyClosed !== undefined
    ) {
      // Shop lists are cached; refresh them so new hours / activation /
      // online-offline override apply to customers right away.
      await clearSellerVisibilityCaches();
    }
    return handleResponse(res, 200, "Seller updated successfully by admin", updatedSeller);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const deleteSellerByAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    const seller = await Seller.findById(id).select("_id");
    if (!seller) {
      return handleResponse(res, 404, "Seller not found");
    }

    // Orders still in flight would be orphaned - make the admin resolve them first.
    const openOrders = await Order.countDocuments({
      seller: seller._id,
      status: { $in: ["pending", "confirmed", "packed", "out_for_delivery"] },
    });
    if (openOrders > 0) {
      return handleResponse(
        res,
        409,
        `Seller has ${openOrders} open order(s). Complete or cancel them before deleting.`,
      );
    }

    // Orders, payouts and ledger entries are kept for financial records.
    await Product.deleteMany({ sellerId: seller._id });
    await Seller.deleteOne({ _id: seller._id });

    return handleResponse(res, 200, "Seller deleted permanently");
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const updateSellerCommission = async (req, res) => {
  try {
    const { mode, percentage, monthlyFee } = req.body || {};
    if (!["default", "percentage", "monthly_fee"].includes(mode)) {
      return handleResponse(res, 400, "mode must be default, percentage or monthly_fee");
    }
    const update = { "commission.mode": mode };
    if (mode === "percentage") {
      const pct = Number(percentage);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        return handleResponse(res, 400, "percentage must be between 0 and 100");
      }
      update["commission.percentage"] = pct;
    }
    if (mode === "monthly_fee") {
      const fee = Number(monthlyFee);
      if (!Number.isFinite(fee) || fee < 0) {
        return handleResponse(res, 400, "monthlyFee must be 0 or more");
      }
      update["commission.monthlyFee"] = fee;
    }
    const seller = await Seller.findByIdAndUpdate(
      req.params.id,
      { $set: update },
      { new: true },
    ).select("shopName commission");
    if (!seller) return handleResponse(res, 404, "Seller not found");
    return handleResponse(res, 200, "Platform charges updated", seller);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};
