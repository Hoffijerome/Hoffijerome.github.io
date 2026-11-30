export const DATABASE_NAME = "finanzplanung-lokal";
export const DATABASE_VERSION = 1;
export const DATABASE_SCHEMA_VERSION = "1.0";

const STORE_NAMES = ["cases", "drafts", "versions", "auditEvents", "scenarios", "exportHistory", "settings"];
const localStorageLocks = new Map();
const LOCAL_ONLY_SETTING_KEYS = new Set(["syncDirectoryHandle", "oneDriveSyncConfig", "oneDriveSyncState"]);
const LOCAL_ONLY_SETTING_PREFIXES = ["oneDrive:", "cloudSync:"];

export class DataConflictError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "DataConflictError";
    this.details = details;
  }
}

function cloneValue(value) {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Datenbankanfrage fehlgeschlagen"));
  });
}

function transactionFinished(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Datenbanktransaktion fehlgeschlagen"));
    transaction.onabort = () => reject(transaction.error || new Error("Datenbanktransaktion abgebrochen"));
  });
}

function createId(prefix) {
  const suffix = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${suffix}`;
}

async function withNamedLock(name, operation) {
  const previous = localStorageLocks.get(name) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  const tail = previous.then(() => current);
  localStorageLocks.set(name, tail);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (localStorageLocks.get(name) === tail) localStorageLocks.delete(name);
  }
}

function emptyState() {
  return Object.fromEntries(STORE_NAMES.map((storeName) => [storeName, {}]));
}

function canonicalValue(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalValue);
  return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => [key, canonicalValue(value[key])]));
}

export function stableStringify(value) {
  return JSON.stringify(canonicalValue(value));
}

function fallbackHash(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export async function calculateContentHash(value) {
  const text = stableStringify(value);
  if (!globalThis.crypto?.subtle) return fallbackHash(text);
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64(bytes) {
  if (typeof btoa === "function") {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return btoa(binary);
  }
  if (globalThis.Buffer) return globalThis.Buffer.from(bytes).toString("base64");
  throw new Error("Binärdaten können in dieser Umgebung nicht gesichert werden");
}

function base64ToBytes(value) {
  if (typeof atob === "function") {
    const binary = atob(value);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }
  if (globalThis.Buffer) return new Uint8Array(globalThis.Buffer.from(value, "base64"));
  throw new Error("Binärdaten können in dieser Umgebung nicht wiederhergestellt werden");
}

async function serializeExportRecord(record) {
  if (!record.content) return { ...record, content: null, contentIncluded: false };
  let bytes;
  if (typeof Blob !== "undefined" && record.content instanceof Blob) bytes = new Uint8Array(await record.content.arrayBuffer());
  else if (record.content instanceof Uint8Array) bytes = record.content;
  else if (record.content instanceof ArrayBuffer) bytes = new Uint8Array(record.content);
  else if (typeof record.content === "string") bytes = new TextEncoder().encode(record.content);
  else return { ...record, content: null, contentIncluded: false, contentUnavailable: true };
  return { ...record, content: { encoding: "base64", data: bytesToBase64(bytes), mimeType: record.mimeType || "application/octet-stream" }, contentIncluded: true };
}

function deserializeExportRecord(record) {
  if (!record.contentIncluded || record.content?.encoding !== "base64") return { ...record, content: null };
  const bytes = base64ToBytes(record.content.data || "");
  const content = typeof Blob !== "undefined" ? new Blob([bytes], { type: record.content.mimeType || record.mimeType || "application/octet-stream" }) : bytes;
  return { ...record, content };
}

async function workspaceHash(payload) {
  const snapshot = cloneValue(payload);
  if (snapshot.manifest) delete snapshot.manifest.contentHash;
  return calculateContentHash(snapshot);
}

async function workspaceDataHash(payload) {
  const snapshot = cloneValue(payload);
  if (snapshot.manifest) {
    delete snapshot.manifest.contentHash;
    delete snapshot.manifest.dataHash;
    delete snapshot.manifest.exportedAt;
  }
  return calculateContentHash(snapshot);
}

function isPortableSetting(setting) {
  const key = String(setting?.key || "");
  return Boolean(key)
    && !LOCAL_ONLY_SETTING_KEYS.has(key)
    && !LOCAL_ONLY_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function recordTimestamp(record) {
  const timestamp = Date.parse(record?.updatedAt || record?.createdAt || "");
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function preferIncomingRecord(localRecord, incomingRecord) {
  const timestampDifference = recordTimestamp(incomingRecord) - recordTimestamp(localRecord);
  if (timestampDifference !== 0) return timestampDifference > 0;
  return stableStringify(incomingRecord) > stableStringify(localRecord);
}

async function verifyWorkspacePayload(payload) {
  if (payload?.manifest?.format !== "finanzplanung-workspace" || payload.manifest.schemaVersion !== DATABASE_SCHEMA_VERSION || !Array.isArray(payload.cases)) throw new Error("Ungültige Arbeitsplatzsicherung");
  if (!/^[a-f0-9]{64}$/i.test(String(payload.manifest.contentHash || ""))) throw new Error("Arbeitsplatzsicherung besitzt keine verifizierbare SHA-256-Prüfsumme");
  const actualWorkspaceHash = await workspaceHash(payload);
  if (actualWorkspaceHash !== payload.manifest.contentHash) throw new Error("Prüfsumme der Arbeitsplatzsicherung stimmt nicht");
  if (payload.manifest.dataHash && await workspaceDataHash(payload) !== payload.manifest.dataHash) throw new Error("Datenprüfsumme der Arbeitsplatzsicherung stimmt nicht");
  if (Number(payload.manifest.caseCount) !== payload.cases.length) throw new Error("Fallanzahl im Sicherungsmanifest stimmt nicht");
  for (const record of payload.cases) {
    if (!record?.id || record.id !== record.caseId || record.plan?.caseVersionId !== record.id) throw new Error("Arbeitsplatzsicherung enthält eine ungültige Aktenreferenz");
    if (await calculateContentHash(record.plan) !== record.contentHash) throw new Error(`Prüfsumme der Akte ${record.id} stimmt nicht`);
  }
  for (const version of payload.versions || []) {
    if (!version?.id || !version.caseId || !version.plan || await calculateContentHash(version.plan) !== version.contentHash) throw new Error("Arbeitsplatzsicherung enthält eine beschädigte Version");
  }
  return payload;
}

class IndexedDbBackend {
  constructor(name = DATABASE_NAME) {
    this.name = name;
    this.database = null;
  }

  async open() {
    if (this.database) return this.database;
    const request = indexedDB.open(this.name, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const storeName of STORE_NAMES) {
        if (database.objectStoreNames.contains(storeName)) continue;
        const keyPath = storeName === "settings" ? "key" : "id";
        database.createObjectStore(storeName, { keyPath });
      }
    };
    this.database = await requestResult(request);
    this.database.onversionchange = () => {
      this.database.close();
      this.database = null;
    };
    return this.database;
  }

  async get(storeName, key) {
    const database = await this.open();
    return requestResult(database.transaction(storeName, "readonly").objectStore(storeName).get(key));
  }

  async getAll(storeName) {
    const database = await this.open();
    return requestResult(database.transaction(storeName, "readonly").objectStore(storeName).getAll());
  }

  async put(storeName, value) {
    const database = await this.open();
    const transaction = database.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).put(value);
    await transactionFinished(transaction);
    return value;
  }

  async delete(storeName, key) {
    const database = await this.open();
    const transaction = database.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).delete(key);
    await transactionFinished(transaction);
  }

  async deleteMany(storeName, keys) {
    if (!keys.length) return;
    const database = await this.open();
    const transaction = database.transaction(storeName, "readwrite");
    const store = transaction.objectStore(storeName);
    keys.forEach((key) => store.delete(key));
    await transactionFinished(transaction);
  }

  async runTransaction(storeNames, operation) {
    const database = await this.open();
    const transaction = database.transaction([...new Set(storeNames)], "readwrite");
    const finished = transactionFinished(transaction);
    const adapter = {
      get: (storeName, key) => requestResult(transaction.objectStore(storeName).get(key)),
      getAll: (storeName) => requestResult(transaction.objectStore(storeName).getAll()),
      put: async (storeName, value) => { await requestResult(transaction.objectStore(storeName).put(value)); return value; },
      delete: async (storeName, key) => { await requestResult(transaction.objectStore(storeName).delete(key)); },
      deleteMany: async (storeName, keys) => { for (const key of keys) await requestResult(transaction.objectStore(storeName).delete(key)); }
    };
    try {
      const result = await operation(adapter);
      await finished;
      return result;
    } catch (error) {
      try { transaction.abort(); } catch {}
      try { await finished; } catch {}
      throw error;
    }
  }
}

class LocalStorageBackend {
  constructor(name = DATABASE_NAME) {
    this.key = `${name}-fallback-v${DATABASE_VERSION}`;
    this.state = null;
  }

  async open() {
    const raw = localStorage.getItem(this.key);
    if (raw) {
      try {
        this.state = JSON.parse(raw);
      } catch (error) {
        throw new Error(`Lokaler Datenspeicher ist beschädigt und wurde nicht überschrieben: ${error.message}`);
      }
      if (!this.state || typeof this.state !== "object" || Array.isArray(this.state)) throw new Error("Lokaler Datenspeicher besitzt ein ungültiges Format");
    } else this.state = emptyState();
    STORE_NAMES.forEach((storeName) => { this.state[storeName] ||= {}; });
    return this.state;
  }

  persist(state = this.state) {
    localStorage.setItem(this.key, JSON.stringify(state));
    this.state = state;
  }

  async get(storeName, key) {
    await this.open();
    const value = this.state[storeName][key];
    return value == null ? undefined : cloneValue(value);
  }

  async getAll(storeName) {
    await this.open();
    return Object.values(this.state[storeName]).map(cloneValue);
  }

  async put(storeName, value) {
    return this.runTransaction([storeName], async (transaction) => transaction.put(storeName, value));
  }

  async delete(storeName, key) {
    await this.runTransaction([storeName], async (transaction) => transaction.delete(storeName, key));
  }

  async deleteMany(storeName, keys) {
    await this.runTransaction([storeName], async (transaction) => transaction.deleteMany(storeName, keys));
  }

  async runTransaction(storeNames, operation) {
    return withNamedLock(this.key, async () => {
      const latest = await this.open();
      const working = cloneValue(latest);
      storeNames.forEach((storeName) => { working[storeName] ||= {}; });
      const adapter = {
        get: async (storeName, key) => {
          const value = working[storeName]?.[key];
          return value == null ? undefined : cloneValue(value);
        },
        getAll: async (storeName) => Object.values(working[storeName] || {}).map(cloneValue),
        put: async (storeName, value) => {
          const key = storeName === "settings" ? value.key : value.id;
          const safeValue = storeName === "exportHistory" && value.content ? { ...value, content: null, contentUnavailable: true } : value;
          working[storeName][key] = cloneValue(safeValue);
          return value;
        },
        delete: async (storeName, key) => { delete working[storeName][key]; },
        deleteMany: async (storeName, keys) => { keys.forEach((key) => delete working[storeName][key]); }
      };
      const result = await operation(adapter);
      this.persist(working);
      return result;
    });
  }
}

export class FinanceDataStore {
  constructor(backend) {
    this.backend = backend;
    this.writeQueue = Promise.resolve();
  }

  queueWrite(operation) {
    const queued = this.writeQueue.then(operation, operation);
    this.writeQueue = queued.catch(() => {});
    return queued;
  }

  async runAtomic(storeNames, operation) {
    if (typeof this.backend.runTransaction === "function") return this.backend.runTransaction(storeNames, operation);
    return operation(this.backend);
  }

  async initialize() {
    await this.backend.open();
    await this.setSetting("databaseSchemaVersion", DATABASE_SCHEMA_VERSION);
    return this;
  }

  async getSetting(key, fallback = null) {
    const record = await this.backend.get("settings", key);
    return record ? record.value : fallback;
  }

  async setSetting(key, value) {
    await this.backend.put("settings", { key, value, updatedAt: new Date().toISOString() });
    return value;
  }

  async listCases({ includeArchived = false } = {}) {
    const records = await this.backend.getAll("cases");
    return records
      .filter((record) => includeArchived || !record.archived)
      .sort((first, second) => String(second.updatedAt || "").localeCompare(String(first.updatedAt || "")));
  }

  async getCase(caseId) {
    return this.backend.get("cases", caseId);
  }

  async saveDraft(caseId, plan) {
    const record = { id: caseId, caseId, plan: cloneValue(plan), updatedAt: new Date().toISOString() };
    await this.backend.put("drafts", record);
    return record;
  }

  async getDraft(caseId) {
    return this.backend.get("drafts", caseId);
  }

  async deleteDraft(caseId) {
    await this.backend.delete("drafts", caseId);
  }

  async saveCase(plan, options = {}) {
    return this.queueWrite(() => this.saveCaseInternal(plan, options));
  }

  async saveCaseInternal(plan, options = {}) {
    const now = new Date().toISOString();
    const caseId = plan.caseVersionId || plan.id || createId("case");
    const existing = await this.getCase(caseId);
    if (options.expectedContentHash != null && String(existing?.contentHash || "") !== String(options.expectedContentHash || "")) {
      throw new DataConflictError("Die Akte wurde seit dem Öffnen verändert", { caseId, expectedContentHash: options.expectedContentHash, actualContentHash: existing?.contentHash || null });
    }
    if (options.expectedVersionNumber != null && Number(existing?.versionNumber || 0) !== Number(options.expectedVersionNumber)) {
      throw new DataConflictError("Die erwartete Aktenversion ist nicht mehr aktuell", { caseId, expectedVersionNumber: options.expectedVersionNumber, actualVersionNumber: existing?.versionNumber || 0 });
    }
    const incomingVersion = Math.max(1, Number(plan.versionNumber || 1));
    const versionNumber = options.preserveVersion && !existing ? incomingVersion : existing ? Math.max(Number(existing.versionNumber || 0) + 1, incomingVersion) : incomingVersion;
    const savedPlan = cloneValue({ ...plan, caseVersionId: caseId, versionNumber, parentContentHash: existing?.contentHash || plan.parentContentHash || null, updatedAt: now, createdAt: existing?.createdAt || plan.createdAt || now });
    const contentHash = await calculateContentHash(savedPlan);
    const record = {
      id: caseId,
      caseId,
      displayName: savedPlan.customer?.displayName || "Fiktiver Testfall",
      caseLabel: savedPlan.customer?.caseLabel || "Fiktive Arbeitskopie",
      createdAt: existing?.createdAt || savedPlan.createdAt,
      updatedAt: now,
      versionNumber,
      contentHash,
      archived: existing?.archived === true,
      plan: savedPlan
    };
    const version = {
      id: createId("version"),
      caseId,
      versionNumber,
      createdAt: now,
      contentHash,
      summary: options.summary || "Planstand gespeichert",
      source: options.source || "local",
      originVersionId: options.originVersionId || null,
      plan: savedPlan
    };
    const auditEvent = {
      id: createId("audit"),
      caseId,
      versionNumber,
      createdAt: now,
      action: options.action || "case.saved",
      summary: options.summary || "Planstand gespeichert",
      metadata: options.metadata || {}
    };
    const stores = ["cases", "versions", "auditEvents", "drafts", "settings"];
    const commit = async (storage) => {
      const current = await storage.get("cases", caseId);
      if (String(current?.contentHash || "") !== String(existing?.contentHash || "")) {
        throw new DataConflictError("Die Akte wurde parallel verändert", { caseId, expectedContentHash: existing?.contentHash || null, actualContentHash: current?.contentHash || null });
      }
      await storage.put("cases", record);
      await storage.put("versions", version);
      await storage.put("auditEvents", auditEvent);
      await storage.delete("drafts", caseId);
      await storage.put("settings", { key: "activeCaseId", value: caseId, updatedAt: now });
      return { record, version, auditEvent, plan: savedPlan };
    };
    if (typeof this.backend.runTransaction === "function") return this.backend.runTransaction(stores, commit);

    const previousDraft = await this.backend.get("drafts", caseId);
    const previousActiveCase = await this.backend.get("settings", "activeCaseId");
    try {
      return await commit(this.backend);
    } catch (error) {
      if (existing) await this.backend.put("cases", existing); else await this.backend.delete("cases", caseId);
      await this.backend.delete("versions", version.id);
      await this.backend.delete("auditEvents", auditEvent.id);
      if (previousDraft) await this.backend.put("drafts", previousDraft); else await this.backend.delete("drafts", caseId);
      if (previousActiveCase) await this.backend.put("settings", previousActiveCase); else await this.backend.delete("settings", "activeCaseId");
      throw error;
    }
  }

  async createCase(templatePlan, customer = {}) {
    const caseId = createId("case");
    const plan = cloneValue(templatePlan);
    plan.caseVersionId = caseId;
    plan.versionNumber = 1;
    plan.updatedAt = null;
    plan.createdAt = null;
    plan.customer = {
      ...(plan.customer || {}),
      displayName: customer.displayName || "Neuer fiktiver Testfall",
      birthDate: customer.birthDate || "",
      caseLabel: customer.caseLabel || "Fiktive Arbeitskopie"
    };
    return this.saveCase(plan, { preserveVersion: true, action: "case.created", summary: "Fiktive Kundenakte angelegt" });
  }

  async duplicateCase(caseId, customer = {}) {
    const source = await this.getCase(caseId);
    if (!source) throw new Error("Ausgangsakte wurde nicht gefunden");
    return this.createCase(source.plan, {
      displayName: customer.displayName || `${source.displayName} – Kopie`,
      birthDate: customer.birthDate || source.plan.customer?.birthDate || "",
      caseLabel: customer.caseLabel || `${source.caseLabel} – Szenariokopie`
    });
  }

  async archiveCase(caseId, archived = true) {
    const record = await this.getCase(caseId);
    if (!record) throw new Error("Kundenakte wurde nicht gefunden");
    record.archived = archived;
    record.updatedAt = new Date().toISOString();
    await this.backend.put("cases", record);
    await this.addAuditEvent(caseId, archived ? "case.archived" : "case.reactivated", archived ? "Kundenakte archiviert" : "Kundenakte reaktiviert", { versionNumber: record.versionNumber });
    return record;
  }

  async deleteCase(caseId) {
    return this.queueWrite(async () => {
      const stores = ["cases", "drafts", "versions", "auditEvents", "scenarios", "exportHistory", "settings"];
      return this.runAtomic(stores, async (storage) => {
        const deletedAt = new Date().toISOString();
        for (const storeName of ["versions", "auditEvents", "scenarios", "exportHistory"]) {
          const records = await storage.getAll(storeName);
          await storage.deleteMany(storeName, records.filter((record) => record.caseId === caseId).map((record) => record.id));
        }
        await storage.delete("drafts", caseId);
        await storage.delete("cases", caseId);
        await storage.put("settings", { key: `deletedCase:${caseId}`, value: { caseId, deletedAt }, updatedAt: deletedAt });
        const activeCase = await storage.get("settings", "activeCaseId");
        if (activeCase?.value === caseId) await storage.put("settings", { key: "activeCaseId", value: null, updatedAt: deletedAt });
      });
    });
  }

  async listVersions(caseId) {
    const records = await this.backend.getAll("versions");
    return records.filter((record) => record.caseId === caseId).sort((first, second) => second.versionNumber - first.versionNumber || String(second.createdAt).localeCompare(String(first.createdAt)));
  }

  async getVersion(versionId) {
    return this.backend.get("versions", versionId);
  }

  async restoreVersion(versionId) {
    const version = await this.getVersion(versionId);
    if (!version) throw new Error("Version wurde nicht gefunden");
    return this.saveCase(version.plan, {
      action: "version.restored",
      summary: `Version ${version.versionNumber} wiederhergestellt`,
      originVersionId: version.id,
      metadata: { restoredVersionNumber: version.versionNumber }
    });
  }

  async addAuditEvent(caseId, action, summary, metadata = {}) {
    const record = { id: createId("audit"), caseId, action, summary, metadata, createdAt: new Date().toISOString() };
    await this.backend.put("auditEvents", record);
    return record;
  }

  async listAuditEvents(caseId) {
    const records = await this.backend.getAll("auditEvents");
    return records.filter((record) => record.caseId === caseId).sort((first, second) => String(second.createdAt).localeCompare(String(first.createdAt)));
  }

  async saveScenario(caseId, scenario) {
    const now = new Date().toISOString();
    const existing = scenario.id ? await this.backend.get("scenarios", scenario.id) : null;
    const record = {
      id: scenario.id || createId("scenario"),
      caseId,
      name: scenario.name || "Unbenanntes Szenario",
      description: scenario.description || "",
      color: scenario.color || "blue",
      baseVersionNumber: Number(scenario.baseVersionNumber || 0),
      assumptions: cloneValue(scenario.assumptions || {}),
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };
    record.contentHash = await calculateContentHash(record.assumptions);
    await this.backend.put("scenarios", record);
    await this.addAuditEvent(caseId, existing ? "scenario.updated" : "scenario.created", `${existing ? "Szenario aktualisiert" : "Szenario angelegt"}: ${record.name}`, { scenarioId: record.id });
    return record;
  }

  async listScenarios(caseId) {
    const records = await this.backend.getAll("scenarios");
    return records.filter((record) => record.caseId === caseId).sort((first, second) => String(second.updatedAt).localeCompare(String(first.updatedAt)));
  }

  async deleteScenario(scenarioId) {
    const scenario = await this.backend.get("scenarios", scenarioId);
    if (!scenario) return;
    await this.backend.delete("scenarios", scenarioId);
    await this.setSetting(`deletedScenario:${scenarioId}`, { scenarioId, caseId: scenario.caseId, deletedAt: new Date().toISOString() });
    await this.addAuditEvent(scenario.caseId, "scenario.deleted", `Szenario gelöscht: ${scenario.name}`, { scenarioId });
  }

  async recordExport(caseId, exportData) {
    const record = {
      id: createId("export"),
      caseId,
      versionNumber: Number(exportData.versionNumber || 0),
      type: exportData.type || "file",
      filename: exportData.filename || "export.dat",
      mimeType: exportData.mimeType || "application/octet-stream",
      size: Number(exportData.size || exportData.content?.size || exportData.content?.byteLength || 0),
      contentHash: exportData.contentHash || null,
      snapshotHash: exportData.snapshotHash || null,
      snapshotState: exportData.snapshotState === "draft" ? "draft" : "saved",
      content: exportData.content || null,
      createdAt: new Date().toISOString()
    };
    await this.backend.put("exportHistory", record);
    await this.addAuditEvent(caseId, "export.created", `Export erstellt: ${record.filename}`, { exportId: record.id, type: record.type, versionNumber: record.versionNumber });
    return record;
  }

  async listExports(caseId) {
    const records = await this.backend.getAll("exportHistory");
    return records.filter((record) => record.caseId === caseId).sort((first, second) => String(second.createdAt).localeCompare(String(first.createdAt)));
  }

  async getExport(exportId) {
    return this.backend.get("exportHistory", exportId);
  }

  async deleteExport(exportId) {
    const record = await this.getExport(exportId);
    if (!record) return;
    await this.backend.delete("exportHistory", exportId);
    await this.setSetting(`deletedExport:${exportId}`, { exportId, caseId: record.caseId, deletedAt: new Date().toISOString() });
    await this.addAuditEvent(record.caseId, "export.deleted", `Export gelöscht: ${record.filename}`, { exportId });
  }

  async exportWorkspace(options = {}) {
    const [cases, drafts, versions, auditEvents, scenarios, exportHistory, settings] = await Promise.all([
      this.backend.getAll("cases"),
      this.backend.getAll("drafts"),
      this.backend.getAll("versions"),
      this.backend.getAll("auditEvents"),
      this.backend.getAll("scenarios"),
      this.backend.getAll("exportHistory"),
      this.backend.getAll("settings")
    ]);
    const serializableSettings = settings.filter((setting) => {
      try { JSON.stringify(setting.value); return true; } catch { return false; }
    });
    const serializedExports = options.includeExportContent === false
      ? exportHistory.map((record) => ({ ...record, content: null, contentIncluded: false, contentExcluded: true }))
      : await Promise.all(exportHistory.map(serializeExportRecord));
    const backup = {
      manifest: {
        format: "finanzplanung-workspace",
        schemaVersion: DATABASE_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        caseCount: cases.length,
        draftCount: drafts.length,
        exportContentCount: serializedExports.filter((record) => record.contentIncluded).length
      },
      cases,
      drafts,
      versions,
      auditEvents,
      scenarios,
      exportHistory: serializedExports,
      settings: serializableSettings.filter(isPortableSetting)
    };
    backup.manifest.dataHash = await workspaceDataHash(backup);
    backup.manifest.contentHash = await workspaceHash(backup);
    return backup;
  }

  async importWorkspace(payload) {
    await verifyWorkspacePayload(payload);
    const existingCases = await this.listCases({ includeArchived: true });
    const conflicts = [];
    const acceptedCaseIds = new Set();
    for (const record of payload.cases) {
      const existing = existingCases.find((entry) => entry.id === record.id);
      if (existing && existing.contentHash !== record.contentHash) {
        conflicts.push({ caseId: record.id, localHash: existing.contentHash, importedHash: record.contentHash, displayName: record.displayName });
        continue;
      }
      acceptedCaseIds.add(record.id);
    }
    const collections = [
      ["drafts", payload.drafts || []],
      ["versions", payload.versions || []],
      ["auditEvents", payload.auditEvents || []],
      ["scenarios", payload.scenarios || []],
      ["exportHistory", (payload.exportHistory || []).map(deserializeExportRecord)]
    ];
    const stores = ["cases", "drafts", "versions", "auditEvents", "scenarios", "exportHistory", "settings"];
    await this.queueWrite(() => this.runAtomic(stores, async (storage) => {
      for (const record of payload.cases.filter((entry) => acceptedCaseIds.has(entry.id))) {
        const existing = await storage.get("cases", record.id);
        if (!existing) await storage.put("cases", record);
      }
      for (const [storeName, records] of collections) {
        for (const record of records.filter((entry) => acceptedCaseIds.has(entry.caseId))) {
          const existing = await storage.get(storeName, record.id);
          if (!existing) await storage.put(storeName, record);
        }
      }
      for (const setting of payload.settings || []) {
        if (!isPortableSetting(setting)) continue;
        await storage.put("settings", setting);
      }
    }));
    return { importedCases: acceptedCaseIds.size, skippedCases: payload.cases.length - acceptedCaseIds.size, conflicts };
  }

  async mergeWorkspace(payload, options = {}) {
    await verifyWorkspacePayload(payload);
    const incomingCollections = {
      cases: payload.cases || [],
      drafts: payload.drafts || [],
      versions: payload.versions || [],
      auditEvents: payload.auditEvents || [],
      scenarios: payload.scenarios || [],
      exportHistory: (payload.exportHistory || []).map(deserializeExportRecord),
      settings: (payload.settings || []).filter(isPortableSetting)
    };
    const source = options.source || "cloud";
    return this.queueWrite(async () => {
      const localCollections = Object.fromEntries(await Promise.all(STORE_NAMES.map(async (storeName) => [storeName, await this.backend.getAll(storeName)])));
      const maps = Object.fromEntries(STORE_NAMES.map((storeName) => [storeName, new Map(localCollections[storeName].map((record) => [storeName === "settings" ? record.key : record.id, record]))]));
      const writes = Object.fromEntries(STORE_NAMES.map((storeName) => [storeName, new Map()]));
      const deletes = Object.fromEntries(STORE_NAMES.map((storeName) => [storeName, new Set()]));
      const conflicts = [];
      let importedCases = 0;
      let updatedCases = 0;

      const stagePut = (storeName, record) => {
        const key = storeName === "settings" ? record.key : record.id;
        maps[storeName].set(key, record);
        writes[storeName].set(key, record);
        deletes[storeName].delete(key);
      };
      const stageDelete = (storeName, key) => {
        maps[storeName].delete(key);
        writes[storeName].delete(key);
        deletes[storeName].add(key);
      };
      const preservePlan = async (caseId, plan, contentHash, label, createdAt) => {
        if (!plan || !contentHash) return;
        const alreadyStored = [...maps.versions.values()].some((version) => version.caseId === caseId && version.contentHash === contentHash);
        if (alreadyStored) return;
        stagePut("versions", {
          id: `merge-version-${caseId}-${String(contentHash).slice(0, 24)}`,
          caseId,
          versionNumber: Number(plan.versionNumber || 0),
          createdAt: createdAt || new Date().toISOString(),
          contentHash,
          summary: label,
          source,
          originVersionId: null,
          plan: cloneValue(plan)
        });
      };

      for (const storeName of ["versions", "auditEvents", "scenarios", "exportHistory"]) {
        for (const incomingRecord of incomingCollections[storeName]) {
          const localRecord = maps[storeName].get(incomingRecord.id);
          if (!localRecord) {
            stagePut(storeName, incomingRecord);
            continue;
          }
          if (stableStringify(localRecord) === stableStringify(incomingRecord)) continue;
          if (storeName === "scenarios" && preferIncomingRecord(localRecord, incomingRecord)) stagePut(storeName, incomingRecord);
        }
      }

      for (const incomingCase of incomingCollections.cases) {
        const localCase = maps.cases.get(incomingCase.id);
        if (!localCase) {
          stagePut("cases", incomingCase);
          importedCases += 1;
          continue;
        }
        if (localCase.contentHash === incomingCase.contentHash) {
          if (preferIncomingRecord(localCase, incomingCase)) stagePut("cases", incomingCase);
          continue;
        }
        const incomingDescendsFromLocal = incomingCase.plan?.parentContentHash === localCase.contentHash;
        const localDescendsFromIncoming = localCase.plan?.parentContentHash === incomingCase.contentHash;
        const incomingWins = incomingDescendsFromLocal || (!localDescendsFromIncoming && preferIncomingRecord(localCase, incomingCase));
        const winner = incomingWins ? incomingCase : localCase;
        const loser = incomingWins ? localCase : incomingCase;
        await preservePlan(incomingCase.id, loser.plan, loser.contentHash, "Automatisch gesicherter Stand aus Geräteabgleich", loser.updatedAt);
        if (!incomingDescendsFromLocal && !localDescendsFromIncoming) {
          conflicts.push({
            type: "case",
            caseId: incomingCase.id,
            displayName: incomingCase.displayName || localCase.displayName,
            localHash: localCase.contentHash,
            incomingHash: incomingCase.contentHash,
            selected: incomingWins ? "incoming" : "local"
          });
        }
        if (winner === incomingCase) {
          stagePut("cases", incomingCase);
          updatedCases += 1;
        }
      }

      const incomingDrafts = new Map(incomingCollections.drafts.map((draft) => [draft.caseId || draft.id, draft]));
      const draftCaseIds = new Set([...maps.drafts.keys(), ...incomingDrafts.keys()]);
      for (const caseId of draftCaseIds) {
        const localDraft = maps.drafts.get(caseId);
        const incomingDraft = incomingDrafts.get(caseId);
        const selectedDraft = !localDraft ? incomingDraft : !incomingDraft ? localDraft : preferIncomingRecord(localDraft, incomingDraft) ? incomingDraft : localDraft;
        const selectedCase = maps.cases.get(caseId);
        if (!selectedDraft || recordTimestamp(selectedDraft) <= recordTimestamp(selectedCase)) {
          if (localDraft) stageDelete("drafts", caseId);
          continue;
        }
        if (localDraft && incomingDraft && stableStringify(localDraft.plan) !== stableStringify(incomingDraft.plan)) {
          const losingDraft = selectedDraft === incomingDraft ? localDraft : incomingDraft;
          const losingHash = await calculateContentHash(losingDraft.plan);
          await preservePlan(caseId, losingDraft.plan, losingHash, "Automatisch gesicherter Konfliktentwurf", losingDraft.updatedAt);
          conflicts.push({ type: "draft", caseId, selected: selectedDraft === incomingDraft ? "incoming" : "local" });
        }
        if (selectedDraft === incomingDraft) stagePut("drafts", incomingDraft);
      }

      for (const incomingSetting of incomingCollections.settings) {
        const localSetting = maps.settings.get(incomingSetting.key);
        if (!localSetting || preferIncomingRecord(localSetting, incomingSetting)) stagePut("settings", incomingSetting);
      }

      for (const conflict of conflicts) {
        const conflictKey = `${conflict.type}-${conflict.caseId}-${String(conflict.incomingHash || conflict.selected).slice(0, 16)}`;
        if (maps.auditEvents.has(`merge-audit-${conflictKey}`)) continue;
        stagePut("auditEvents", {
          id: `merge-audit-${conflictKey}`,
          caseId: conflict.caseId,
          action: "sync.conflict.preserved",
          summary: "Abweichender Gerätestand als wiederherstellbare Version gesichert",
          metadata: cloneValue(conflict),
          createdAt: new Date().toISOString()
        });
      }

      for (const setting of [...maps.settings.values()]) {
        const deletedAt = Date.parse(setting.value?.deletedAt || setting.updatedAt || "") || 0;
        if (setting.key.startsWith("deletedCase:")) {
          const caseId = setting.value?.caseId || setting.key.slice("deletedCase:".length);
          const caseRecord = maps.cases.get(caseId);
          if (caseRecord && deletedAt < recordTimestamp(caseRecord)) continue;
          stageDelete("cases", caseId);
          stageDelete("drafts", caseId);
          for (const storeName of ["versions", "auditEvents", "scenarios", "exportHistory"]) {
            for (const record of [...maps[storeName].values()]) if (record.caseId === caseId) stageDelete(storeName, record.id);
          }
          if (maps.settings.get("activeCaseId")?.value === caseId) stagePut("settings", { key: "activeCaseId", value: null, updatedAt: setting.updatedAt });
        }
        if (setting.key.startsWith("deletedScenario:")) {
          const scenarioId = setting.value?.scenarioId || setting.key.slice("deletedScenario:".length);
          const scenario = maps.scenarios.get(scenarioId);
          if (!scenario || deletedAt >= recordTimestamp(scenario)) stageDelete("scenarios", scenarioId);
        }
        if (setting.key.startsWith("deletedExport:")) {
          const exportId = setting.value?.exportId || setting.key.slice("deletedExport:".length);
          const exportRecord = maps.exportHistory.get(exportId);
          if (!exportRecord || deletedAt >= recordTimestamp(exportRecord)) stageDelete("exportHistory", exportId);
        }
      }

      await this.runAtomic(STORE_NAMES, async (storage) => {
        for (const storeName of STORE_NAMES) {
          for (const key of deletes[storeName]) await storage.delete(storeName, key);
          for (const record of writes[storeName].values()) await storage.put(storeName, record);
        }
      });
      return { importedCases, updatedCases, conflicts, changed: STORE_NAMES.some((storeName) => writes[storeName].size || deletes[storeName].size) };
    });
  }
}

export function createFinanceDataStore(options = {}) {
  const backend = typeof indexedDB === "undefined" ? new LocalStorageBackend(options.name) : new IndexedDbBackend(options.name);
  return new FinanceDataStore(backend);
}
