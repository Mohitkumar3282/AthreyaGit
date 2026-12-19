import React, { useState } from "react";
import { BellRing, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { ensureFcmTokenRegistered } from "@core/firebase/pushClient";
import { deliveryApi } from "../services/deliveryApi";

// Time to press Home: phones do not show a notification while the app is open.
const DELAY_SECONDS = 5;
const CHECK_EVERY_MS = 1500;
const MAX_CHECKS = 12;
const TOAST_ID = "test-notification";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForResult(orderId) {
  await wait(DELAY_SECONDS * 1000);
  for (let i = 0; i < MAX_CHECKS; i += 1) {
    await wait(CHECK_EVERY_MS);
    // A failed check (e.g. no network for a moment) is simply tried again.
    const res = await deliveryApi.getTestPushStatus(orderId).catch(() => null);
    const result = res?.data?.result;
    if (result?.status === "sent" || result?.status === "failed") return result;
  }
  return null;
}

/** Sends a real push notification to the rider's own phone. */
const TestNotificationButton = () => {
  const [busy, setBusy] = useState(false);

  const handleClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      // Inside the rider app the app itself saves the phone for notifications,
      // and this web step can fail there. The server still knows the phone.
      await ensureFcmTokenRegistered({ role: "delivery", platform: "web" }).catch(() => null);
      const res = await deliveryApi.sendTestPush(DELAY_SECONDS);
      toast.info("Press the Home button now", {
        id: TOAST_ID,
        duration: DELAY_SECONDS * 1000,
        description: `The test notification comes in ${DELAY_SECONDS} seconds.`,
      });

      const result = await waitForResult(res.data.result.orderId);
      if (result?.status === "sent") {
        toast.success("Test notification sent", {
          id: TOAST_ID,
          duration: 8000,
          description:
            "Did not see it? Allow notifications for this app in your phone settings.",
        });
      } else {
        toast.error("Test notification not sent", {
          id: TOAST_ID,
          description: result?.failureReason || "The server did not answer in time. Please try again.",
        });
      }
    } catch (error) {
      toast.error("Could not send the test notification", {
        id: TOAST_ID,
        description: error?.response?.data?.message || error?.message,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={busy}
      className="w-full bg-white p-4 rounded-xl shadow-sm flex items-center text-left hover:bg-gray-50 transition-all disabled:opacity-70">
      <span className="p-3 rounded-full mr-4 text-brand-600 bg-brand-50">
        {busy ? <Loader2 size={20} className="animate-spin" /> : <BellRing size={20} />}
      </span>
      <span>
        <span className="block font-bold text-gray-900">
          {busy ? "Sending..." : "Test Notification"}
        </span>
        <span className="block text-[14px] text-gray-600">
          Tap, then press Home. It comes in {DELAY_SECONDS} seconds.
        </span>
      </span>
    </button>
  );
};

export default TestNotificationButton;
