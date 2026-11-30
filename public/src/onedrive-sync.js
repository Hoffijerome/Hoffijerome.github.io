export const ONEDRIVE_WORKSPACE_FILENAME = "3D-Finanzplaner-Arbeitsplatz.json";
export const ONEDRIVE_SCOPES = ["openid", "profile", "offline_access", "Files.ReadWrite.AppFolder"];

const GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";
const MAX_WORKSPACE_BYTES = 50 * 1024 * 1024;

export class OneDriveSyncError extends Error {
  constructor(message, code = "onedrive_error", details = {}) {
    super(message);
    this.name = "OneDriveSyncError";
    this.code = code;
    this.details = details;
  }
}

function defaultRedirectUri(locationValue = globalThis.location) {
  if (!locationValue?.href) return "http://localhost/";
  return new URL("./", locationValue.href).href;
}

export function normalizeOneDriveConfig(config = {}, locationValue = globalThis.location) {
  return {
    clientId: String(config.clientId || "").trim(),
    tenantId: String(config.tenantId || "organizations").trim() || "organizations",
    redirectUri: String(config.redirectUri || defaultRedirectUri(locationValue)).trim(),
    workspaceFilename: String(config.workspaceFilename || ONEDRIVE_WORKSPACE_FILENAME).trim() || ONEDRIVE_WORKSPACE_FILENAME
  };
}

export function isOneDriveConfigReady(config = {}) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(config.clientId || "").trim());
}

function graphItemPath(filename, content = false) {
  const encodedFilename = encodeURIComponent(filename);
  return `/me/drive/special/approot:/${encodedFilename}${content ? ":/content" : ""}`;
}

async function responseError(response) {
  let payload = null;
  try { payload = await response.clone().json(); } catch {}
  const graphMessage = payload?.error?.message;
  const message = graphMessage || `OneDrive antwortet mit Status ${response.status}`;
  const code = response.status === 412 ? "cloud_version_conflict" : response.status === 401 ? "authentication_required" : "graph_request_failed";
  return new OneDriveSyncError(message, code, { status: response.status, payload });
}

export class OneDriveWorkspaceSync {
  constructor({ dataStore, msalLibrary = globalThis.msal, fetchImpl = globalThis.fetch, locationValue = globalThis.location, now = () => new Date() } = {}) {
    if (!dataStore) throw new Error("Ein Datenspeicher ist erforderlich");
    this.dataStore = dataStore;
    this.msalLibrary = msalLibrary;
    this.fetchImpl = fetchImpl;
    this.locationValue = locationValue;
    this.now = now;
    this.config = normalizeOneDriveConfig({}, locationValue);
    this.client = null;
    this.account = null;
    this.initialized = false;
  }

  async initialize(config = {}) {
    this.config = normalizeOneDriveConfig(config, this.locationValue);
    if (!isOneDriveConfigReady(this.config)) return this.getStatus();
    if (!this.msalLibrary?.PublicClientApplication) throw new OneDriveSyncError("Microsoft-Anmeldebibliothek konnte nicht geladen werden", "msal_unavailable");
    this.client = new this.msalLibrary.PublicClientApplication({
      auth: {
        clientId: this.config.clientId,
        authority: `https://login.microsoftonline.com/${encodeURIComponent(this.config.tenantId)}`,
        redirectUri: this.config.redirectUri,
        postLogoutRedirectUri: this.config.redirectUri,
        navigateToLoginRequestUrl: false
      },
      cache: { cacheLocation: "localStorage", storeAuthStateInCookie: false },
      system: { allowPlatformBroker: false }
    });
    await this.client.initialize();
    const redirectResult = await this.client.handleRedirectPromise();
    this.account = redirectResult?.account || this.client.getActiveAccount?.() || this.client.getAllAccounts?.()[0] || null;
    if (this.account) this.client.setActiveAccount?.(this.account);
    this.initialized = true;
    return this.getStatus();
  }

  getStatus() {
    return {
      configured: isOneDriveConfigReady(this.config),
      initialized: this.initialized,
      connected: Boolean(this.account),
      accountName: this.account?.name || "",
      accountUsername: this.account?.username || "",
      redirectUri: this.config.redirectUri,
      tenantId: this.config.tenantId
    };
  }

  async signIn() {
    if (!this.initialized || !this.client) throw new OneDriveSyncError("Die Microsoft-Verbindung ist noch nicht eingerichtet", "configuration_required");
    const result = await this.client.loginPopup({ scopes: ONEDRIVE_SCOPES, prompt: "select_account" });
    this.account = result?.account || this.client.getAllAccounts?.()[0] || null;
    if (!this.account) throw new OneDriveSyncError("Microsoft-Anmeldung wurde nicht abgeschlossen", "authentication_required");
    this.client.setActiveAccount?.(this.account);
    return this.getStatus();
  }

  async signOut() {
    if (this.client && this.account) await this.client.logoutPopup({ account: this.account, postLogoutRedirectUri: this.config.redirectUri });
    this.account = null;
    return this.getStatus();
  }

  async accessToken({ interactive = false } = {}) {
    if (!this.client || !this.account) throw new OneDriveSyncError("Bitte zuerst mit Microsoft anmelden", "authentication_required");
    try {
      const result = await this.client.acquireTokenSilent({ scopes: ONEDRIVE_SCOPES, account: this.account });
      return result.accessToken;
    } catch (error) {
      if (!interactive) throw new OneDriveSyncError("Microsoft-Anmeldung muss erneuert werden", "interaction_required", { cause: error?.errorCode || error?.message });
      const result = await this.client.acquireTokenPopup({ scopes: ONEDRIVE_SCOPES, account: this.account });
      return result.accessToken;
    }
  }

  async graphRequest(path, options = {}) {
    const accessToken = await this.accessToken({ interactive: options.interactive === true });
    let response;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 15000) : null;
    try {
      response = await this.fetchImpl(`${GRAPH_BASE_URL}${path}`, {
        method: options.method || "GET",
        headers: { Authorization: `Bearer ${accessToken}`, ...(options.headers || {}) },
        body: options.body,
        redirect: "follow",
        signal: controller?.signal
      });
    } catch (error) {
      const message = error?.name === "AbortError" ? "OneDrive antwortet nicht innerhalb von 15 Sekunden" : "OneDrive ist derzeit nicht erreichbar";
      throw new OneDriveSyncError(message, "network_error", { cause: error?.message });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
    if (options.allowNotFound && response.status === 404) return null;
    if (!response.ok) throw await responseError(response);
    return response;
  }

  async readRemoteWorkspace({ interactive = false } = {}) {
    const metadataResponse = await this.graphRequest(graphItemPath(this.config.workspaceFilename), { allowNotFound: true, interactive });
    if (!metadataResponse) return null;
    const metadata = await metadataResponse.json();
    const contentResponse = await this.graphRequest(graphItemPath(this.config.workspaceFilename, true), { interactive });
    let workspace;
    try { workspace = JSON.parse(await contentResponse.text()); } catch { throw new OneDriveSyncError("Die OneDrive-Arbeitsplatzdatei ist beschädigt", "invalid_cloud_workspace"); }
    return { workspace, metadata, etag: metadata.eTag || metadata.etag || null };
  }

  async writeRemoteWorkspace(workspace, { etag = null, interactive = false } = {}) {
    const content = JSON.stringify(workspace);
    const size = new TextEncoder().encode(content).byteLength;
    if (size > MAX_WORKSPACE_BYTES) throw new OneDriveSyncError("Der Arbeitsplatz ist größer als 50 MB und kann nicht automatisch synchronisiert werden", "workspace_too_large", { size });
    const headers = { "Content-Type": "application/json; charset=utf-8" };
    if (etag) headers["If-Match"] = etag;
    const response = await this.graphRequest(graphItemPath(this.config.workspaceFilename, true), { method: "PUT", headers, body: content, interactive });
    return response.json();
  }

  async sync({ interactive = false, maxAttempts = 3, onProgress = () => {} } = {}) {
    if (!this.account) throw new OneDriveSyncError("Bitte zuerst mit Microsoft anmelden", "authentication_required");
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        onProgress("download", attempt);
        const remote = await this.readRemoteWorkspace({ interactive });
        let mergeResult = { importedCases: 0, updatedCases: 0, conflicts: [], changed: false };
        if (remote) {
          const localBefore = await this.dataStore.exportWorkspace({ includeExportContent: false });
          if (!remote.workspace?.manifest?.dataHash || remote.workspace.manifest.dataHash !== localBefore.manifest.dataHash) {
            mergeResult = await this.dataStore.mergeWorkspace(remote.workspace, { source: "onedrive" });
          }
        }
        const workspace = await this.dataStore.exportWorkspace({ includeExportContent: false });
        let metadata = remote?.metadata || null;
        let uploaded = false;
        if (!remote || remote.workspace?.manifest?.dataHash !== workspace.manifest.dataHash) {
          onProgress("upload", attempt);
          metadata = await this.writeRemoteWorkspace(workspace, { etag: remote?.etag || null, interactive });
          uploaded = true;
        }
        const synchronizedAt = this.now().toISOString();
        const state = {
          synchronizedAt,
          dataHash: workspace.manifest.dataHash,
          etag: metadata?.eTag || metadata?.etag || remote?.etag || null,
          accountUsername: this.account.username || "",
          accountName: this.account.name || "",
          uploaded,
          conflicts: mergeResult.conflicts.length
        };
        await this.dataStore.setSetting("oneDriveSyncState", state);
        onProgress("complete", attempt);
        return { ...state, mergeResult, metadata, workspace };
      } catch (error) {
        lastError = error;
        if (error?.code !== "cloud_version_conflict" || attempt >= maxAttempts) throw error;
        onProgress("retry", attempt);
      }
    }
    throw lastError || new OneDriveSyncError("OneDrive-Abgleich konnte nicht abgeschlossen werden");
  }
}
