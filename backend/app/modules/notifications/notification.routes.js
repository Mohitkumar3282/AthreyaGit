import express from "express";
import { allowRoles, optionalVerifyToken, verifyToken } from "../../middleware/authMiddleware.js";
import {
  registerPushToken,
  removePushToken,
  unregisterPushToken,
  getNotifications,
  markNotificationsRead,
  getNotificationPreferences,
  updateNotificationPreferences,
  testPushNotification,
  getTestPushNotificationStatus,
  broadcastNotification,
  getBroadcastAudienceStats,
} from "./notification.controller.js";

const notificationRouter = express.Router();
notificationRouter.use(verifyToken);

// Required APIs
notificationRouter.get("/", getNotifications);
notificationRouter.patch("/read", markNotificationsRead);
notificationRouter.post("/broadcast", allowRoles("admin"), broadcastNotification);
notificationRouter.get("/broadcast/audience-stats", allowRoles("admin"), getBroadcastAudienceStats);

// Backward compatibility
notificationRouter.put("/mark-all-read", markNotificationsRead);
notificationRouter.put("/:id/read", markNotificationsRead);
notificationRouter.patch("/read/:id", markNotificationsRead);

const pushRouter = express.Router();
// Logout: no login needed (it may have expired) — see unregisterPushToken.
pushRouter.post("/unregister", optionalVerifyToken, unregisterPushToken);
pushRouter.use(verifyToken);
pushRouter.post("/register", registerPushToken);
pushRouter.delete("/remove", removePushToken);
pushRouter.post("/test", testPushNotification);
pushRouter.get("/test-status/:orderId", getTestPushNotificationStatus);
pushRouter.get("/preferences", getNotificationPreferences);
pushRouter.patch("/preferences", updateNotificationPreferences);

export { notificationRouter, pushRouter };
export default notificationRouter;
