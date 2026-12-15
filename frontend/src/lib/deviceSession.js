/** Best-effort device label sent with login so the owner Login Devices page
 *  can tell phones apart from desktop browsers. */

export function readDeviceSession() {
  if (typeof navigator === "undefined") {
    return { label: "Unknown device", platform: "", userAgent: "" };
  }
  const ua = String(navigator.userAgent || "");
  const platform = String(navigator.platform || navigator.userAgentData?.platform || "");
  let browser = "Browser";
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/Chrome\//.test(ua) && !/Chromium/.test(ua)) browser = "Chrome";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) browser = "Safari";

  let device = platform || "device";
  const low = ua.toLowerCase();
  if (low.includes("iphone")) device = "iPhone";
  else if (low.includes("ipad")) device = "iPad";
  else if (low.includes("android")) device = "Android";
  else if (low.includes("windows")) device = "Windows";
  else if (low.includes("mac os") || low.includes("macintosh")) device = "Mac";
  else if (low.includes("linux")) device = "Linux";

  const standalone = typeof window !== "undefined"
    && (window.matchMedia("(display-mode: standalone)").matches
      || window.navigator.standalone === true);
  const label = standalone ? `${browser} app on ${device}` : `${browser} on ${device}`;
  return { label, platform, userAgent: ua.slice(0, 400) };
}
