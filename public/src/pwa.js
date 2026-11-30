const serviceWorkerSupported = "serviceWorker" in navigator;

if (serviceWorkerSupported && window.isSecureContext) {
  window.addEventListener("load", async () => {
    try {
      await navigator.serviceWorker.register("./service-worker.js", { scope: "./" });
    } catch (error) {
      console.warn("Offline-Unterstützung konnte nicht aktiviert werden.", error);
    }
  });
}
