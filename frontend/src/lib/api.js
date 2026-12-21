import axios from "axios";
import {
  TOKEN_KEY,
  readStoredToken,
  clearStoredToken,
  requestAuthHeader,
  shouldClearTokenOn401,
} from "./authStorage";

// CRA inlines REACT_APP_* at build time. If the production build is made without
// frontend/.env.production the value is undefined and every call silently goes to
// "undefined/api" — surface that immediately instead of shipping a broken bundle.
const CONFIGURED = String(process.env.REACT_APP_BACKEND_URL || "").replace(/\/$/, "");
if (!CONFIGURED) {
  // eslint-disable-next-line no-console
  console.error(
    "REACT_APP_BACKEND_URL is not set. The app cannot reach the API. " +
      "Set it in frontend/.env.production (or the host's build environment) and rebuild."
  );
}

const REMEMBER_KEY = "euler_api_base";

export function pageOrigin() {
  if (typeof window === "undefined") return "";
  try {
    return String(window.location.origin || "").replace(/\/$/, "");
  } catch {
    return "";
  }
}

/** Railway first, then same-origin only when that host actually proxies /api
 *  (Cloudflare Worker). Render's SPA rewrite serves index.html for /api/* and
 *  OPPO/vivo then crash reading dashboard.outstanding.customer on a string. */
export function originCanProxyApi(origin = "") {
  const o = String(origin || "").toLowerCase();
  if (!o) return false;
  if (o.includes("onrender.com")) return false;
  if (o.includes("github.io")) return false;
  return true;
}

export function apiBases(configured = CONFIGURED, origin = pageOrigin()) {
  const out = [];
  const add = (b) => {
    const n = String(b || "").replace(/\/$/, "");
    if (n && !out.includes(n)) out.push(n);
  };
  add(configured);
  if (originCanProxyApi(origin)) add(origin);
  return out.length ? out : [""];
}

export function isHtmlApiBody(data) {
  if (typeof data !== "string") return false;
  const s = data.trimStart().slice(0, 32).toLowerCase();
  return s.startsWith("<!doctype") || s.startsWith("<html") || s.startsWith("<");
}

export function isRetryableNetworkError(err) {
  if (!err) return false;
  const code = err.code || err.cause?.code;
  if (code === "ERR_BAD_PAYLOAD") return true;
  // A 25s timeout already burned the desk. Retrying it on Railway then origin
  // stacked 50–75s of “timeout of 25000ms exceeded” after monthly register
  // started loading on every staff dashboard.
  if (code === "ECONNABORTED" || code === "ERR_CANCELED") return false;
  if (code === "ERR_NETWORK") return true;
  if (!err.response) return true;
  return [502, 503, 504].includes(err.response.status);
}

function readRemembered() {
  try {
    return String(window.sessionStorage.getItem(REMEMBER_KEY) || "").replace(/\/$/, "");
  } catch {
    return "";
  }
}

function remember(base) {
  try {
    window.sessionStorage.setItem(REMEMBER_KEY, String(base || ""));
  } catch {
    /* private mode */
  }
}

function orderBases() {
  const all = apiBases();
  const preferred = readRemembered();
  if (preferred && all.includes(preferred)) {
    return [preferred, ...all.filter((b) => b !== preferred)];
  }
  return all;
}

export const api = axios.create({ timeout: 25000 });

/** Mutations that can touch dozens/hundreds of rows. Never auto-retry: the
 *  first request may still be running on the server. */
export const BULK_TIMEOUT_MS = 60000;
export const OEM_SYNC_TIMEOUT_MS = 180000;
export const REPORT_TIMEOUT_MS = 60000;
export const DOC_UPLOAD_TIMEOUT_MS = 90000;

export function isBulkMutationPath(url) {
  const p = String(url || "").split("?")[0];
  return (
    p === "/leads/allocate"
    || p === "/leads/match-executive"
    || p === "/leads/split/apply-unassigned"
    || p.indexOf("/leads/import/") === 0
    || p.indexOf("/insurance/mis/") === 0
    || p.indexOf("/integrations/gsheets/backfill") === 0
    || p.indexOf("/integrations/coulson/sync") === 0
    || p === "/oem-billing/sync"
    || p === "/oem-billing/repair-merge"
    || p === "/admin/reset-transactions"
  );
}

export function isSlowIntegrationPath(url) {
  const p = String(url || "").split("?")[0];
  return p === "/integrations/coulson" || p.indexOf("/integrations/coulson/") === 0;
}

/** OEM Billing joins every Sold row to CRM leads and may refresh Coulson. */
export function isSlowOemBillingPath(url) {
  const p = String(url || "").split("?")[0];
  return p === "/oem-billing" || p.indexOf("/oem-billing/") === 0;
}

/** Pack Extra Support match links several register rows then overlays Euler. */
export function isSlowOemMatchPath(url) {
  const p = String(url || "").split("?")[0];
  return p === "/claims/oem-match"
    || p === "/claims/oem-match/clear"
    || p === "/claims/oem-create";
}

/** Dashboard, registers and inventory lists — 25s used to abort Refresh. */
export function isSlowReportPath(url) {
  const p = String(url || "").split("?")[0];
  return (
    p === "/dashboard"
    || p === "/executive/dashboard"
    || p === "/sales-gm/dashboard"
    || p === "/field/dashboard"
    || p === "/accounts/dashboard"
    || p === "/leads"
    || p === "/lead-requests"
    || p === "/claims"
    || p.indexOf("/claims/") === 0
    || p.indexOf("/reports/") === 0
    || p.indexOf("/inventory") === 0
    || p.indexOf("/whatsapp/") === 0
    || p.indexOf("/oem-claims") === 0
    || p === "/oem-extra-support"
    || p === "/insurance"
    || p.indexOf("/insurance/") === 0
    || p === "/finance"
    || p === "/bookings"
    || p === "/deliveries"
    || p === "/payments"
    || p === "/activities"
    || p === "/quotations"
    || p === "/cancellations"
    || p === "/dealer-earnings"
    || p === "/body-change-register"
    || p === "/edit-log"
    || p === "/audit-log"
    || p === "/price-list"
    || p === "/allocation"
    || p === "/deal-verify"
  );
}

/** GET /leads/{id}/360 used to scan every Sold row + scheme master. */
export function isSlowLead360Path(url) {
  const p = String(url || "").split("?")[0];
  return /\/leads\/[^/]+\/360$/.test(p);
}

/** POST /leads mints a new leadId. A timeout / 502 / HTML miss after the
 *  first insert already landed used to replay the same create on Railway and
 *  then again on the Cloudflare origin — three New files for one tap. */
// Money and booking posts are never re-sent automatically. A 502/504 can come
// back after the server already saved the receipt; a silent second POST then
// either doubles it or fails as "duplicate" on a receipt that did save. Staff
// see the error and check the ledger instead.
const CREATE_ONCE_LEAD_ACTIONS = /^\/leads\/[^/]+\/(payments|refund|convert-booking|delivery)$/;
const CREATE_ONCE_MONEY = /^\/finance\/[^/]+\/(receipt|to-customer)$/;

export function isCreateOncePath(url) {
  const p = String(url || "").split("?")[0];
  return p === "/leads" || p === "/claims/receipt"
    || CREATE_ONCE_LEAD_ACTIONS.test(p) || CREATE_ONCE_MONEY.test(p);
}

/** KYC / OEM Extra Support / deal-sheet scans. Never retry: the first POST
 *  may already have stored the file. Camera photos also need more than 25s. */
export function isDocumentUploadPath(url) {
  const p = String(url || "").split("?")[0];
  return /\/documents$/.test(p);
}

/** Opening a stored scan / PDF. Camera photos are often several MB. */
export function isDocumentFilePath(url) {
  const p = String(url || "").split("?")[0];
  return /\/documents\/[^/]+\/file$/.test(p) || p.endsWith("/deal-sheet.pdf");
}

function mutationOpts(url, opts = {}) {
  const bulk = isBulkMutationPath(url);
  const docUpload = isDocumentUploadPath(url);
  const retry = opts.retry !== undefined
    ? opts.retry !== false
    : !(bulk || isCreateOncePath(url) || docUpload);
  let timeout = opts.timeout;
  if (timeout === undefined && bulk) {
    const p = String(url || "").split("?")[0];
    timeout = p.indexOf("/leads/import/") === 0
      || p.indexOf("/integrations/gsheets/backfill") === 0
      || p.indexOf("/integrations/coulson/sync") === 0
      || isSlowOemBillingPath(url)
      ? OEM_SYNC_TIMEOUT_MS
      : BULK_TIMEOUT_MS;
  }
  if (timeout === undefined && isSlowOemBillingPath(url)) {
    timeout = OEM_SYNC_TIMEOUT_MS;
  }
  if (timeout === undefined && isSlowIntegrationPath(url)) {
    timeout = 45000;
  }
  if (timeout === undefined && isSlowOemMatchPath(url)) {
    timeout = BULK_TIMEOUT_MS;
  }
  if (timeout === undefined && isCreateOncePath(url) && /\/delivery$/.test(String(url || "").split("?")[0])) {
    timeout = 60000;
  }
  if (timeout === undefined && docUpload) {
    timeout = DOC_UPLOAD_TIMEOUT_MS;
  }
  return { retry, timeout };
}

function applyBase(base) {
  api.defaults.baseURL = `${base || ""}/api`;
}

applyBase(orderBases()[0] || CONFIGURED || "");

export { TOKEN_KEY };

api.interceptors.request.use((config) => {
  const token = readStoredToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (r) => {
    if (r?.config?.responseType === "blob") return r;
    const type = String(r?.headers?.["content-type"] || r?.headers?.["Content-Type"] || "");
    if (type.includes("text/html") || isHtmlApiBody(r.data)) {
      const err = new Error("API returned a web page instead of data");
      err.code = "ERR_BAD_PAYLOAD";
      err.config = r.config;
      return Promise.reject(err);
    }
    return r;
  },
  (err) => {
    if (err.response?.status === 401) {
      const url = String(err.config?.url || "");
      const path = window.location.pathname || "";
      if (shouldClearTokenOn401({
        url,
        path,
        storedToken: readStoredToken(),
        requestAuth: requestAuthHeader(err.config),
      })) {
        clearStoredToken();
        window.location.href = "/login";
      }
    }
    return Promise.reject(err);
  }
);

async function withFallback(run) {
  const bases = orderBases();
  let last;
  for (const base of bases) {
    applyBase(base);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const data = await run();
        remember(base);
        return data;
      } catch (err) {
        last = err;
        if (err?.code === "ECONNABORTED" || err?.code === "ERR_CANCELED") throw err;
        if (err?.response && !isRetryableNetworkError(err)) throw err;
        if (attempt === 0 && isRetryableNetworkError(err)) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        break;
      }
    }
  }
  throw last;
}

function getTimeout(url, opts = {}) {
  if (opts.timeout) return opts.timeout;
  if (isSlowOemBillingPath(url)) return OEM_SYNC_TIMEOUT_MS;
  if (isSlowLead360Path(url)) return 60000;
  if (isSlowIntegrationPath(url)) return 45000;
  if (isSlowOemMatchPath(url)) return BULK_TIMEOUT_MS;
  if (isSlowReportPath(url)) return REPORT_TIMEOUT_MS;
  if (isDocumentFilePath(url) || isDocumentUploadPath(url)) return DOC_UPLOAD_TIMEOUT_MS;
  return undefined;
}

export const get = (url, params, opts = {}) => withFallback(() => {
  const timeout = getTimeout(url, opts);
  return api.get(url, {
    params,
    headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
    ...(timeout ? { timeout } : {}),
  }).then((r) => r.data);
});
export const post = (url, body, opts = {}) => {
  const { retry, timeout } = mutationOpts(url, opts);
  const run = () => api.post(url, body, timeout ? { timeout } : {}).then((r) => r.data);
  if (!retry) return run();
  return withFallback(run);
};
export const put = (url, body, opts = {}) => {
  const { retry, timeout } = mutationOpts(url, opts);
  const run = () => api.put(url, body, timeout ? { timeout } : {}).then((r) => r.data);
  if (!retry) return run();
  return withFallback(run);
};
export const patch = (url, body, opts = {}) => {
  const { retry, timeout } = mutationOpts(url, opts);
  const run = () => api.patch(url, body, timeout ? { timeout } : {}).then((r) => r.data);
  if (!retry) return run();
  return withFallback(run);
};
export const del = (url) => withFallback(() => api.delete(url).then((r) => r.data));

/** Multipart POST. Let the browser set Content-Type with the boundary — a
 *  hardcoded `multipart/form-data` header has none, and FastAPI then 422s. */
export const postForm = (url, formData, opts = {}) => {
  const { retry, timeout } = mutationOpts(url, opts);
  const run = () => api.post(url, formData, timeout ? { timeout } : {}).then((r) => r.data);
  if (!retry) return run();
  return withFallback(run);
};

export function apiErrorDetail(err) {
  const data = err?.response?.data;
  const detail = data && typeof data === "object" && !(typeof Blob !== "undefined" && data instanceof Blob)
    ? data.detail
    : null;
  if (detail && typeof detail === "object" && !Array.isArray(detail)) return detail;
  return null;
}

export function apiErrorMessage(err, fallback = "Request failed") {
  const data = err?.response?.data;
  const detail = data && typeof data === "object" && !(typeof Blob !== "undefined" && data instanceof Blob)
    ? data.detail
    : (typeof data === "string" ? data : null);
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const parts = detail.map((x) => {
      if (typeof x === "string") return x;
      if (x && typeof x === "object") return x.msg || x.message || x.detail || "";
      return "";
    }).filter(Boolean);
    if (parts.length) return parts.join(" · ");
  }
  if (detail && typeof detail === "object") {
    return detail.msg || detail.message || fallback;
  }
  const code = err?.code || err?.cause?.code;
  if (code === "ECONNABORTED" || /timeout of \d+ms exceeded/i.test(String(err?.message || ""))) {
    if (/upload/i.test(String(fallback || ""))) {
      return "Upload timed out. Compress the photo (under 8 MB) and try again.";
    }
    return fallback && fallback !== "Request failed"
      ? fallback
      : "The server took too long. Refresh and try again.";
  }
  return err?.message || fallback;
}

export function bulkStallMessage(err, fallback = "Request failed") {
  if (err && !err.response && isRetryableNetworkError(err)) {
    return "The server may still be finishing this bulk job. Wait, tap Refresh, and do not send the same action again.";
  }
  return apiErrorMessage(err, fallback);
}

export const uploadFile = (url, file, fields = {}) => {
  const fd = new FormData();
  fd.append("file", file);
  Object.entries(fields).forEach(([k, v]) => {
    if (v != null && v !== "") fd.append(k, String(v));
  });
  return postForm(url, fd);
};

async function messageFromBlobError(err, fallback) {
  const data = err?.response?.data;
  if (typeof Blob === "undefined" || !(data instanceof Blob)) {
    return apiErrorMessage(err, fallback);
  }
  try {
    const parsed = JSON.parse(await data.text());
    return apiErrorMessage({ response: { data: parsed } }, fallback);
  } catch {
    return apiErrorMessage(err, fallback);
  }
}

function saveBlob(data, filename) {
  const type = String(data?.type || "");
  if (type.includes("application/json") || type.includes("text/html")) {
    return null;
  }
  const blob = data instanceof Blob ? data : new Blob([data]);
  const link = document.createElement("a");
  link.href = window.URL.createObjectURL(blob);
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  // Revoking straight after click() cancels the download on Safari / Firefox.
  const href = link.href;
  setTimeout(() => {
    window.URL.revokeObjectURL(href);
    link.remove();
  }, 60000);
  return blob;
}

async function rejectIfJsonBlob(data, fallback) {
  const type = String(data?.type || "");
  if (!(type.includes("application/json") || type.includes("text/html"))) return;
  let text = "";
  try { text = await data.text(); } catch { /* empty */ }
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not json */ }
  const msg = parsed
    ? apiErrorMessage({ response: { data: parsed } }, fallback)
    : fallback;
  throw Object.assign(new Error(msg), { response: { data: parsed || { detail: msg } } });
}

export async function downloadFile(url, filename, params) {
  try {
    const timeout = getTimeout(url);
    const data = await withFallback(() => api.get(url, {
      responseType: "blob",
      params,
      ...(timeout ? { timeout } : {}),
    }).then((r) => r.data));
    await rejectIfJsonBlob(data, "Could not download file");
    saveBlob(data, filename);
  } catch (err) {
    const msg = await messageFromBlobError(err, "Could not download file");
    throw Object.assign(new Error(msg), { response: { data: { detail: msg } }, cause: err });
  }
}

export async function downloadPost(url, filename, body) {
  try {
    const data = await withFallback(() => api.post(url, body, { responseType: "blob" }).then((r) => r.data));
    await rejectIfJsonBlob(data, "Could not download file");
    saveBlob(data, filename);
  } catch (err) {
    const msg = await messageFromBlobError(err, "Could not download file");
    throw Object.assign(new Error(msg), { response: { data: { detail: msg } }, cause: err });
  }
}
