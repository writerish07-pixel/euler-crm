import React, { useEffect, useState } from "react";
import { Camera, FileUp, Download, Trash2, FileText, Image as ImageIcon, Printer, Archive } from "lucide-react";
import { toast } from "sonner";
import { api, del, get, put, uploadFile, apiErrorMessage, downloadFile, DOC_UPLOAD_TIMEOUT_MS } from "../lib/api";

export const DOC_LABELS = {
  kyc_aadhaar_front: "Aadhaar front",
  kyc_aadhaar_back: "Aadhaar back",
  kyc_pan: "PAN",
  kyc_gst: "GST certificate",
  delivery_insurance: "Insurance copy",
  delivery_rto: "RTO / Registration",
  tally_invoice: "Tally GST invoice",
  tally_ledger: "Tally customer ledger",
  refund_cheque: "Refund cheque",
  oem_extra_support: "OEM Extra Support email (ASM / RM)",
  deal_sheet: "Deal sheet",
};

const ACCEPT = "image/*,application/pdf";
const TALLY_ACCEPT = "image/*,application/pdf,.zip,application/zip,application/x-zip-compressed";
const TALLY_KIND = "tally_invoice";
const TALLY_LEDGER_KIND = "tally_ledger";
const TALLY_ZIP_KINDS = new Set([TALLY_KIND, TALLY_LEDGER_KIND]);

export function acceptForKind(kind) {
  return TALLY_ZIP_KINDS.has(kind) ? TALLY_ACCEPT : ACCEPT;
}

export const DOC_MAX_BYTES = 8 * 1024 * 1024;
// Files are stored in MongoDB, so shrink every photo, not just huge ones.
// 1600 px JPEG keeps Aadhaar / PAN / cheque text readable at a fraction of the size.
const COMPRESS_FROM = 400 * 1024;
const COMPRESS_TARGET = 700 * 1024;
const COMPRESS_MAX_EDGE = 1600;

export function hintForKind(kind) {
  return TALLY_ZIP_KINDS.has(kind) ? "Photo, PDF or ZIP, max 12 MB" : "Photo or PDF, max 8 MB";
}

function isZipFile(file) {
  const name = String(file?.name || "").toLowerCase();
  const type = String(file?.type || "");
  return type.includes("zip") || name.endsWith(".zip");
}

/** Shrink photos before upload: smaller uploads on mobile data, less storage. PDFs / ZIPs pass through (the server compresses PDFs). */
export async function fitImageForUpload(file) {
  if (!file || file.size <= COMPRESS_FROM) return file;
  if (isZipFile(file)) return file;
  const type = String(file.type || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();
  if (type.includes("pdf") || name.endsWith(".pdf")) return file;
  // Windows Camera often sends application/octet-stream with no extension.
  if (type && !type.startsWith("image/") && type !== "application/octet-stream") return file;
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return file;
  try {
    const bitmap = await createImageBitmap(file);
    const maxEdge = COMPRESS_MAX_EDGE;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height, 1));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    if (bitmap.close) bitmap.close();
    let quality = 0.72;
    let blob = null;
    while (quality >= 0.5) {
      blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= COMPRESS_TARGET) break;
      quality -= 0.08;
    }
    // Never upload something bigger than the original.
    if (!blob || blob.size >= file.size) return file;
    const name = String(file.name || "oem-proof.jpg").replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg", lastModified: Date.now() });
  } catch {
    return file;
  }
}

function isZipDoc(doc) {
  const ctype = String(doc?.contentType || "");
  const name = String(doc?.filename || "");
  return ctype.includes("zip") || name.toLowerCase().endsWith(".zip");
}

/** Phone rear camera plus a separate file picker — iOS `capture` forces camera-only. */
export function CameraFilePick({ onFile, disabled, testId, accept = ACCEPT }) {
  const uid = React.useId().replace(/:/g, "");
  const takeId = `pick-${uid}-camera`;
  const fileId = `pick-${uid}-file`;
  const testBase = testId || "doc";
  const onChange = (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) onFile(f);
  };
  return (
    <div className="flex flex-wrap gap-1.5">
      <input id={takeId} type="file" accept="image/*" capture="environment" className="sr-only" disabled={disabled} onChange={onChange} />
      <input id={fileId} type="file" accept={accept} className="sr-only" disabled={disabled} onChange={onChange} />
      <label htmlFor={takeId} data-testid={`${testBase}-camera`}
        className={`inline-flex items-center gap-1 rounded-lg ring-1 ring-inset ring-line px-2 py-1 text-[11px] font-medium ${disabled ? "opacity-50 pointer-events-none" : "bg-white text-ink hover:bg-zinc-50 cursor-pointer"}`}>
        <Camera size={12} /> Camera
      </label>
      <label htmlFor={fileId} data-testid={`${testBase}-file`}
        className={`inline-flex items-center gap-1 rounded-lg ring-1 ring-inset ring-line px-2 py-1 text-[11px] font-medium ${disabled ? "opacity-50 pointer-events-none" : "bg-white text-ink hover:bg-zinc-50 cursor-pointer"}`}>
        <FileUp size={12} /> File
      </label>
    </div>
  );
}

export async function openDocumentFile(documentId, filename) {
  if (!documentId) throw new Error("Document is missing");
  await downloadFile(`/documents/${documentId}/file`, filename || "document");
}

function DocThumb({ doc }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!doc?.documentId) return undefined;
    const ctype = String(doc.contentType || "");
    if (!ctype.startsWith("image/")) return undefined;
    let revoke = "";
    api.get(`/documents/${doc.documentId}/file`, { responseType: "blob", timeout: DOC_UPLOAD_TIMEOUT_MS })
      .then((res) => {
        const type = String((res.data && res.data.type) || (res.headers && res.headers["content-type"]) || "");
        if (type.includes("application/json") || type.includes("text/html")) return;
        if (!res.data || !window.URL || !window.URL.createObjectURL) return;
        revoke = window.URL.createObjectURL(res.data);
        setUrl(revoke);
      })
      .catch(() => {});
    return () => { if (revoke) window.URL.revokeObjectURL(revoke); };
  }, [doc?.documentId, doc?.contentType]);
  if (url) return <img src={url} alt={doc.filename || "scan"} className="h-16 w-16 object-cover rounded-md ring-1 ring-line" />;
  return (
    <div className="h-16 w-16 rounded-md bg-zinc-50 ring-1 ring-line grid place-items-center text-ink-faint">
      {isZipDoc(doc) ? <Archive size={18} />
        : (doc.contentType || "").includes("pdf") ? <FileText size={18} /> : <ImageIcon size={18} />}
    </div>
  );
}

/** Unit-scoped scans (insurance, RTO, deal sheet). Unit 1 also matches a legacy file with no sno. */
export function docMatchesUnit(doc, unitSno) {
  const sno = Number(doc?.unitSno || 0);
  const want = Number(unitSno || 0);
  if (!want) return sno === 0;
  const snos = Array.isArray(doc?.unitSnos) ? doc.unitSnos.map((n) => Number(n)) : [];
  if (snos.length > 1) return snos.includes(want);
  if (sno === want) return true;
  return want === 1 && sno === 0;
}

export function docUnitSnos(doc) {
  const raw = Array.isArray(doc?.unitSnos) ? doc.unitSnos : [];
  const snos = raw.map((n) => Number(n)).filter((n) => n >= 1);
  if (snos.length) return [...new Set(snos)].sort((a, b) => a - b);
  const one = Number(doc?.unitSno || 0);
  return one >= 1 ? [one] : [];
}

export function docMatchesUnitSnos(doc, unitSnos) {
  const want = [...new Set((unitSnos || []).map((n) => Number(n)).filter((n) => n >= 1))].sort((a, b) => a - b);
  const have = docUnitSnos(doc);
  if (!want.length) return have.length === 0;
  if (have.length !== want.length) return false;
  return want.every((n, i) => n === have[i]);
}

export function DocSlot({ kind, doc, onLocalFile, localFile, uploadUrl, canUpload, canDownload = true, onChanged, extraFields, pickId }) {
  const [busy, setBusy] = useState(false);
  const label = DOC_LABELS[kind] || kind;
  const save = async (file) => {
    if (onLocalFile) {
      onLocalFile(file);
      toast.success(`${label} attached`);
      return;
    }
    if (!uploadUrl) return;
    setBusy(true);
    try {
      const ready = await fitImageForUpload(file);
      const zipOk = TALLY_ZIP_KINDS.has(kind) && isZipFile(ready);
      if (ready.size > DOC_MAX_BYTES && !zipOk) {
        toast.error("File is over 8 MB. Compress the photo or send a smaller PDF.");
        return;
      }
      await uploadFile(uploadUrl, ready, { kind, ...(extraFields || {}) });
      toast.success(`${label} saved`);
      onChanged && onChanged();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Upload failed"));
    } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!doc?.documentId) return;
    if (!window.confirm(`Remove ${label}?`)) return;
    try {
      await del(`/documents/${doc.documentId}`);
      toast.success("Removed");
      onChanged && onChanged();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not remove"));
    }
  };
  return (
    <div className="flex items-start gap-3 rounded-lg border border-line bg-white p-2.5" data-testid={`doc-slot-${kind}`}>
      {doc ? <DocThumb doc={doc} /> : (
        <div className="h-16 w-16 rounded-md bg-zinc-50 ring-1 ring-dashed ring-line grid place-items-center text-[10px] text-ink-faint text-center px-1">
          {localFile ? localFile.name : "No file"}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-xs font-semibold text-ink">{label}</div>
        <div className="text-[11px] text-ink-faint truncate">{doc?.filename || localFile?.name || hintForKind(kind)}</div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {canUpload && <CameraFilePick onFile={save} disabled={busy} testId={pickId || `doc-${kind}`} accept={acceptForKind(kind)} />}
          {doc && canDownload && (
            <button type="button" className="inline-flex items-center gap-1 text-[11px] text-cobalt" data-testid={`doc-dl-${kind}`}
              onClick={() => openDocumentFile(doc.documentId, doc.filename).catch(() => toast.error("Download failed"))}>
              <Download size={12} /> Download
            </button>
          )}
          {doc && canUpload && (
            <button type="button" className="inline-flex items-center gap-1 text-[11px] text-red-600" onClick={remove}>
              <Trash2 size={12} /> Remove
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function LeadDocsStrip({ leadId, kinds, canUploadKinds = [], title, onChanged, documents, refreshKey, unitSno, unitSnos }) {
  const [rows, setRows] = useState(documents || []);
  useEffect(() => { if (documents) setRows(documents); }, [documents]);
  useEffect(() => {
    if (!leadId) return undefined;
    let live = true;
    get(`/leads/${leadId}/documents`).then((d) => { if (live && Array.isArray(d)) setRows(d); }).catch(() => {});
    return () => { live = false; };
  }, [leadId, refreshKey]);
  const groupSnos = Array.isArray(unitSnos) ? unitSnos.map((n) => Number(n)).filter((n) => n >= 1) : [];
  const byKind = {};
  (rows || []).forEach((d) => {
    if (groupSnos.length) {
      if (!docMatchesUnitSnos(d, groupSnos)) return;
    } else if (unitSno && !docMatchesUnit(d, unitSno)) return;
    else if (!unitSno && Number(d?.unitSno || 0) > 1) return;
    byKind[d.kind] = d;
  });
  const shown = kinds || Object.keys(DOC_LABELS);
  const extraFields = {
    ...(unitSno ? { unitSno } : {}),
    ...(groupSnos.length ? { unitSnos: groupSnos.join(",") } : {}),
  };
  const slotKey = groupSnos.length ? groupSnos.join("-") : (unitSno || 0);
  return (
    <div className="mt-4" data-testid={unitSno || groupSnos.length ? `lead-docs-strip-u${slotKey}` : "lead-docs-strip"}>
      {title && <h4 className="font-heading font-bold text-ink text-sm mb-2">{title}</h4>}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {shown.map((kind) => (
          <DocSlot
            key={`${kind}-${slotKey}`}
            kind={kind}
            doc={byKind[kind]}
            extraFields={extraFields}
            uploadUrl={leadId ? `/leads/${leadId}/documents` : ""}
            pickId={`lead-${kind}${slotKey ? `-u${slotKey}` : ""}`}
            canUpload={canUploadKinds.includes(kind)}
            onChanged={() => {
              get(`/leads/${leadId}/documents`).then(setRows).catch(() => {});
              onChanged && onChanged();
            }}
          />
        ))}
      </div>
    </div>
  );
}

export function LocalKycBlock({ customerType, files, setFiles, gstin, onGstin, copyFromSibling, existingDocs = [] }) {
  const kinds = kycKinds(customerType);
  const b2b = customerType === "B2B";
  const byKind = {};
  (existingDocs || []).forEach((d) => { if (d?.kind) byKind[d.kind] = d; });
  const attached = kinds.filter((k) => byKind[k]);
  return (
    <div className="sm:col-span-2 space-y-2" data-testid="kyc-block">
      <div className="text-xs font-semibold text-ink">KYC documents</div>
      <p className="text-[11px] text-ink-soft">
        {copyFromSibling
          ? "KYC copies from the first file on this mobile. Attach replacements only if this unit is different."
          : b2b
          ? "B2B needs PAN, GST certificate and GSTIN. Aadhaar is optional."
          : "B2C needs Aadhaar front & back and PAN. Phone camera uses the rear lens."}
      </p>
      {attached.length > 0 && (
        <p className="text-[11px] text-emerald-700" data-testid="kyc-existing">
          Already attached · {attached.map((k) => byKind[k].filename || k).join(", ")}
        </p>
      )}
      {b2b && (
        <label className="block">
          <span className="block text-xs font-medium text-ink-soft mb-1">GSTIN *</span>
          <input data-testid="lead-gstin" value={gstin} onChange={(e) => onGstin(e.target.value)}
            className="block w-full rounded-lg border-0 py-2 px-3 text-sm ring-1 ring-inset ring-line focus:ring-2 focus:ring-cobalt" />
        </label>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {kinds.map((kind) => (
          <div key={kind}>
            <DocSlot kind={kind} pickId={`book-kyc-${kind}`} doc={byKind[kind]}
              localFile={files[kind]} onLocalFile={(f) => setFiles((prev) => ({ ...prev, [kind]: f }))} canUpload />
            {b2b && (kind === "kyc_aadhaar_front" || kind === "kyc_aadhaar_back") && (
              <div className="text-[10px] text-ink-faint mt-0.5 px-1">Optional for B2B</div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export async function uploadKycFiles(url, files) {
  const kinds = Object.keys(files).filter((k) => files[k]);
  for (const kind of kinds) {
    const ready = await fitImageForUpload(files[kind]);
    await uploadFile(url, ready, { kind });
  }
}

export function kycKinds(customerType) {
  return customerType === "B2B"
    ? ["kyc_aadhaar_front", "kyc_aadhaar_back", "kyc_pan", "kyc_gst"]
    : ["kyc_aadhaar_front", "kyc_aadhaar_back", "kyc_pan"];
}

export function kycReady(customerType, files, gstin) {
  const need = customerType === "B2B"
    ? ["kyc_pan", "kyc_gst"]
    : ["kyc_aadhaar_front", "kyc_aadhaar_back", "kyc_pan"];
  if (need.some((k) => !files[k])) {
    return customerType === "B2B"
      ? "Attach PAN and GST certificate"
      : "Attach Aadhaar front, Aadhaar back and PAN";
  }
  if (customerType === "B2B" && !String(gstin || "").trim() && !files.kyc_gst) {
    return "Enter the GSTIN or attach the GST certificate";
  }
  return "";
}

export function B2bGstinField({ leadId, gstin, canEdit, onSaved }) {
  const [value, setValue] = useState(gstin || "");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setValue(gstin || ""); }, [gstin]);
  const save = async () => {
    if (!leadId || !canEdit) return;
    setBusy(true);
    try {
      await put(`/leads/${leadId}/gstin`, { gstin: value });
      toast.success("GSTIN saved");
      onSaved && onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save GSTIN"));
    } finally { setBusy(false); }
  };
  return (
    <div className="rounded-lg border border-line bg-white p-2.5" data-testid="b2b-gstin-field">
      <div className="text-xs font-semibold text-ink mb-1">GSTIN</div>
      <p className="text-[11px] text-ink-faint mb-1.5">Optional once the GST certificate is attached.</p>
      {canEdit ? (
        <div className="flex gap-2">
          <input data-testid="lead-gstin-live" value={value} onChange={(e) => setValue(e.target.value)}
            className="block w-full rounded-lg border-0 py-2 px-3 text-sm ring-1 ring-inset ring-line focus:ring-2 focus:ring-cobalt font-mono"
            placeholder="22AAAAA0000A1Z5" />
          <button type="button" className="text-xs font-medium text-cobalt shrink-0" disabled={busy}
            data-testid="save-lead-gstin" onClick={save}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      ) : (
        <div className="font-mono text-sm">{gstin || "—"}</div>
      )}
    </div>
  );
}

/** OEM Extra Support proof. Optional until Mark Delivered — pass required: true there. */
export function extraSupportReady(amount, files, existingDocs = [], {
  copyFromSibling, required = false,
} = {}) {
  if (!(Number(amount) > 0)) return "";
  if (!required) return "";
  if (copyFromSibling) return "";
  if (files && files.oem_extra_support) return "";
  if ((existingDocs || []).some((d) => d.kind === "oem_extra_support")) return "";
  return "Attach the OEM Extra Support confirmation email from Siddharth Dubey (ASM) or Siddharth Sharma (RM) before Mark Delivered";
}

export function dealSheetReady(files, existingDocs = []) {
  if (files && files.deal_sheet) return "";
  if ((existingDocs || []).some((d) => d.kind === "deal_sheet")) return "";
  return "Attach the deal sheet";
}

export function PrintDealSheetButton({ onPrint, disabled, label = "Print deal sheet" }) {
  if (!onPrint) return null;
  return (
    <button
      type="button"
      data-testid="print-deal-sheet-btn"
      disabled={disabled}
      onClick={onPrint}
      className="inline-flex items-center gap-1.5 text-xs font-medium text-cobalt disabled:text-ink-faint"
    >
      <Printer size={14} /> {label}
    </button>
  );
}

export function LocalDealSheetBlock({ files, setFiles, existingDocs = [], onPrint, printBusy }) {
  const have = (existingDocs || []).find((d) => d.kind === "deal_sheet");
  return (
    <div className="sm:col-span-2 space-y-2" data-testid="deal-sheet-block">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold text-ink">Deal sheet *</div>
        <PrintDealSheetButton onPrint={onPrint} disabled={printBusy} />
      </div>
      <p className="text-[11px] text-ink-soft">
        Print the deal sheet, get the customer to sign it, then upload the photo or PDF. Required before sending for approval.
      </p>
      {have && (
        <p className="text-[11px] text-emerald-700" data-testid="deal-sheet-existing">
          Already attached · {have.filename || "file"}
        </p>
      )}
      <DocSlot
        kind="deal_sheet"
        pickId="book-deal-sheet"
        localFile={files.deal_sheet}
        onLocalFile={(f) => setFiles((prev) => ({ ...prev, deal_sheet: f }))}
        canUpload
      />
    </div>
  );
}

export function LocalOemExtraBlock({ files, setFiles, amount, existingDocs = [], copyFromSibling }) {
  if (!(Number(amount) > 0)) return null;
  const have = (existingDocs || []).find((d) => d.kind === "oem_extra_support");
  return (
    <div className="sm:col-span-2 space-y-2" data-testid="oem-extra-proof-block">
      <div className="text-xs font-semibold text-ink">OEM Extra Support proof (optional now)</div>
      <p className="text-[11px] text-ink-soft">
        {copyFromSibling
          ? "The ASM / RM confirmation email copies from the first file. Attach a replacement only if this unit is different. Required before Mark Delivered."
          : "Email from Siddharth Dubey (ASM) or Siddharth Sharma (RM). Optional for approval — required before Mark Delivered."}
      </p>
      {have && (
        <p className="text-[11px] text-emerald-700" data-testid="oem-extra-copy-hint">
          Proof already on the first file · {have.filename || "file"}
        </p>
      )}
      <DocSlot
        kind="oem_extra_support"
        pickId="book-oem-extra"
        localFile={files.oem_extra_support}
        onLocalFile={(f) => setFiles((prev) => ({ ...prev, oem_extra_support: f }))}
        canUpload
      />
    </div>
  );
}

export function RequestKycPreview({ documents = [] }) {
  const kyc = (documents || []).filter((d) => String(d.kind || "").startsWith("kyc_"));
  if (!kyc.length) return <span className="text-[11px] text-rose-700">No KYC yet</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {kyc.map((d) => (
        <button key={d.documentId} type="button" className="text-left" title={d.filename}
          onClick={() => openDocumentFile(d.documentId, d.filename).catch(() => toast.error("Could not open"))}>
          <DocThumb doc={d} />
          <div className="text-[10px] text-ink-faint truncate w-16">{DOC_LABELS[d.kind] || d.kind}</div>
        </button>
      ))}
    </div>
  );
}

export function RequestOemExtraPreview({ documents = [] }) {
  const rows = (documents || []).filter((d) => d.kind === "oem_extra_support");
  if (!rows.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 mt-1" data-testid="oem-extra-proof-preview">
      {rows.map((d) => (
        <button key={d.documentId} type="button" className="text-left" title={d.filename}
          onClick={() => openDocumentFile(d.documentId, d.filename).catch(() => toast.error("Could not open"))}>
          <DocThumb doc={d} />
          <div className="text-[10px] text-ink-faint truncate w-16">ASM / RM email</div>
        </button>
      ))}
    </div>
  );
}

export function RequestMissingUploads({ requestId, kinds = [], onUploaded }) {
  const missing = (kinds || []).filter((kind) => DOC_LABELS[kind]);
  if (!requestId || !missing.length) return null;
  const save = async (kind, file) => {
    try {
      const ready = await fitImageForUpload(file);
      if (ready.size > DOC_MAX_BYTES) {
        toast.error("File is over 8 MB. Compress the photo or send a smaller PDF.");
        return;
      }
      await uploadFile(`/lead-requests/${requestId}/documents`, ready, { kind });
      toast.success(`${DOC_LABELS[kind] || kind} attached`);
      if (onUploaded) onUploaded();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Upload failed"));
    }
  };
  return (
    <div className="space-y-1.5 mt-1" data-testid={`missing-uploads-${requestId}`}>
      {missing.map((kind) => (
        <div key={kind}>
          <div className="text-[10px] text-rose-700">{DOC_LABELS[kind] || kind} missing</div>
          <CameraFilePick onFile={(f) => save(kind, f)} testId={`upload-${requestId}-${kind}`} />
        </div>
      ))}
    </div>
  );
}

export function RequestDealSheetPreview({ documents = [] }) {
  const rows = (documents || []).filter((d) => d.kind === "deal_sheet");
  if (!rows.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 mt-1" data-testid="deal-sheet-preview">
      {rows.map((d) => (
        <button key={d.documentId} type="button" className="text-left" title={d.filename}
          onClick={() => openDocumentFile(d.documentId, d.filename).catch(() => toast.error("Could not open"))}>
          <DocThumb doc={d} />
          <div className="text-[10px] text-ink-faint truncate w-16">Deal sheet</div>
        </button>
      ))}
    </div>
  );
}

export function RefundChequePick({ leadId, documentId, onUploaded }) {
  const [busy, setBusy] = useState(false);
  const save = async (file) => {
    setBusy(true);
    try {
      const row = await uploadFile(`/leads/${leadId}/documents`, file, { kind: "refund_cheque" });
      toast.success("Cheque scan saved");
      onUploaded(row.documentId);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Cheque upload failed"));
    } finally { setBusy(false); }
  };
  return (
    <div data-testid="refund-cheque-pick">
      <div className="text-xs font-medium text-ink-soft mb-1">Cheque photo *</div>
      <CameraFilePick onFile={save} disabled={busy} testId="refund-cheque" />
      {documentId && <div className="text-[11px] text-emerald-700 mt-1">Cheque attached</div>}
    </div>
  );
}
