/**
 * Order type names shown to sellers and riders in the apps.
 * Keep in step with backend/app/utils/orderTypeLabel.js.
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
  if (order.isReturnPickup) return "Return Pickup";
  if (order.expressService) {
    return EXPRESS_LABELS[order.expressService] || "Athreya Express";
  }
  if (order.orderType === "custom_pickup" || order.isExpress) return "Athreya Express";
  if (order.orderType === "whatsapp_order") return "WhatsApp Order";
  return "Store Order";
}
