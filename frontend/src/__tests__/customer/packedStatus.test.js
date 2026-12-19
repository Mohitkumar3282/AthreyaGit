import { expect, test } from "@jest/globals";
import { adminRouteMatchesOrder, getLegacyStatusFromOrder } from "../../shared/utils/orderStatus";

const status = (workflowStatus, s) =>
  getLegacyStatusFromOrder({ workflowVersion: 2, workflowStatus, status: s });

test("an order the shop packed shows Packed until the rider leaves with it", () => {
  for (const w of ["DELIVERY_SEARCH", "DELIVERY_ASSIGNED", "PICKUP_READY"]) {
    expect(status(w, "packed")).toBe("packed");
    expect(status(w, "confirmed")).toBe("confirmed");
  }
  expect(status("OUT_FOR_DELIVERY", "packed")).toBe("out_for_delivery");
  expect(status("CANCELLED", "packed")).toBe("cancelled");
  expect(adminRouteMatchesOrder("processed", { workflowVersion: 2, workflowStatus: "PICKUP_READY", status: "packed" })).toBe(true);
});
