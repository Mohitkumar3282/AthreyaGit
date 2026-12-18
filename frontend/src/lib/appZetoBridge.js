/**
 * Appzeto JS Bridge Helper
 * This script should be included in your React application (MERN frontend).
 * It enables bidirectional communication between the React web app and the
 * Flutter native wrapper via the WebView JavaScript channel.
 */

/*
 * One window.onFlutterResponse handler dispatches every reply. Each request
 * used to swap that global handler for its own and restore the previous one
 * when done; with two requests in flight (e.g. location + FCM token at app
 * start) the first to finish restored a stale handler and the second reply was
 * dropped. A lost FCM token meant the phone was never registered for pushes,
 * so the user got no notifications while the app was closed.
 */
const pendingByType = new Map(); // response type -> Set<resolve>
let userCallback = null;

function dispatchResponse(response) {
  const type = response?.type;
  const waiters = type ? pendingByType.get(type) : null;
  if (waiters && waiters.size) {
    pendingByType.delete(type);
    waiters.forEach((resolve) => resolve(response.data));
  }
  if (typeof userCallback === "function") {
    try {
      userCallback(response);
    } catch (error) {
      console.warn("[appZetoBridge] response callback failed", error);
    }
  }
}

function installDispatcher() {
  if (typeof window === "undefined") return;
  if (window.onFlutterResponse === dispatchResponse) return;
  // Keep a handler some other code set directly, as the fallback callback.
  if (typeof window.onFlutterResponse === "function" && !userCallback) {
    userCallback = window.onFlutterResponse;
  }
  window.onFlutterResponse = dispatchResponse;
}

const ASK_AGAIN_MS = 1500;
const lastAskedAt = new Map(); // response type -> time of the last native call

/**
 * Ask Flutter for something and wait for the reply of `responseType`.
 * `askAgain`: an earlier call that is still unanswered may have been lost, so
 * ask again instead of only waiting for it. Otherwise a login right after an
 * unanswered call on the login screen never registered the phone for alerts.
 * Only for calls without a visible effect (never for camera / file picker).
 */
function request(action, responseType, timeoutMs, { askAgain = false } = {}) {
  return new Promise((resolve) => {
    if (typeof window === "undefined" || !window.Flutter) {
      resolve(null);
      return;
    }
    installDispatcher();
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const set = pendingByType.get(responseType);
      if (set) {
        set.delete(done);
        if (!set.size) pendingByType.delete(responseType);
      }
      resolve(value ?? null);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    const alreadyAsked = pendingByType.has(responseType);
    if (!alreadyAsked) pendingByType.set(responseType, new Set());
    pendingByType.get(responseType).add(done);
    // One native call serves every caller waiting for the same reply.
    const maybeLost =
      askAgain && Date.now() - (lastAskedAt.get(responseType) || 0) > ASK_AGAIN_MS;
    if (!alreadyAsked || maybeLost) {
      lastAskedAt.set(responseType, Date.now());
      try {
        window.Flutter.postMessage(action);
      } catch (error) {
        console.warn("[appZetoBridge] postMessage failed", error);
        done(null);
      }
    }
  });
}

const appZetoBridge = {
  /**
   * Check if the app is running inside the Flutter WebView
   * @returns {boolean}
   */
  isFlutterApp: () => {
    return !!window.Flutter;
  },

  /**
   * Send a message to Flutter
   * @param {string} action - Action name (open_camera, get_location, pick_file, get_fcm_token)
   */
  send: (action) => {
    if (window.Flutter) {
      installDispatcher();
      window.Flutter.postMessage(action);
    } else {
      console.warn("Flutter context not found. Are you running inside the Flutter app?");
    }
  },

  /**
   * Listen for responses from Flutter
   * @param {Function} callback - Function to handle the response
   */
  onResponse: (callback) => {
    // response format: { type: "camera_response", data: "base64..." }
    userCallback = callback;
    installDispatcher();
  },

  /**
   * Request FCM Token from Flutter and return it as a Promise
   * @returns {Promise<string|null>}
   */
  getFcmToken: () =>
    request("get_fcm_token", "fcm_token_response", 10000, { askAgain: true }),

  /**
   * Request Location from Flutter and return it as a Promise
   * @returns {Promise<{lat: number, lng: number}|null>}
   */
  getLocation: () => request("get_location", "location_response", 15000), // GPS can be slow
};

// --- Example Usage in React Component ---

/*
import React, { useEffect, useState } from 'react';

const MyComponent = () => {
  const [image, setImage] = useState(null);

  useEffect(() => {
    appZetoBridge.onResponse((res) => {
      if (res.type === 'camera_response' && res.data) {
        setImage(`data:image/jpeg;base64,${res.data}`);
      }
      if (res.type === 'location_response') {
        console.log("Current Location:", res.data);
      }
      if (res.type === 'fcm_token_response') {
        console.log("FCM Token:", res.data);
        // Send this token to your backend API to save it for push notifications
      }
    });
  }, []);

  const handleCapture = () => {
    appZetoBridge.send("open_camera");
  };

  const handleGetLocation = () => {
    appZetoBridge.send("get_location");
  };

  return (
    <div>
      <button onClick={handleCapture}>Open Camera</button>
      <button onClick={handleGetLocation}>Get Location</button>
      {image && <img src={image} alt="Captured" style={{width: '200px'}} />}
    </div>
  );
};
*/

export default appZetoBridge;
