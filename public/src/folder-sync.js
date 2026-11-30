import { createCustomerPackage, verifyCustomerPackage } from "./cloud-package.js";

export class SyncConflictError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "SyncConflictError";
    this.details = details;
  }
}

export function supportsFolderSync() {
  return typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";
}

export async function chooseSyncDirectory() {
  if (!supportsFolderSync()) throw new Error("Dieser Browser unterstützt keine direkte Ordnerfreigabe");
  const handle = await window.showDirectoryPicker({ id: "finanzplanung-onedrive", mode: "readwrite", startIn: "documents" });
  await ensureDirectoryPermission(handle, true);
  return handle;
}

export async function ensureDirectoryPermission(handle, write = false) {
  if (!handle) throw new Error("Kein Synchronisationsordner ausgewählt");
  const mode = write ? "readwrite" : "read";
  if (await handle.queryPermission?.({ mode }) === "granted") return true;
  if (await handle.requestPermission?.({ mode }) === "granted") return true;
  throw new Error("Der Zugriff auf den Synchronisationsordner wurde nicht freigegeben");
}

async function getDirectory(parent, name, create = false) {
  return parent.getDirectoryHandle(name, { create });
}

async function writeJson(directory, filename, value) {
  const handle = await directory.getFileHandle(filename, { create: true });
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(value, null, 2));
  await writable.close();
  return handle;
}

async function readJson(directory, filename) {
  try {
    const handle = await directory.getFileHandle(filename);
    const file = await handle.getFile();
    return JSON.parse(await file.text());
  } catch (error) {
    if (error?.name === "NotFoundError") return null;
    throw error;
  }
}

function versionFilename(versionNumber, contentHash) {
  return `v${String(versionNumber).padStart(5, "0")}-${String(contentHash).slice(0, 16)}.json`;
}

async function readManifestPackage(caseDirectory, manifest) {
  let packageData = null;
  if (manifest?.latestFile) {
    try {
      const versionsDirectory = await getDirectory(caseDirectory, "Versionen", false);
      packageData = await readJson(versionsDirectory, manifest.latestFile);
    } catch (error) {
      if (error?.name !== "NotFoundError") throw error;
    }
  }
  if (!packageData) packageData = await readJson(caseDirectory, "latest.json");
  if (!packageData) throw new Error("Weder die referenzierte Version noch die aktuelle Paketdatei wurde gefunden");
  const verification = await verifyCustomerPackage(packageData);
  if (!verification.valid) throw new Error(`Die Prüfsumme des externen Datenpakets ist ungültig: ${(verification.errors || []).join(", ")}`);
  if (manifest.caseId !== packageData.manifest.caseId || Number(manifest.versionNumber) !== Number(packageData.manifest.versionNumber) || manifest.contentHash !== packageData.manifest.contentHash) {
    throw new Error("Synchronisationsmanifest und Paketdatei widersprechen sich");
  }
  return { packageData, verification };
}

export async function syncCaseToDirectory(rootHandle, plan, options = {}) {
  await ensureDirectoryPermission(rootHandle, true);
  const workspaceDirectory = await getDirectory(rootHandle, "Finanzplanung", true);
  const casesDirectory = await getDirectory(workspaceDirectory, "Kundenakten", true);
  const caseDirectory = await getDirectory(casesDirectory, plan.caseVersionId, true);
  const versionsDirectory = await getDirectory(caseDirectory, "Versionen", true);
  const remoteManifest = await readJson(caseDirectory, "manifest.json");
  const packageData = await createCustomerPackage(plan);
  const localVersion = Number(packageData.manifest.versionNumber || 0);
  const remoteVersion = Number(remoteManifest?.versionNumber || 0);

  if (!options.force && remoteManifest) {
    const remote = await readManifestPackage(caseDirectory, remoteManifest);
    if (remoteVersion > localVersion) throw new SyncConflictError("Im OneDrive-/SharePoint-Ordner liegt bereits eine neuere Version", { remoteManifest, localManifest: packageData.manifest });
    if (remoteVersion === localVersion && remoteManifest.contentHash && remoteManifest.contentHash !== packageData.manifest.contentHash) throw new SyncConflictError("Lokaler und externer Stand haben dieselbe Versionsnummer, aber unterschiedliche Inhalte", { remoteManifest, localManifest: packageData.manifest });
    if (remoteManifest.contentHash !== packageData.manifest.contentHash && remoteVersion < localVersion && packageData.manifest.parentContentHash !== remoteManifest.contentHash) {
      throw new SyncConflictError("Lokaler und externer Stand besitzen keine nachgewiesene gemeinsame Basis", { remoteManifest, localManifest: packageData.manifest, remotePackageManifest: remote.packageData.manifest });
    }
  }

  const filename = versionFilename(localVersion, packageData.manifest.contentHash);
  await writeJson(versionsDirectory, filename, packageData);
  await writeJson(caseDirectory, "latest.json", packageData);
  const manifest = {
    format: "finanzplanung-sync-manifest",
    schemaVersion: "1.0",
    caseId: plan.caseVersionId,
    displayName: plan.customer?.displayName || "Fiktiver Testfall",
    caseLabel: plan.customer?.caseLabel || "Fiktive Arbeitskopie",
    versionNumber: localVersion,
    contentHash: packageData.manifest.contentHash,
    parentContentHash: packageData.manifest.parentContentHash || null,
    latestFile: filename,
    synchronizedAt: new Date().toISOString(),
    deviceMode: "local-single-user"
  };
  await writeJson(caseDirectory, "manifest.json", manifest);
  return { manifest, filename, packageData };
}

export async function readCaseFromDirectory(rootHandle, caseId) {
  await ensureDirectoryPermission(rootHandle, false);
  const workspaceDirectory = await getDirectory(rootHandle, "Finanzplanung", false);
  const casesDirectory = await getDirectory(workspaceDirectory, "Kundenakten", false);
  const caseDirectory = await getDirectory(casesDirectory, caseId, false);
  const manifest = await readJson(caseDirectory, "manifest.json");
  if (!manifest) throw new Error("Im ausgewählten Ordner wurde kein Manifest für diese Akte gefunden");
  if (manifest.format !== "finanzplanung-sync-manifest" || manifest.schemaVersion !== "1.0" || manifest.caseId !== caseId) throw new Error("Synchronisationsmanifest ist ungültig");
  const { packageData, verification } = await readManifestPackage(caseDirectory, manifest);
  return { manifest, packageData, plan: verification.plan, recoveredFromVersion: !(await readJson(caseDirectory, "latest.json")) };
}

export async function listDirectoryCases(rootHandle) {
  await ensureDirectoryPermission(rootHandle, false);
  try {
    const workspaceDirectory = await getDirectory(rootHandle, "Finanzplanung", false);
    const casesDirectory = await getDirectory(workspaceDirectory, "Kundenakten", false);
    const results = [];
    for await (const [name, handle] of casesDirectory.entries()) {
      if (handle.kind !== "directory") continue;
      const manifest = await readJson(handle, "manifest.json");
      if (manifest) results.push({ ...manifest, folderName: name });
    }
    return results.sort((first, second) => String(second.synchronizedAt || "").localeCompare(String(first.synchronizedAt || "")));
  } catch (error) {
    if (error?.name === "NotFoundError") return [];
    throw error;
  }
}

export async function writeWorkspaceBackup(rootHandle, backup) {
  await ensureDirectoryPermission(rootHandle, true);
  const workspaceDirectory = await getDirectory(rootHandle, "Finanzplanung", true);
  const backupsDirectory = await getDirectory(workspaceDirectory, "Arbeitsplatzsicherungen", true);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `arbeitsplatz-${stamp}.json`;
  await writeJson(backupsDirectory, filename, backup);
  return { filename, exportedAt: new Date().toISOString() };
}
