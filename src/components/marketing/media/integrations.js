/**
 * Browser side of Media Storage's outside sources.
 *   connectSource(accountId, "drive" | "canva")  consent in a popup (the server keeps the tokens, per person)
 *   pickFromDrive({ accessToken, apiKey, appId })  Google Picker; resolves the chosen files' ids
 */
import { mediaCall } from "./mediaApi";

/** Opens the provider's consent page in a popup and waits for mediaOAuthCallback to report back. */
export async function connectSource(accountId, provider) {
  const width = 600;
  const height = 720;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2.5));
  // Opened synchronously, inside the click, so popup blockers let it through.
  const popup = window.open("about:blank", `media_${provider}_oauth`, `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,status=no,resizable=yes,scrollbars=yes`);
  let url;
  try {
    const returnUrl = window.location.href.split("?")[0];
    ({ url } = await mediaCall(accountId, `${provider}_start`, { returnUrl }));
    if (!url) throw new Error("Could not start the connection. Try again.");
    if (popup && !popup.closed) popup.location.href = url;
    else {
      window.location.assign(url);
      return { redirected: true };
    }
  } catch (err) {
    if (popup && !popup.closed) popup.close();
    throw err;
  }
  return new Promise((resolve, reject) => {
    let finished = false;
    const stop = () => {
      finished = true;
      window.removeEventListener("message", onMessage);
      clearInterval(timer);
    };
    const onMessage = (event) => {
      if (event.data?.type === "MEDIA_OAUTH_SUCCESS" && event.data.provider === provider) {
        stop();
        resolve(event.data);
      } else if (event.data?.type === "MEDIA_OAUTH_ERROR") {
        stop();
        reject(new Error(event.data.error || "The connection failed."));
      }
    };
    window.addEventListener("message", onMessage);
    const timer = setInterval(() => {
      if (!popup || popup.closed) {
        if (!finished) {
          stop();
          resolve({ popupClosed: true });
        }
      }
    }, 800);
  });
}

let pickerReady = null;
function loadPicker() {
  if (pickerReady) return pickerReady;
  pickerReady = new Promise((resolve, reject) => {
    const done = () => window.gapi.load("picker", { callback: () => resolve(window.google.picker), onerror: () => reject(new Error("Google Drive picker failed to load.")) });
    if (window.gapi?.load) return done();
    const s = document.createElement("script");
    s.src = "https://apis.google.com/js/api.js";
    s.async = true;
    s.onload = done;
    s.onerror = () => {
      pickerReady = null;
      reject(new Error("Could not load Google Drive. Check your connection or ad blocker and try again."));
    };
    document.head.appendChild(s);
  });
  return pickerReady;
}

/** Shows the Google Drive picker. Resolves [{ id, name, mimeType }] (empty when the person cancels). */
export async function pickFromDrive({ accessToken, apiKey, appId, accept = "any" }) {
  const picker = await loadPicker();
  return new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false);
    if (accept === "image") view.setMimeTypes("image/png,image/jpeg,image/gif,image/webp,image/svg+xml");
    else if (accept === "video") view.setMimeTypes("video/mp4,video/quicktime,video/webm");
    const builder = new picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(accessToken)
      .setDeveloperKey(apiKey)
      .enableFeature(picker.Feature.MULTISELECT_ENABLED)
      .setMaxItems(20)
      .setTitle("Choose files to import into Media Storage")
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED) resolve((data.docs || []).map((d) => ({ id: d.id, name: d.name, mimeType: d.mimeType })));
        else if (data.action === picker.Action.CANCEL) resolve([]);
      });
    if (appId) builder.setAppId(appId);
    builder.build().setVisible(true);
  });
}
