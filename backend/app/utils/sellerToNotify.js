/**
 * The seller to alert about this order, or undefined when no shop is involved.
 * Home to Home, Cargo to Home and Rider Booking are only stored under a
 * fallback shop for bookkeeping, so that shop must not be notified. Same rule
 * as SELLER_VISIBLE_ORDER_SCOPE in orderQueryService.js.
 */
export function sellerToNotify(order) {
  if (!order) return undefined;
  const shopIsInvolved =
    order.orderType !== "custom_pickup" ||
    order.requiresSellerAcceptance === true ||
    (order.expressService === "shop_to_home" && order.requiresSellerAcceptance == null);
  return shopIsInvolved ? order.seller : undefined;
}
