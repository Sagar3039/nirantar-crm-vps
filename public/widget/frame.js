/**
 * Inasuitcase website chat window. Runs in the iframe /widget/chat.js adds (or opened directly, e.g. to test a widget).
 * Plain JS + the Firebase JS SDK from the official CDN, loaded only once the visitor has a chat. It uses its own
 * named Firebase app ("chat-widget"), so it never shares a sign-in with the CRM when both are open in one browser.
 *
 * Flow: GET /config -> (pre-chat form) -> POST /start (custom token, uid "chat_<sessionId>") -> sign in ->
 * live messages from ChatSession/{id}/messages (Firestore rules let only this visitor read them) -> POST /message.
 * The chat (session id + resume key, last read time) is remembered per widget in localStorage.
 * ?emu=1 talks to the local emulators (auth 9099, firestore 8080, functions 5001); ?project= overrides the project.
 */
const FIREBASE_VERSION = "12.18.0"; // same major as "firebase" in package.json
const CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
// The public web config from src/lib/firebase.js (not secret: it only identifies the project).
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBmFgASt1Oiv1MIRoja3FTrH6tSZBqW2Uo",
  authDomain: "nirantarcrm.firebaseapp.com",
  projectId: "nirantarcrm",
  storageBucket: "nirantarcrm.firebasestorage.app",
  messagingSenderId: "845224610581",
  appId: "1:845224610581:web:1a63d45388bafa57db371c",
};
const NS = "nirantar-chat";
const params = new URLSearchParams(location.search);
const WIDGET_ID = /^[A-Za-z0-9_-]{1,128}$/.test(params.get("w") || "") ? params.get("w") : "";
const EMU = params.get("emu") === "1";
const PROJECT = (params.get("project") || (EMU ? "demo-nirantar" : FIREBASE_CONFIG.projectId)).replace(/[^a-z0-9-]/gi, "");
// backend=vps: the chat API on the VPS, which signs its own visitor tokens (no Firebase sign-in) and is polled for
// new messages (docs/vps/APPS.md).
const VPS = params.get("backend") === "vps";
const API = VPS ? `${location.origin}/api/v1/public/chat` : EMU ? `http://127.0.0.1:5001/${PROJECT}/us-east1/chatWidgetApi` : `https://us-east1-${PROJECT}.cloudfunctions.net/chatWidgetApi`;
const POLL_MS = 3000;
const EMBEDDED = window.parent !== window;
const STORE_KEY = `nchat:${WIDGET_ID}`;
const HEARTBEAT_MS = 2 * 60 * 1000;
const MAX_LEN = 2000;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const FIELDS = [
  { key: "name", label: "Name", type: "text", autocomplete: "name" },
  { key: "email", label: "Email", type: "email", autocomplete: "email" },
  { key: "phone", label: "Phone", type: "tel", autocomplete: "tel" },
];

const $ = (id) => document.getElementById(id);
const el = {
  title: $("title"), status: $("status"), statusText: $("status-text"), avatar: $("avatar"), close: $("close"),
  body: $("body"), notice: $("notice"), log: $("log"), prechat: $("prechat"), identify: $("identify"),
  composer: $("composer"), message: $("message"), send: $("send"), brand: $("brand"),
};

const state = {
  config: null,
  parentOrigin: EMBEDDED ? "" : location.origin,
  page: EMBEDDED ? { url: "", title: "", origin: "", referrer: "" } : { url: location.href, title: document.title, origin: location.origin, referrer: document.referrer || "" },
  open: !EMBEDDED,
  saved: readSaved(), // { id, key, identified, skipped, readAt }
  fb: null,
  fbLoading: null,
  unsub: null,
  messages: new Map(), // id -> message doc
  nodes: new Map(), // id -> <li>
  pending: new Map(), // clientId -> { li }
  queue: Promise.resolve(),
  lastUnread: -1,
  lastSeenCall: 0,
  seenTimer: 0,
};

let resolveParent = () => {};
const parentReady = EMBEDDED ? new Promise((r) => { resolveParent = r; setTimeout(r, 4000); }) : Promise.resolve();

// ------------------------------------------------------------------------------------------- storage

function readSaved() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
function save(patch) {
  state.saved = { ...state.saved, ...patch };
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state.saved)); } catch { /* storage blocked: keep it in memory */ }
}
function forgetSession() {
  state.saved = {};
  try { localStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
}

// ------------------------------------------------------------------------------------------- parent page

function post(type, data = {}) {
  if (!EMBEDDED) return;
  if (!state.parentOrigin && type !== "ready") return;
  const target = type === "ready" || state.parentOrigin === "null" ? "*" : state.parentOrigin;
  window.parent.postMessage({ ns: NS, type, ...data }, target);
}

function pageFrom(p, origin) {
  let url = "";
  try {
    const u = new URL(String(p?.url || ""));
    if ((u.protocol === "https:" || u.protocol === "http:") && u.origin === origin) url = u.href.slice(0, 1000);
  } catch { /* not a URL */ }
  let referrer = "";
  try {
    const r = new URL(String(p?.referrer || ""));
    if (r.protocol === "https:" || r.protocol === "http:") referrer = r.href.slice(0, 1000);
  } catch { /* none */ }
  const o = origin && origin !== "null" ? origin : "";
  return { url: url || (o ? `${o}/` : ""), title: String(p?.title || "").slice(0, 200), origin: o, referrer };
}

window.addEventListener("message", (e) => {
  if (!EMBEDDED || e.source !== window.parent) return;
  const d = e.data;
  if (!d || d.ns !== NS || typeof d.type !== "string") return;
  if (!state.parentOrigin) {
    if (d.type !== "init") return;
    state.parentOrigin = e.origin;
  } else if (e.origin !== state.parentOrigin) {
    return;
  }
  if (d.page) state.page = pageFrom(d.page, state.parentOrigin);
  if (d.type === "init") {
    resolveParent();
    setOpen(Boolean(d.open));
  } else if (d.type === "open") {
    setOpen(true);
  } else if (d.type === "closed") {
    setOpen(false);
  }
});

function setOpen(open) {
  const was = state.open;
  state.open = open;
  if (open && !was) focusPrimary();
  if (open) markRead(!was);
}

function focusPrimary() {
  requestAnimationFrame(() => {
    const target =
      (!el.identify.hidden && el.identify.querySelector("input")) ||
      (!el.prechat.hidden && el.prechat.querySelector("input")) ||
      (!el.composer.hidden && !el.message.disabled && el.message) ||
      (!el.close.hidden && el.close) ||
      null;
    if (target) target.focus({ preventScroll: true });
  });
}

// ------------------------------------------------------------------------------------------- server

async function api(path, body, withAuth = false, retried = false) {
  if (path === "/start") await parentReady;
  const headers = { "Content-Type": "application/json" };
  if (withAuth) {
    const user = state.fb?.auth.currentUser;
    if (!user) throw Object.assign(new Error("Your chat session has expired. Reload the page to continue."), { status: 401 });
    headers.Authorization = `Bearer ${await user.getIdToken(retried)}`;
  }
  let res;
  try {
    res = await fetch(API + path, { method: "POST", headers, body: JSON.stringify(body || {}), credentials: "omit" });
  } catch {
    throw Object.assign(new Error("You seem to be offline. Check your connection and try again."), { status: 0 });
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && withAuth && !retried) return api(path, body, withAuth, true);
  if (!res.ok) throw Object.assign(new Error(data?.error || "Something went wrong. Try again."), { status: res.status, data });
  return data || {};
}

/** VPS mode: the same small surface the chat uses from the Firebase SDK, backed by the VPS visitor token. */
function vpsClient() {
  const key = `${STORE_KEY}:token`;
  let token = null;
  try { token = localStorage.getItem(key); } catch { /* private mode */ }
  const auth = {
    get currentUser() {
      if (!token) return null;
      let uid = "";
      try { uid = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).uid || ""; } catch { /* bad token */ }
      return { uid, getIdToken: async () => token };
    },
    authStateReady: async () => {},
  };
  const authMod = {
    async signInWithCustomToken(_a, t) { token = t; try { localStorage.setItem(key, t); } catch { /* private mode */ } },
    async signOut() { token = null; try { localStorage.removeItem(key); } catch { /* private mode */ } },
  };
  return { auth, authMod, vps: true };
}

async function firebase() {
  if (state.fb) return state.fb;
  if (VPS) {
    state.fb = vpsClient();
    return state.fb;
  }
  if (!state.fbLoading) {
    state.fbLoading = (async () => {
      const [appMod, authMod, fsMod] = await Promise.all([
        import(`${CDN}/firebase-app.js`),
        import(`${CDN}/firebase-auth.js`),
        import(`${CDN}/firebase-firestore.js`),
      ]);
      const app = appMod.getApps().find((a) => a.name === "chat-widget") || appMod.initializeApp({ ...FIREBASE_CONFIG, projectId: PROJECT }, "chat-widget");
      let auth;
      try {
        auth = authMod.initializeAuth(app, { persistence: [authMod.indexedDBLocalPersistence, authMod.browserLocalPersistence, authMod.inMemoryPersistence] });
      } catch {
        auth = authMod.getAuth(app);
      }
      const db = fsMod.getFirestore(app);
      if (EMU) {
        authMod.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
        fsMod.connectFirestoreEmulator(db, "127.0.0.1", 8080);
      }
      state.fb = { auth, db, authMod, fsMod };
      return state.fb;
    })().catch((err) => {
      state.fbLoading = null;
      console.warn("[chat] could not load Firebase:", err);
      throw Object.assign(new Error("The chat couldn't load. Check your connection and try again."), { status: 0 });
    });
  }
  return state.fbLoading;
}

/** Signs back in to the remembered chat. Returns false when that chat is gone (it is then forgotten). */
async function resumeSession() {
  const fb = await firebase();
  await fb.auth.authStateReady();
  const sid = state.saved.id;
  if (!sid) return false;
  if (fb.auth.currentUser?.uid !== `chat_${sid}`) {
    if (!state.saved.key) {
      forgetSession();
      return false;
    }
    try {
      const out = await api("/start", { widgetId: WIDGET_ID, page: state.page, resume: { sessionId: sid, key: state.saved.key } });
      await fb.authMod.signInWithCustomToken(fb.auth, out.token);
    } catch (err) {
      if (err.status !== 404) throw err;
      await fb.authMod.signOut(fb.auth).catch(() => {});
      forgetSession();
      return false;
    }
  }
  if (!state.unsub) subscribe();
  return true;
}

/** Makes sure there is a signed-in chat: resumes the remembered one or starts a new one. */
async function ensureSession(visitor) {
  if (state.saved.id && (await resumeSession())) return;
  const out = await api("/start", { widgetId: WIDGET_ID, page: state.page, visitor: visitor || {} });
  save({ id: out.session_id, key: out.resume_key, identified: Boolean(visitor && (visitor.name || visitor.email || visitor.phone)), skipped: false });
  const fb = await firebase();
  await fb.authMod.signInWithCustomToken(fb.auth, out.token);
  subscribe();
  post("session");
}

function subscribeVps() {
  let after = "";
  let stopped = false;
  let timer = null;
  const tick = async () => {
    if (stopped) return;
    try {
      const token = await state.fb.auth.currentUser?.getIdToken();
      if (!token) return;
      const res = await fetch(`${API}/messages${after ? `?after=${encodeURIComponent(after)}` : ""}`, { headers: { Authorization: `Bearer ${token}` }, credentials: "omit" });
      if (res.status === 401 || res.status === 403) { showNotice("We lost the connection to this chat. Reload the page to reconnect.", true); return; }
      const data = await res.json().catch(() => ({}));
      const list = Array.isArray(data.messages) ? data.messages : [];
      for (const m of list) {
        state.messages.set(m.id, m);
        if (m.created_at > after) after = m.created_at;
      }
      if (list.length) { renderMessages(); updateUnread(); }
    } catch {
      /* offline: next tick */
    } finally {
      if (!stopped) timer = setTimeout(tick, document.visibilityState === "visible" ? POLL_MS : POLL_MS * 5);
    }
  };
  tick();
  state.unsub = () => { stopped = true; clearTimeout(timer); };
}

function subscribe() {
  if (state.unsub) state.unsub();
  if (VPS) return subscribeVps();
  const { db, fsMod } = state.fb;
  const q = fsMod.query(fsMod.collection(db, "ChatSession", state.saved.id, "messages"), fsMod.orderBy("created_at"), fsMod.limitToLast(100));
  state.unsub = fsMod.onSnapshot(
    q,
    (snap) => {
      for (const ch of snap.docChanges()) {
        if (ch.type !== "removed") state.messages.set(ch.doc.id, { id: ch.doc.id, ...ch.doc.data() });
      }
      renderMessages();
      updateUnread();
    },
    (err) => {
      console.warn("[chat] listener stopped:", err?.code || err);
      showNotice("We lost the connection to this chat. Reload the page to reconnect.", true);
    }
  );
}

function seenSoon(force = false) {
  clearTimeout(state.seenTimer);
  state.seenTimer = setTimeout(() => {
    if (!state.saved.id || !state.fb?.auth.currentUser || !state.open || document.visibilityState !== "visible") return;
    if (!force && Date.now() - state.lastSeenCall < 20000) return;
    state.lastSeenCall = Date.now();
    api("/seen", {}, true).catch(() => {});
  }, 1200);
}

// ------------------------------------------------------------------------------------------- rendering

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "?";
}

function avatarInto(node, name, url) {
  node.textContent = "";
  if (url && /^https:\/\//i.test(url)) {
    const img = document.createElement("img");
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.src = url;
    img.addEventListener("error", () => { node.textContent = initials(name); }, { once: true });
    node.appendChild(img);
  } else {
    node.textContent = initials(name);
  }
}

function timeLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${t}`;
}

function appendLinkified(parent, text) {
  const re = /\bhttps?:\/\/[^\s<>"']+/gi;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    const url = m[0].replace(/[.,;:!?)\]]+$/, "");
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    const a = document.createElement("a");
    a.href = url;
    a.textContent = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer nofollow";
    parent.appendChild(a);
    last = m.index + url.length;
    re.lastIndex = last;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

function filesNode(files) {
  const wrap = document.createElement("div");
  wrap.className = "files";
  for (const f of files) {
    if (!f || !/^https:\/\//i.test(f.url || "")) continue;
    const a = document.createElement("a");
    a.href = f.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    if (String(f.content_type || "").startsWith("image/")) {
      const img = document.createElement("img");
      img.src = f.url;
      img.alt = f.name || "Image";
      img.loading = "lazy";
      a.appendChild(img);
    } else {
      a.textContent = f.name || "Attachment";
    }
    wrap.appendChild(a);
  }
  return wrap;
}

function messageNode(m) {
  const mine = m.direction === "inbound";
  const agent = m.agent_name || state.config?.agent_name || "Team";
  const li = document.createElement("li");
  li.className = `msg ${mine ? "me" : "them"}`;
  if (!mine) {
    const av = document.createElement("div");
    av.className = "mini-avatar";
    av.setAttribute("aria-hidden", "true");
    avatarInto(av, agent, m.agent_avatar_url || state.config?.agent_avatar_url);
    li.appendChild(av);
  }
  const stack = document.createElement("div");
  stack.className = "stack";
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const who = document.createElement("span");
  who.className = "sr-only";
  who.textContent = mine ? "You: " : `${agent}: `;
  bubble.appendChild(who);
  appendLinkified(bubble, String(m.text || ""));
  if (Array.isArray(m.attachments) && m.attachments.length) bubble.appendChild(filesNode(m.attachments));
  const meta = document.createElement("p");
  meta.className = "meta";
  meta.textContent = mine ? timeLabel(m.created_at) : [agent, timeLabel(m.created_at)].filter(Boolean).join(" · ");
  stack.append(bubble, meta);
  li.appendChild(stack);
  return li;
}

function systemNode(text) {
  const li = document.createElement("li");
  li.className = "offline";
  li.textContent = text;
  return li;
}

function scrollToEnd() {
  requestAnimationFrame(() => { el.body.scrollTop = el.body.scrollHeight; });
}

function renderMessages() {
  const list = [...state.messages.values()].sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
  let added = false;
  for (const m of list) {
    if (state.nodes.has(m.id)) continue;
    const clientId = m.id.startsWith("v_") ? m.id.slice(2) : "";
    let li;
    if (clientId && state.pending.has(clientId)) {
      li = state.pending.get(clientId).li; // the visitor's own message: keep the node, just confirm it
      state.pending.delete(clientId);
      li.classList.remove("pending");
      li.querySelector(".meta").textContent = timeLabel(m.created_at);
    } else {
      li = messageNode(m);
      el.log.insertBefore(li, el.log.querySelector(".pending"));
      added = true;
    }
    state.nodes.set(m.id, li);
  }
  if (added) scrollToEnd();
}

function showNotice(text, error = false) {
  el.notice.textContent = text;
  el.notice.className = error ? "notice error" : "notice";
  el.notice.hidden = !text;
}

function fatal(text) {
  showNotice(text, true);
  el.statusText.textContent = "Unavailable";
  el.composer.hidden = true;
  el.prechat.hidden = true;
}

function applyConfig() {
  const c = state.config;
  const root = document.documentElement.style;
  if (HEX_RE.test(c.color || "")) root.setProperty("--brand", c.color);
  root.setProperty("--on-brand", c.text_color === "#111827" ? "#111827" : "#ffffff");
  el.title.textContent = c.title || "Chat with us";
  document.title = c.title || "Chat";
  avatarInto(el.avatar, c.agent_name || c.title, c.agent_avatar_url);
  el.status.classList.toggle("online", c.online !== false);
  el.statusText.textContent = c.online === false ? "Away right now" : c.agent_name ? `${c.agent_name} is online` : "Online";
  el.brand.hidden = c.show_branding === false;
  el.close.hidden = !EMBEDDED;
  const welcome = String(c.welcome_message || "").trim();
  if (welcome) el.log.appendChild(messageNode({ direction: "outbound", text: welcome, agent_name: c.agent_name, agent_avatar_url: c.agent_avatar_url, created_at: "" }));
  if (c.online === false && c.offline_message) el.log.appendChild(systemNode(c.offline_message));
}

// ------------------------------------------------------------------------------------------- unread / read

function latestAt() {
  let latest = "";
  for (const m of state.messages.values()) if (String(m.created_at || "") > latest) latest = String(m.created_at);
  return latest;
}

/** The visitor is looking at the chat: clear the badge, remember what they've read, tell the server (throttled). */
function markRead(force = false) {
  const latest = latestAt();
  if (latest && latest > String(state.saved.readAt || "")) save({ readAt: latest });
  if (state.lastUnread !== 0) {
    state.lastUnread = 0;
    post("unread", { count: 0 });
  }
  seenSoon(force);
}

function updateUnread() {
  if (state.open && document.visibilityState === "visible") {
    markRead();
    return;
  }
  const readAt = String(state.saved.readAt || "");
  let count = 0;
  for (const m of state.messages.values()) if (m.direction === "outbound" && String(m.created_at || "") > readAt) count++;
  if (count !== state.lastUnread) {
    state.lastUnread = count;
    post("unread", { count });
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.open) markRead(true);
});
setInterval(() => {
  if (state.open && document.visibilityState === "visible" && state.saved.id) seenSoon(true);
}, HEARTBEAT_MS);

// ------------------------------------------------------------------------------------------- forms

const activeFields = () => FIELDS.filter((f) => (state.config?.collect?.[f.key] || "off") !== "off");
const anyRequired = () => activeFields().some((f) => state.config.collect[f.key] === "required");

function buildForm(container, { id, heading, lead, submitText, skippable, onSubmit, onSkip }) {
  container.textContent = "";
  const h = document.createElement("h2");
  h.id = `${id}-title`;
  h.textContent = heading;
  const p = document.createElement("p");
  p.className = "lead";
  p.textContent = lead;
  const form = document.createElement("form");
  form.noValidate = true;
  const inputs = {};
  for (const f of activeFields()) {
    const mode = state.config.collect[f.key];
    const wrap = document.createElement("div");
    wrap.className = "field";
    const label = document.createElement("label");
    label.htmlFor = `${id}-${f.key}`;
    label.textContent = f.label;
    if (mode === "optional") {
      const opt = document.createElement("span");
      opt.className = "opt";
      opt.textContent = " (optional)";
      label.appendChild(opt);
    }
    const input = document.createElement("input");
    input.id = `${id}-${f.key}`;
    input.type = f.type;
    input.autocomplete = f.autocomplete;
    input.maxLength = f.key === "email" ? 254 : f.key === "phone" ? 40 : 100;
    if (mode === "required") input.required = true;
    if (f.key === "phone") input.inputMode = "tel";
    const err = document.createElement("p");
    err.className = "err";
    err.id = `${id}-${f.key}-err`;
    err.hidden = true;
    wrap.append(label, input, err);
    form.appendChild(wrap);
    inputs[f.key] = { input, err };
  }
  const formError = document.createElement("p");
  formError.className = "form-error";
  formError.setAttribute("role", "alert");
  formError.hidden = true;
  const actions = document.createElement("div");
  actions.className = "actions";
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "btn";
  submit.textContent = submitText;
  actions.appendChild(submit);
  if (skippable) {
    const skip = document.createElement("button");
    skip.type = "button";
    skip.className = "btn ghost";
    skip.textContent = "Not now";
    skip.addEventListener("click", onSkip);
    actions.appendChild(skip);
  }
  form.append(formError, actions);
  container.append(h, p, form);

  const setErrors = (errors = {}) => {
    let first = null;
    for (const [key, { input, err }] of Object.entries(inputs)) {
      const msg = errors[key] || "";
      err.textContent = msg;
      err.hidden = !msg;
      input.setAttribute("aria-invalid", msg ? "true" : "false");
      if (msg) input.setAttribute("aria-describedby", err.id);
      else input.removeAttribute("aria-describedby");
      if (msg && !first) first = input;
    }
    if (first) first.focus();
    return Boolean(first);
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    formError.hidden = true;
    const values = {};
    const errors = {};
    for (const [key, { input }] of Object.entries(inputs)) {
      const v = input.value.trim();
      values[key] = key === "email" ? v.toLowerCase() : v;
      if (!v && state.config.collect[key] === "required") errors[key] = `${FIELDS.find((f) => f.key === key).label} is required.`;
      else if (v && key === "email" && !EMAIL_RE.test(v)) errors[key] = "Enter a valid email address.";
      else if (v && key === "phone") {
        const digits = v.replace(/\D/g, "");
        if (digits.length < 7 || digits.length > 15 || /[^\d\s()+.-]/.test(v)) errors[key] = "Enter a valid phone number.";
      }
    }
    if (setErrors(errors)) return;
    submit.disabled = true;
    submit.textContent = "Saving…";
    try {
      await onSubmit(values);
    } catch (err) {
      if (err?.data?.errors) setErrors(err.data.errors);
      formError.textContent = err?.message || "Something went wrong. Try again.";
      formError.hidden = false;
    } finally {
      submit.disabled = false;
      submit.textContent = submitText;
    }
  });
}

const needsPrechat = () => state.config.ask_mode === "before" && activeFields().length > 0 && !state.saved.id;
const needsIdentify = () =>
  state.config.ask_mode === "after" && activeFields().length > 0 && state.saved.id && !state.saved.identified && !state.saved.skipped;

function showPrechat() {
  el.composer.hidden = true;
  el.prechat.hidden = false;
  buildForm(el.prechat, {
    id: "prechat",
    heading: "Before we start",
    lead: state.config.online === false ? "We're away right now. Share your details and we'll get back to you." : "Tell us a little about you so we can help.",
    submitText: "Start chat",
    skippable: false,
    onSubmit: async (visitor) => {
      await ensureSession(visitor);
      el.prechat.hidden = true;
      showComposer();
      el.message.focus();
    },
  });
}

function showIdentify() {
  const required = anyRequired();
  el.identify.hidden = false;
  setComposerEnabled(!required);
  buildForm(el.identify, {
    id: "identify",
    heading: "Leave your details",
    lead: state.config.online === false ? "We're away right now. Leave your details so we can reply." : "So we can follow up if you leave this page.",
    submitText: "Save details",
    skippable: !required,
    onSubmit: async (visitor) => {
      await api("/identify", visitor, true);
      save({ identified: true });
      hideIdentify();
      el.log.appendChild(systemNode(visitor.name ? `Thanks, ${visitor.name.split(" ")[0]}! We'll reply here.` : "Thanks! We'll reply here."));
      scrollToEnd();
    },
    onSkip: () => {
      save({ skipped: true });
      hideIdentify();
    },
  });
  if (state.open) focusPrimary();
}

function hideIdentify() {
  el.identify.hidden = true;
  el.identify.textContent = "";
  setComposerEnabled(true);
  if (state.open) el.message.focus();
}

// ------------------------------------------------------------------------------------------- composer

function showComposer() {
  el.composer.hidden = false;
  setComposerEnabled(true);
}

function setComposerEnabled(on) {
  el.message.disabled = !on;
  el.send.disabled = !on;
  el.message.placeholder = on ? "Type your message…" : "Share your details above to keep chatting";
}

function autosize() {
  el.message.style.height = "auto";
  el.message.style.height = `${Math.min(el.message.scrollHeight, 140)}px`;
}

const newId = () => {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};

function showPending(clientId, text) {
  const li = messageNode({ direction: "inbound", text, created_at: new Date().toISOString() });
  li.classList.add("pending");
  li.querySelector(".meta").textContent = "Sending…";
  el.log.appendChild(li);
  state.pending.set(clientId, { li });
  scrollToEnd();
}

function failPending(clientId, text, message) {
  const p = state.pending.get(clientId);
  if (!p) return;
  const meta = p.li.querySelector(".meta");
  meta.textContent = "";
  meta.classList.add("failed");
  meta.append(document.createTextNode(`Not sent: ${message} `));
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "retry";
  retry.textContent = "Try again";
  retry.addEventListener("click", () => {
    p.li.remove();
    state.pending.delete(clientId);
    sendText(text, clientId);
  });
  meta.appendChild(retry);
}

/** The remembered chat no longer exists on the server: forget it and clear its messages. */
async function dropSession() {
  if (state.unsub) state.unsub();
  state.unsub = null;
  for (const li of state.nodes.values()) li.remove();
  state.nodes.clear();
  state.messages.clear();
  forgetSession();
  if (state.fb) await state.fb.authMod.signOut(state.fb.auth).catch(() => {});
}

function sendText(text, clientId = newId(), attempt = 0) {
  showPending(clientId, text);
  state.queue = state.queue.then(async () => {
    try {
      await ensureSession();
      await api("/message", { text, clientId }, true);
      const p = state.pending.get(clientId);
      if (p) p.li.querySelector(".meta").textContent = "Sent";
      if (needsIdentify()) showIdentify();
      markRead();
    } catch (err) {
      const drop = () => {
        state.pending.get(clientId)?.li.remove();
        state.pending.delete(clientId);
      };
      if (err?.status === 403 && /session/i.test(err.message || "") && attempt === 0) {
        drop();
        await dropSession();
        if (needsPrechat()) showPrechat();
        else sendText(text, clientId, 1);
        return;
      }
      if (err?.status === 400 && err?.data?.errors && needsPrechat()) {
        // A pre-chat widget whose old chat ended: ask for the details again.
        drop();
        showPrechat();
        focusPrimary();
        return;
      }
      failPending(clientId, text, err?.message || "Something went wrong.");
    }
  });
  return state.queue;
}

el.message.addEventListener("input", autosize);
el.message.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submitComposer();
  }
});
el.composer.addEventListener("submit", (e) => {
  e.preventDefault();
  submitComposer();
});

function submitComposer() {
  if (el.message.disabled) return;
  const text = el.message.value.trim();
  if (!text) return;
  if (text.length > MAX_LEN) {
    showNotice("Messages are limited to 2,000 characters.", true);
    return;
  }
  showNotice("");
  el.message.value = "";
  autosize();
  sendText(text);
}

el.close.addEventListener("click", () => post("close"));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && EMBEDDED) {
    e.preventDefault();
    post("close");
  }
});

// ------------------------------------------------------------------------------------------- start

async function boot() {
  post("ready");
  if (!WIDGET_ID) return fatal("This chat link is missing its widget id.");
  let data = null;
  try {
    const res = await fetch(`${API}/config?w=${encodeURIComponent(WIDGET_ID)}`, { credentials: "omit" });
    data = await res.json().catch(() => null);
    if (!res.ok || !data?.widget) throw new Error(data?.error || "This chat isn't available right now.");
  } catch (err) {
    return fatal(err?.message && !/fetch/i.test(err.message) ? err.message : "This chat isn't available right now.");
  }
  state.config = data.widget;
  applyConfig();
  if (state.saved.id) {
    showComposer();
    try {
      const ok = await resumeSession();
      if (!ok && needsPrechat()) showPrechat();
    } catch (err) {
      showNotice(err?.message || "We couldn't reconnect to your chat. Reload the page to try again.", true);
    }
  } else if (needsPrechat()) {
    showPrechat();
  } else {
    showComposer();
  }
  if (state.open) focusPrimary();
}

boot();
