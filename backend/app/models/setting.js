import mongoose from "mongoose";
import {
    ALL_DELIVERY_PRICING_MODES,
    ALL_HANDLING_FEE_STRATEGIES,
} from "../constants/finance.js";
import { ALL_COIN_CREDIT_TRIGGERS } from "../constants/coins.js";

const settingSchema = new mongoose.Schema(
    {
        // General
        appName: {
            type: String,
            default: "Athreya Delivery Athreya Delivery",
        },
        supportEmail: {
            type: String,
            default: "support@Athreya Delivery.com",
        },
        supportPhone: {
            type: String,
            default: "",
        },
        whatsappNumber: {
            type: String,
            default: "",
        },
        currencySymbol: {
            type: String,
            default: "₹",
        },
        currencyCode: {
            type: String,
            default: "INR",
        },
        timezone: {
            type: String,
            default: "Asia/Kolkata",
        },

        // Branding
        logoUrl: String,
        faviconUrl: String,
        primaryColor: {
            type: String,
            default: "#0ea5e9",
        },
        secondaryColor: {
            type: String,
            default: "#64748b",
        },

        // Legal
        companyName: String,
        taxId: String,
        address: String,

        // Social
        facebook: String,
        twitter: String,
        instagram: String,
        linkedin: String,
        youtube: String,

        // Apps
        playStoreLink: String,
        appStoreLink: String,

        // SEO
        metaTitle: String,
        metaDescription: String,
        metaKeywords: String,
        keywords: [{ type: String }], // Array for structured SEO keywords

        // Optional: multi-tenant (null = default tenant)
        tenantId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null,
            index: true,
        },

        // Returns / logistics configuration
        returnDeliveryCommission: {
            // Flat amount per return pickup, paid by seller
            type: Number,
            default: 0,
        },

        /**
         * Finance / delivery pricing rules (single source of truth).
         * Existing keys are kept for backward compatibility.
         */
        deliveryPricingMode: {
            type: String,
            enum: ALL_DELIVERY_PRICING_MODES,
            default: "distance_based",
        },
        pricingMode: {
            type: String,
            enum: ALL_DELIVERY_PRICING_MODES,
            default: "distance_based",
        },
        customerBaseDeliveryFee: {
            type: Number,
            default: 30,
            min: 0,
        },
        riderBasePayout: {
            type: Number,
            default: 30,
            min: 0,
        },
        baseDeliveryCharge: {
            type: Number,
            default: 30,
            min: 0,
        },
        baseDistanceCapacityKm: {
            type: Number,
            default: 0.5,
            min: 0,
        },
        incrementalKmSurcharge: {
            type: Number,
            default: 10,
            min: 0,
        },
        // Charged once per ADDITIONAL shop in a multi-shop checkout. The first
        // shop pays the full delivery fee; extra pickup stops cost only this.
        multiShopPickupFee: {
            type: Number,
            default: 5,
            min: 0,
        },
        deliveryPartnerRatePerKm: {
            type: Number,
            default: 5,
            min: 0,
        },
        fleetCommissionRatePerKm: {
            type: Number,
            default: 5,
            min: 0,
        },
        fixedDeliveryFee: {
            type: Number,
            default: 30,
            min: 0,
        },
        handlingFeeStrategy: {
            type: String,
            enum: ALL_HANDLING_FEE_STRATEGIES,
            default: "highest_category_fee",
        },
        platformFee: {
            type: Number,
            default: 0,
            min: 0,
        },
        freeDeliveryThreshold: {
            type: Number,
            default: 0,
            min: 0,
        },
        codEnabled: {
            type: Boolean,
            default: true,
        },
        onlineEnabled: {
            type: Boolean,
            default: true,
        },
        lowStockAlertsEnabled: {
            type: Boolean,
            default: true,
        },
        adminOrderSmsEnabled: {
            type: Boolean,
            default: true,
        },
        adminOrderSmsNumber: {
            type: String,
            default: "",
        },

        /**
         * Dynamic delivery-time estimation coefficients.
         * Consumed by `services/deliveryEtaService.js`; every checkout
         * preview re-derives the customer-facing ETA from the same
         * seller-to-address distance the delivery fee is priced on.
         */
        deliveryEta: {
            enabled: { type: Boolean, default: true },
            // Picking, packing and handover buffer applied to every order.
            basePrepMinutes: { type: Number, default: 10, min: 0 },
            // Travel time added per kilometre of seller -> address distance.
            minutesPerKm: { type: Number, default: 3, min: 0 },
            // Extra picking time per cart line (0 disables the term).
            minutesPerItem: { type: Number, default: 0, min: 0 },
            // Floor / ceiling on the quoted lower bound.
            minMinutes: { type: Number, default: 10, min: 1 },
            maxMinutes: { type: Number, default: 180, min: 1 },
            // Width of the quoted window: max = min + spread.
            rangeSpreadMinutes: { type: Number, default: 5, min: 0 },
            // Added per EXTRA store in the same order, for store-to-store
            // pickup routing. Defaults give 1 shop 10-15, 2 shops 15-25,
            // 3 shops 20-35 for a nearby basket.
            extraShopMinMinutes: { type: Number, default: 5, min: 0 },
            extraShopMaxMinutes: { type: Number, default: 10, min: 0 },
        },

        /**
         * Athreya Express fare table (Home / Shop / Cargo / Rider requests).
         * Consumed by `services/finance/expressFareService.js`, which is the
         * single place the customer quote, the charged amount and the rider
         * payout are all derived — so what the customer sees is what they pay.
         * Values are normalised on read, so a partial / missing document is safe.
         */
        expressFare: {
            // Off = express bookings fall back to the platform-wide delivery
            // fee (Fees & Charges). Per-service availability below still applies.
            enabled: { type: Boolean, default: true },
            baseFare: { type: Number, default: 30, min: 0 },
            baseDistanceKm: { type: Number, default: 1, min: 0 },
            perKmRate: { type: Number, default: 10, min: 0 },
            minimumFare: { type: Number, default: 30, min: 0 },
            // Manual demand lever: 1 = off, 1.5 = +50% on the fare.
            surgeMultiplier: { type: Number, default: 1, min: 1, max: 5 },
            nightCharge: {
                enabled: { type: Boolean, default: false },
                startHour: { type: Number, default: 22, min: 0, max: 23 },
                endHour: { type: Number, default: 6, min: 0, max: 23 },
                amount: { type: Number, default: 20, min: 0 },
            },
            // Flat add-on per weight band the customer picks at booking.
            weightSurcharge: {
                upTo1Kg: { type: Number, default: 0, min: 0 },
                kg1To3: { type: Number, default: 0, min: 0 },
                kg3To5: { type: Number, default: 0, min: 0 },
                kg5To10: { type: Number, default: 0, min: 0 },
                kg10Plus: { type: Number, default: 0, min: 0 },
                kg25Plus: { type: Number, default: 0, min: 0 },
            },
            services: {
                home_to_home: {
                    enabled: { type: Boolean, default: true },
                    serviceFee: { type: Number, default: 0, min: 0 },
                    baseFare: { type: Number, default: null, min: 0 },
                    baseDistanceKm: { type: Number, default: null, min: 0 },
                    perKmRate: { type: Number, default: null, min: 0 },
                    minimumFare: { type: Number, default: null, min: 0 },
                },
                shop_to_home: {
                    enabled: { type: Boolean, default: true },
                    serviceFee: { type: Number, default: 0, min: 0 },
                    baseFare: { type: Number, default: null, min: 0 },
                    baseDistanceKm: { type: Number, default: null, min: 0 },
                    perKmRate: { type: Number, default: null, min: 0 },
                    minimumFare: { type: Number, default: null, min: 0 },
                },
                cargo_to_home: {
                    enabled: { type: Boolean, default: true },
                    serviceFee: { type: Number, default: 0, min: 0 },
                    baseFare: { type: Number, default: null, min: 0 },
                    baseDistanceKm: { type: Number, default: null, min: 0 },
                    perKmRate: { type: Number, default: null, min: 0 },
                    minimumFare: { type: Number, default: null, min: 0 },
                },
                rider_delivery: {
                    enabled: { type: Boolean, default: true },
                    serviceFee: { type: Number, default: 0, min: 0 },
                    baseFare: { type: Number, default: null, min: 0 },
                    baseDistanceKm: { type: Number, default: null, min: 0 },
                    perKmRate: { type: Number, default: null, min: 0 },
                    minimumFare: { type: Number, default: null, min: 0 },
                },
            },
            schedule: {
                instantEnabled: { type: Boolean, default: true },
                scheduleEnabled: { type: Boolean, default: true },
                minLeadMinutes: { type: Number, default: 30, min: 0 },
                maxDaysAhead: { type: Number, default: 0, min: 0 },
                windowStart: { type: String, default: "07:00" },
                windowEnd: { type: String, default: "22:00" },
            },
            maxDistanceKm: { type: Number, default: 0, min: 0 },
            distanceFactor: { type: Number, default: 1, min: 1, max: 3 },
            eta: {
                basePrepMinutes: { type: Number, default: 10, min: 0 },
                minutesPerKm: { type: Number, default: 3, min: 0 },
                rangeSpreadMinutes: { type: Number, default: 5, min: 0 },
                minMinutes: { type: Number, default: 10, min: 1 },
                maxMinutes: { type: Number, default: 180, min: 1 },
            },
            rider: {
                basePayout: { type: Number, default: 30, min: 0 },
                perKmPayout: { type: Number, default: 5, min: 0 },
                // % of weight / service / night / surge add-ons passed to the rider.
                surchargeSharePercent: { type: Number, default: 100, min: 0, max: 100 },
            },
            updatedAt: { type: Date },
            updatedBy: { type: String },
        },

        /**
         * Wallet Cashback — the retention loop.
         * Consumed by `services/walletCashbackService.js`. A percentage of
         * each delivered order's customer savings is credited to the
         * customer's rupee Wallet, which is spendable at checkout.
         */
        walletCashback: {
            // OFF by default: Athreya Coins (below) is the live retention loop,
            // and at 1 coin per ₹1 saved with a coin worth a paisa it already
            // returns 1% of savings. Running both would reward the same
            // savings twice.
            enabled: { type: Boolean, default: false },
            // Percentage of realised savings credited back (1% => ₹100 saved
            // returns ₹1).
            ratePercent: { type: Number, default: 1, min: 0, max: 100 },
            // Skip credits smaller than this instead of writing dust rows.
            minCashbackAmount: { type: Number, default: 0.01, min: 0 },
            // 0 = uncapped.
            maxCashbackPerOrder: { type: Number, default: 0, min: 0 },
        },

        /**
         * Athreya Coins — the customer-facing loyalty wallet.
         *
         *   "Every ₹1 you save = 1 Paisa Coin"
         *   ₹100 saved -> 100 coins -> ₹1 at checkout
         *
         * Coins are earned on delivery and spent at checkout. See
         * `services/coinsService.js`.
         */
        athreyaCoins: {
            enabled: { type: Boolean, default: true },
            // Coins minted per rupee of realised savings (MRP discount + coupon). ₹100 saved = 1,000 coins (10 coins / ₹1).
            coinsPerRupeeSaved: { type: Number, default: 10, min: 0 },
            // Rupee value of one coin. 1,000 coins = ₹1.00 (1 coin = ₹0.001).
            rupeeValuePerCoin: { type: Number, default: 0.001, min: 0 },
            // Smallest redemption allowed in a single checkout.
            minRedeemCoins: { type: Number, default: 1, min: 0 },
            // Ceiling on how much of an order payable coins may settle.
            maxRedeemPercentOfOrder: { type: Number, default: 100, min: 0, max: 100 },
            // 0 = uncapped.
            maxEarnPerOrder: { type: Number, default: 0, min: 0 },
            // DELIVERY (default) or PLACEMENT.
            creditOn: {
                type: String,
                enum: ALL_COIN_CREDIT_TRIGGERS,
                default: "DELIVERY",
            },
        },
        /**
         * Rider incentive rules (daily targets, peak hours, weekly bonus, rain,
         * breaks). Consumed by services/delivery/riderIncentiveService.js, which
         * normalises/defaults every field, so a partial doc is safe.
         */
        riderIncentives: { type: mongoose.Schema.Types.Mixed, default: undefined },

        productApproval: {
            sellerCreateRequiresApproval: {
                type: Boolean,
                default: false,
            },
            sellerEditRequiresApproval: {
                type: Boolean,
                default: false,
            },
        },
        dailyNeeds: {
            fruits: String,
            vegetables: String,
            chicken: String,
            mutton: String,
            eggs: String,
        },
        dailyNeedsCategoryIds: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: "Category"
        }],
        // Cargo / bus-stand pickup points customers choose from (Express > Cargo).
        // Empty = the app's built-in list.
        cargoPoints: {
            type: [
                {
                    id: { type: String },
                    name: { type: String },
                    loc: { type: String, default: "" },
                    enabled: { type: Boolean, default: true },
                }
            ],
            default: [],
        },
        parcelCategories: {
            type: [
                {
                    id: { type: String },
                    label: { type: String },
                    telugu: { type: String, default: "" },
                    icon: { type: String, default: "📦" },
                    enabled: { type: Boolean, default: true },
                }
            ],
            default: [
                { id: "docs", label: "Documents / Papers", telugu: "పత్రాలు", icon: "📄", enabled: true },
                { id: "clothes", label: "Clothes / Laundry", telugu: "బట్టలు", icon: "👕", enabled: true },
                { id: "food", label: "Home Food / Tiffin", telugu: "ఇంటి భోజనం / టిఫిన్", icon: "🍱", enabled: true },
                { id: "electronics", label: "Electronics / Cables", telugu: "ఎలక్ట్రానిక్స్", icon: "📱", enabled: true },
                { id: "box", label: "Carton / Gift Box", telugu: "బాక్స్ / గిఫ్ట్", icon: "📦", enabled: true },
                { id: "other", label: "Other Permitted Item", telugu: "ఇతర వస్తువులు", icon: "✨", enabled: true },
            ],
        },
        riderTaskTypes: {
            type: [
                {
                    id: { type: String },
                    label: { type: String },
                    telugu: { type: String, default: "" },
                    icon: { type: String, default: "🛵" },
                    enabled: { type: Boolean, default: true },
                }
            ],
            default: [
                { id: "keys", label: "Deliver Keys", telugu: "తాళాలు డెలివరీ", icon: "🔑", enabled: true },
                { id: "docs", label: "Documents / Xerox", telugu: "డాక్యుమెంట్లు / జిరాక్స్", icon: "📄", enabled: true },
                { id: "tiffin", label: "Lunch Box / Tiffin", telugu: "లంచ్ బాక్స్ / టిఫిన్", icon: "🍱", enabled: true },
                { id: "errand", label: "Pickup & Drop Errand", telugu: "పికప్ & డ్రాప్ పని", icon: "🛵", enabled: true },
                { id: "other", label: "Custom Local Task", telugu: "ఇతర స్థానిక పని", icon: "📝", enabled: true },
            ],
        },

        /**
         * Service Area Control — admin-managed list of villages / pincodes
         * where Athreya Delivery is active. If the array is empty (or every
         * entry is disabled), the platform is open to all locations.
         */
        serviceAreas: {
            type: [
                {
                    id:        { type: String },
                    name:      { type: String },          // e.g. "Aswapuram"
                    pincode:   { type: String, default: "" }, // e.g. "507301"
                    radiusKm:  { type: Number, default: 0 },  // Max delivery radius in km (0 = unlimited within area)
                    latitude:  { type: Number, default: null },
                    longitude: { type: Number, default: null },
                    enabled:   { type: Boolean, default: true },
                    note:      { type: String, default: "" }, // admin memo / details
                }
            ],
            default: [],
        },
    },
    {
        timestamps: true,
    }
);

settingSchema.pre("save", function syncFinanceAliases(next) {
    if (!this.pricingMode && this.deliveryPricingMode) {
        this.pricingMode = this.deliveryPricingMode;
    }
    if (!this.deliveryPricingMode && this.pricingMode) {
        this.deliveryPricingMode = this.pricingMode;
    }

    if (this.baseDeliveryCharge == null) {
        this.baseDeliveryCharge = this.customerBaseDeliveryFee ?? 30;
    }
    if (this.customerBaseDeliveryFee == null) {
        this.customerBaseDeliveryFee = this.baseDeliveryCharge ?? 30;
    }

    if (this.riderBasePayout == null) {
        this.riderBasePayout = this.baseDeliveryCharge ?? this.customerBaseDeliveryFee ?? 30;
    }

    if (this.fleetCommissionRatePerKm == null && this.deliveryPartnerRatePerKm != null) {
        this.fleetCommissionRatePerKm = this.deliveryPartnerRatePerKm;
    }
    if (this.deliveryPartnerRatePerKm == null && this.fleetCommissionRatePerKm != null) {
        this.deliveryPartnerRatePerKm = this.fleetCommissionRatePerKm;
    }

    if (this.fixedDeliveryFee == null) {
        this.fixedDeliveryFee = this.baseDeliveryCharge ?? this.customerBaseDeliveryFee ?? 30;
    }

    next();
});

export default mongoose.model("Setting", settingSchema);
