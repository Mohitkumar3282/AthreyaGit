import { useEffect } from "react";
import { getStoredAuthToken } from "@core/utils/authStorage";
import { STORAGE_KEYS } from "@core/utils/storage";

const AUTH_KEYS = {
  seller: STORAGE_KEYS.AUTH_SELLER,
  delivery: STORAGE_KEYS.AUTH_DELIVERY,
};

/**
 * Seller / rider login screen: nobody is logged in here, so this phone must
 * not get order notifications or the ringtone. Covers every way of ending up
 * logged out (logout request failed, login expired, app data lost), not only
 * the "Log out" button. Tries again when the app comes back to the screen.
 */
export function useStopPushOnLoginScreen(role) {
  useEffect(() => {
    const loggedOut = () => !getStoredAuthToken(AUTH_KEYS[role]);
    let done = false;
    let busy = false;
    const stop = async () => {
      if (done || busy || document.visibilityState === "hidden" || !loggedOut()) return;
      busy = true;
      try {
        const { removeStoredFcmToken } = await import("./pushClient");
        done = await removeStoredFcmToken({ role, onlyIf: loggedOut });
      } catch (error) {
        console.warn("[push] Could not stop notifications on login screen:", error?.message || error);
      } finally {
        busy = false;
      }
    };
    stop();
    document.addEventListener("visibilitychange", stop);
    window.addEventListener("online", stop);
    return () => {
      document.removeEventListener("visibilitychange", stop);
      window.removeEventListener("online", stop);
    };
  }, [role]);
}
