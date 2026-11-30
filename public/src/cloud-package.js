import { calculateContentHash } from "./data-store.js";

export const CUSTOMER_PACKAGE_FORMAT = "finanzplanung-customer-package";
export const CUSTOMER_PACKAGE_SCHEMA_VERSION = "1.0";

function isStrongHash(value) {
  return /^[a-f0-9]{64}$/i.test(String(value || ""));
}

export async function createCustomerPackage(plan, options = {}) {
  const versionNumber = Number(plan.versionNumber || 1);
  const snapshot = JSON.parse(JSON.stringify(plan));
  const contentHash = await calculateContentHash(snapshot);
  if (!isStrongHash(contentHash)) throw new Error("Für ein verifiziertes Kundenpaket ist SHA-256 erforderlich");
  return {
    manifest: {
      format: CUSTOMER_PACKAGE_FORMAT,
      schemaVersion: CUSTOMER_PACKAGE_SCHEMA_VERSION,
      caseId: plan.caseVersionId,
      versionNumber,
      appVersion: "local-4.3",
      updatedAt: new Date().toISOString(),
      contentHash,
      parentContentHash: plan.parentContentHash || null,
      snapshotState: options.snapshotState === "draft" ? "draft" : "saved",
      syncState: "local-export"
    },
    plan: snapshot,
    audit: [{ action: "export", versionNumber, contentHash, createdAt: new Date().toISOString() }]
  };
}

export function parseCustomerPackage(payload) {
  if (!payload || typeof payload !== "object") throw new Error("Ungültiges Datenpaket");
  if (payload.plan && payload.manifest) {
    if (payload.manifest.caseId && payload.plan.caseVersionId && payload.manifest.caseId !== payload.plan.caseVersionId) throw new Error("Fallkennung im Manifest stimmt nicht mit dem Plan überein");
    return payload.plan;
  }
  if (payload.customer && payload.assets && payload.incomeExpense) return payload;
  throw new Error("Das Datenpaket enthält keine erkennbare Kundenplanung");
}

export async function verifyCustomerPackage(payload) {
  let plan;
  try {
    plan = parseCustomerPackage(payload);
  } catch (error) {
    return { valid: false, expectedHash: null, actualHash: null, plan: null, errors: [error.message] };
  }
  const manifest = payload?.manifest;
  const errors = [];
  if (!manifest || manifest.format !== CUSTOMER_PACKAGE_FORMAT) errors.push("Paketformat fehlt oder ist unbekannt");
  if (manifest?.schemaVersion !== CUSTOMER_PACKAGE_SCHEMA_VERSION) errors.push("Paket-Schemaversion wird nicht unterstützt");
  if (!isStrongHash(manifest?.contentHash)) errors.push("Verifizierbare SHA-256-Prüfsumme fehlt");
  if (manifest?.caseId !== plan.caseVersionId) errors.push("Fallkennung stimmt nicht überein");
  if (Number(manifest?.versionNumber) !== Number(plan.versionNumber || 1)) errors.push("Versionsnummer stimmt nicht überein");
  const expectedHash = manifest?.contentHash || null;
  const actualHash = await calculateContentHash(plan);
  if (expectedHash && expectedHash !== actualHash) errors.push("Inhaltsprüfsumme stimmt nicht überein");
  return {
    valid: errors.length === 0,
    expectedHash,
    actualHash,
    plan,
    errors
  };
}
