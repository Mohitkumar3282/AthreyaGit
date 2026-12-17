/**
 * Order type names shown to sellers and riders in push notifications.
 * Keep in step with frontend/src/shared/utils/orderType.js.
 */
const EXPRESS_LABELS = {
  home_to_home: "Home to Home",
  shop_to_home: "Shop to Home",
  cargo_to_home: "Cargo to Home",
  rider_delivery: "Rider Booking",
  whatsapp: "WhatsApp Order",
};

export function getOrderTypeLabel(order) {
  if (!order) return "";
  if (order.expressService) {
    return EXPRESS_LABELS[order.expressService] || "Athreya Express";
  }
  if (order.orderType === "custom_pickup") return "Athreya Express";
  if (order.orderType === "whatsapp_order") return "WhatsApp Order";
  return "Store Order";
}
