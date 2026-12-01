/*!
 * Inasuitcase website chat - loader.
 *   <script src="https://<your-app>/widget/chat.js?w=<widgetId>" async></script>
 * Adds a chat bubble (inside a closed shadow root, so it never touches the page's styles) and, when opened, an
 * iframe to /widget/frame.html on the same host as this script. Talks to it only through postMessage, checking
 * both the sender window and its origin. Optional: &emu=1 (local emulators), &project=<firebase project id>.
 */
(function () {
  "use strict";
  var NS = "nirantar-chat";
  if (!window.fetch || !window.URL || !window.postMessage) return;

  var script = document.currentScript;
  if (!script) {
    var list = document.getElementsByTagName("script");
    for (var i = list.length - 1; i >= 0; i--) {
      if (/\/widget\/chat\.js(\?|$)/.test(list[i].src || "")) { script = list[i]; break; }
    }
  }
  if (!script) return;
  var src;
  try { src = new URL(script.src, location.href); } catch (e) { return; }
  var widgetId = src.searchParams.get("w") || "";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(widgetId)) return;

  var registry = (window.__nirantarChat = window.__nirantarChat || {});
  if (registry[widgetId]) return; // already on this page
  registry[widgetId] = { open: function () {}, close: function () {} };

  var FRAME_ORIGIN = src.origin;
  var emu = src.searchParams.get("emu") === "1";
  var project = (src.searchParams.get("project") || (emu ? "demo-nirantar" : "nirantarcrm")).replace(/[^a-z0-9-]/gi, "");
  // backend=vps: the chat API on the VPS (same host as this script, /api/v1/public/chat; docs/vps/APPS.md).
  var vps = src.searchParams.get("backend") === "vps";
  var API = vps
    ? FRAME_ORIGIN + "/api/v1/public/chat"
    : emu
      ? "http://127.0.0.1:5001/" + project + "/us-east1/chatWidgetApi"
      : "https://us-east1-" + project + ".cloudfunctions.net/chatWidgetApi";
  var FLAG = "nchat:" + widgetId; // set when this browser has a chat going on this site (so replies show a badge)
  var FLAG_DAYS = 14;

  function readFlag() {
    try { return Number(localStorage.getItem(FLAG)) || 0; } catch (e) { return 0; }
  }
  function writeFlag() {
    try { localStorage.setItem(FLAG, String(Date.now())); } catch (e) { /* storage blocked */ }
  }

  var ICON_CHAT = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12z"/></svg>';
  var ICON_CLOSE = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function css(color, text) {
    return [
      ":host{all:initial}",
      "*{box-sizing:border-box}",
      ".launcher{position:fixed;bottom:20px;right:20px;width:58px;height:58px;border-radius:50%;border:0;margin:0;padding:0;",
      "background:" + color + ";color:" + text + ";box-shadow:0 6px 24px rgba(0,0,0,.2);cursor:pointer;display:flex;",
      "align-items:center;justify-content:center;transition:transform .15s ease;z-index:2147483000;-webkit-tap-highlight-color:transparent}",
      ".launcher:hover{transform:scale(1.06)}",
      ".launcher:focus-visible{outline:3px solid " + color + ";outline-offset:3px}",
      ".left .launcher{left:20px;right:auto}",
      ".badge{position:absolute;top:-3px;right:-3px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;background:#dc2626;",
      "color:#fff;font:600 12px/20px system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;text-align:center;border:2px solid #fff}",
      ".badge[hidden]{display:none}",
      ".panel{position:fixed;bottom:92px;right:20px;width:380px;max-width:calc(100vw - 40px);height:640px;",
      "max-height:calc(100vh - 116px);max-height:calc(100dvh - 116px);border-radius:16px;overflow:hidden;background:#fff;",
      "box-shadow:0 16px 48px rgba(0,0,0,.25);display:none;z-index:2147483001}",
      ".left .panel{left:20px;right:auto}",
      ".open .panel{display:block}",
      ".panel iframe{display:block;width:100%;height:100%;border:0;margin:0;padding:0;background:#fff;color-scheme:light}",
      "@media (max-width:480px){.open .panel{top:0;left:0;right:0;bottom:0;width:100%;max-width:none;height:100%;max-height:none;border-radius:0}",
      ".open .launcher{display:none}}",
      "@media (prefers-reduced-motion:reduce){.launcher{transition:none}.launcher:hover{transform:none}}",
    ].join("");
  }

  function mount(cfg) {
    var color = /^#[0-9a-fA-F]{6}$/.test(cfg.color || "") ? cfg.color : "#2563eb";
    var text = cfg.text_color === "#111827" ? "#111827" : "#ffffff";
    var title = String(cfg.title || "Chat with us").slice(0, 60);

    var host = document.createElement("div");
    host.setAttribute("data-nirantar-chat", widgetId);
    host.style.cssText = "all:initial!important;position:fixed!important;width:0!important;height:0!important;bottom:0!important;right:0!important;z-index:2147483000!important;";
    var root = host.attachShadow ? host.attachShadow({ mode: "closed" }) : host;
    var wrap = document.createElement("div");
    wrap.className = cfg.position === "left" ? "left" : "right";
    var style = document.createElement("style");
    style.textContent = css(color, text);

    var panel = document.createElement("div");
    panel.className = "panel";
    panel.id = "nirantar-chat-panel";
    var button = document.createElement("button");
    button.type = "button";
    button.className = "launcher";
    button.setAttribute("aria-controls", panel.id);
    button.setAttribute("aria-expanded", "false");
    var badge = document.createElement("span");
    badge.className = "badge";
    badge.hidden = true;
    badge.setAttribute("aria-hidden", "true");

    wrap.appendChild(panel);
    wrap.appendChild(button);
    root.appendChild(style);
    root.appendChild(wrap);
    (document.body || document.documentElement).appendChild(host);

    var frame = null;
    var frameReady = false;
    var isOpen = false;
    var unread = 0;

    function label() {
      var base = isOpen ? "Close chat" : "Open chat: " + title;
      return unread && !isOpen ? base + " (" + unread + " unread)" : base;
    }
    function paint() {
      button.innerHTML = isOpen ? ICON_CLOSE : ICON_CHAT;
      button.appendChild(badge);
      badge.textContent = unread > 9 ? "9+" : String(unread);
      badge.hidden = !unread || isOpen;
      button.setAttribute("aria-label", label());
      button.setAttribute("aria-expanded", String(isOpen));
      wrap.className = (cfg.position === "left" ? "left" : "right") + (isOpen ? " open" : "");
    }
    function page() {
      return { url: location.href, title: String(document.title || "").slice(0, 200), referrer: String(document.referrer || "").slice(0, 1000) };
    }
    function post(type, data) {
      if (!frame || !frameReady || !frame.contentWindow) return;
      var msg = { ns: NS, type: type };
      if (data) for (var k in data) msg[k] = data[k];
      frame.contentWindow.postMessage(msg, FRAME_ORIGIN);
    }
    function createFrame() {
      if (frame) return;
      frame = document.createElement("iframe");
      var q = "?w=" + encodeURIComponent(widgetId) + (emu ? "&emu=1" : "") + (src.searchParams.get("project") ? "&project=" + project : "") + (vps ? "&backend=vps" : "");
      frame.src = FRAME_ORIGIN + "/widget/frame.html" + q;
      frame.title = title;
      frame.setAttribute("allow", "clipboard-write");
      panel.appendChild(frame);
    }
    function open() {
      createFrame();
      isOpen = true;
      unread = 0;
      paint();
      post("open", { page: page() });
      try { frame.focus(); } catch (e) { /* ignore */ }
    }
    function close() {
      if (!isOpen) return;
      isOpen = false;
      paint();
      post("closed");
      try { button.focus(); } catch (e) { /* ignore */ }
    }

    button.addEventListener("click", function () { if (isOpen) close(); else open(); });
    window.addEventListener("message", function (e) {
      if (!frame || e.source !== frame.contentWindow || e.origin !== FRAME_ORIGIN) return;
      var d = e.data;
      if (!d || d.ns !== NS || typeof d.type !== "string") return;
      if (d.type === "ready") {
        frameReady = true;
        post("init", { page: page(), open: isOpen });
      } else if (d.type === "close") {
        close();
      } else if (d.type === "unread") {
        unread = Math.max(0, Math.min(99, Number(d.count) || 0));
        paint();
      } else if (d.type === "session") {
        writeFlag();
      }
    });

    registry[widgetId] = { open: open, close: close };
    paint();

    // Someone who chatted here recently: load the window in the background so new replies show a badge.
    if (Date.now() - readFlag() < FLAG_DAYS * 86400000) {
      var later = window.requestIdleCallback || function (fn) { return setTimeout(fn, 1500); };
      later(createFrame);
    }
  }

  fetch(API + "/config?w=" + encodeURIComponent(widgetId), { credentials: "omit" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (data) {
      if (!data || !data.widget) return;
      if (document.body) mount(data.widget);
      else document.addEventListener("DOMContentLoaded", function () { mount(data.widget); });
    })
    .catch(function () { /* chat unavailable: show nothing */ });
})();
