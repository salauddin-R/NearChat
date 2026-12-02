(() => {
const C = window.APP_CONFIG || {}, API = (C.API_BASE || "").replace(/\/$/, "");
const WSB = API ? API.replace(/^http/, "ws") : (location.protocol === "https:" ? "wss://" : "ws://") + location.host;
const MAX = (C.MAX_FILE_GB || 5) * 1024 ** 3, CHUNK = 8 * 1024 * 1024;
const $ = (i) => document.getElementById(i);
const uid = () => Array.from({length: 4}, () => Math.random().toString(16).slice(2, 10).padEnd(8, "0")).join("");
const h = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };

let cid = sessionStorage.nc_cid || (sessionStorage.nc_cid = uid());
let me = "", room = "", ws, ping, want = false, active = null, shown = false;
const known = {}, chats = {}, unread = {};

const fmtSize = (n) => { const u = ["B", "KB", "MB", "GB"]; let i = 0; while (n >= 1024 && i < 3) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0) + " " + u[i]; };
const fmtTime = (t) => new Date(t).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"});
const color = (s) => { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) % 360; return `hsl(${x},45%,38%)`; };
const avatar = (el, n) => { el.textContent = (n[0] || "?").toUpperCase(); el.style.background = color(n); };
const send = (o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
function toast(t) { const e = $("toast"); e.textContent = t; e.classList.add("show"); setTimeout(() => e.classList.remove("show"), 3500); }

// ---------- লগইন ----------
$("loginForm").onsubmit = (e) => {
  e.preventDefault();
  me = $("nameInput").value.trim(); room = $("roomInput").value.trim();
  if (!me) return;
  localStorage.nc_name = me;
  sessionStorage.nc_session = JSON.stringify({me, room});
  start();
};
function start() {
  want = true; $("joinBtn").disabled = true;
  $("loginMsg").textContent = "কানেক্ট হচ্ছে... (সার্ভার ঘুমিয়ে থাকলে ১ মিনিট লাগতে পারে)";
  connect();
}
$("logout").onclick = () => { want = false; sessionStorage.clear(); location.reload(); };

// ---------- WebSocket ----------
function connect() {
  ws = new WebSocket(`${WSB}/ws?name=${encodeURIComponent(me)}&cid=${cid}&room=${encodeURIComponent(room)}`);
  ws.onopen = () => { clearInterval(ping); ping = setInterval(() => send({type: "ping"}), 25000); };
  ws.onmessage = (e) => { try { handle(JSON.parse(e.data)); } catch (x) { console.error(x); } };
  ws.onclose = () => {
    clearInterval(ping);
    if (!want) return;
    if (shown) toast("সংযোগ বিচ্ছিন্ন, আবার চেষ্টা চলছে...");
    setTimeout(connect, 2500);
  };
}
function handle(d) {
  if (d.type === "welcome") {
    cid = d.id; me = d.name; sessionStorage.nc_cid = cid; shown = true;
    $("login").classList.add("hidden"); $("app").classList.remove("hidden");
    $("meName").textContent = me; $("roomLabel").textContent = d.room; avatar($("meAv"), me);
    renderDevs();
  } else if (d.type === "users") {
    const ids = new Set();
    d.users.forEach((u) => { if (u.id !== cid) { ids.add(u.id); known[u.id] = {name: u.name, on: true}; } });
    for (const i in known) if (!ids.has(i)) known[i].on = false;
    renderDevs(); if (active) head();
  } else if (d.type === "msg") onMsg(d);
  else if (d.type === "error") toast(d.message);
}
function onMsg(m) {
  const peer = m.from === cid ? m.to : m.from;
  if (!known[peer]) known[peer] = {name: "Unknown", on: true};
  const list = (chats[peer] ||= []);
  const i = m.tmp ? list.findIndex((x) => x.id === m.tmp) : -1;
  if (i >= 0) list[i] = m; else list.push(m);
  if (m.from !== cid && peer !== active) unread[peer] = (unread[peer] || 0) + 1;
  renderDevs();
  if (peer === active) renderMsgs();
}

// ---------- ডিভাইস লিস্ট ----------
function renderDevs() {
  const box = $("devs"); box.textContent = "";
  const ids = Object.keys(known).filter((i) => known[i].on || (chats[i] || []).length)
    .sort((a, b) => known[b].on - known[a].on || known[a].name.localeCompare(known[b].name));
  if (!ids.length) { box.append(h("div", "none", "অন্য কোনো ডিভাইস পাওয়া যায়নি।\nএকই নেটওয়ার্কের অন্য ডিভাইসে এই সাইট খুলুন।")); return; }
  ids.forEach((i) => {
    const k = known[i], l = (chats[i] || []).slice(-1)[0];
    const d = h("div", "dev" + (i === active ? " on" : "") + (k.on ? "" : " off")), a = h("div", "av"), g = h("div", "grow");
    avatar(a, k.name);
    g.append(h("b", null, k.name), h("span", null, l ? (l.kind === "file" ? "📎 " + l.name : l.text) : "চ্যাট শুরু করুন"));
    d.append(a, g);
    if (unread[i]) d.append(h("div", "badge", unread[i]));
    d.onclick = () => openChat(i);
    box.append(d);
  });
}
function openChat(i) {
  active = i; unread[i] = 0;
  $("empty").classList.add("hidden"); $("room").classList.remove("hidden"); $("app").classList.add("open");
  head(); renderDevs(); renderMsgs();
}
$("back").onclick = () => { $("app").classList.remove("open"); active = null; renderDevs(); };
function head() {
  const k = known[active]; if (!k) return;
  $("peerName").textContent = k.name; avatar($("peerAv"), k.name);
  $("peerStatus").textContent = k.on ? "অনলাইন" : "অফলাইন";
  $("send").disabled = $("attach").disabled = !k.on;
}

// ---------- মেসেজ দেখানো ----------
function renderMsgs() {
  const box = $("msgs"); box.textContent = "";
  (chats[active] || []).forEach((m) => {
    const row = h("div", "row " + (m.from === cid ? "out" : "in")), b = h("div", "bubble");
    if (m.kind === "file") {
      const f = h("div", "file"), t = h("div", "grow");
      t.append(h("b", "fname", m.name), h("small", null, fmtSize(m.size)));
      f.append(h("div", "ficon", "📄"), t);
      if (m.pending) {
        const bar = h("div", "bar"), fill = h("i"), s = h("small", null, m.err ? "❌ আপলোড ব্যর্থ" : m.pct + "% আপলোড হচ্ছে");
        fill.dataset.p = m.id; fill.style.width = m.pct + "%"; s.dataset.t = m.id;
        bar.append(fill); t.append(bar, s);
      } else {
        const a = h("a", "dl", "⬇"); a.href = API + m.url; a.download = m.name; a.title = "ডাউনলোড"; f.append(a);
      }
      b.append(f);
    } else b.append(h("div", "text", m.text));
    b.append(h("small", "meta", fmtTime(m.ts))); row.append(b); box.append(row);
  });
  box.scrollTop = box.scrollHeight;
}

// ---------- মেসেজ পাঠানো ----------
function sendText() {
  const t = $("text").value.trim(); if (!t || !active) return;
  send({type: "msg", to: active, text: t});
  $("text").value = ""; $("text").style.height = "auto";
}
$("send").onclick = sendText;
$("text").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendText(); } };
$("text").oninput = (e) => { e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; };

// ---------- ফাইল পাঠানো (৮MB করে টুকরো টুকরো আপলোড) ----------
$("attach").onclick = () => $("fileInput").click();
$("fileInput").onchange = (e) => { sendFiles([...e.target.files]); e.target.value = ""; };

function progress(m, p) {
  m.pct = p;
  const f = document.querySelector(`[data-p="${m.id}"]`), s = document.querySelector(`[data-t="${m.id}"]`);
  if (f) f.style.width = p + "%";
  if (s) s.textContent = m.err ? "❌ আপলোড ব্যর্থ" : p + "% আপলোড হচ্ছে";
}
function put(id, off, blob, cb) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open("PUT", `${API}/api/upload/${id}?offset=${off}`);
    x.upload.onprogress = (e) => cb(e.loaded);
    x.onload = () => (x.status < 300 ? ok() : no(new Error(x.status)));
    x.onerror = () => no(new Error("নেটওয়ার্ক সমস্যা"));
    x.send(blob);
  });
}
async function chunk(id, off, blob, cb) {
  for (let i = 0; ; i++) {
    try { return await put(id, off, blob, cb); }
    catch (e) { if (i >= 3) throw e; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
  }
}
async function sendFiles(list) {
  const to = active;
  if (!to || !known[to]?.on) return toast("ডিভাইসটি অফলাইন");
  for (const f of list) {
    if (!f.size) { toast(f.name + ": ফাইলটি খালি"); continue; }
    if (f.size > MAX) { toast(f.name + ": 5GB এর বেশি বড়"); continue; }
    const m = {id: uid(), pending: true, from: cid, to, kind: "file", name: f.name, size: f.size, pct: 0, ts: Date.now()};
    (chats[to] ||= []).push(m); renderDevs(); if (to === active) renderMsgs();
    try {
      const r = await fetch(API + "/api/upload/init", {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({cid, to, name: f.name, size: f.size, tmp: m.id})});
      if (!r.ok) throw new Error((await r.json()).detail || r.status);
      const {id} = await r.json();
      for (let off = 0; off < f.size; off += CHUNK) {
        await chunk(id, off, f.slice(off, off + CHUNK), (l) => progress(m, Math.floor((off + l) / f.size * 100)));
      }
      progress(m, 100);
    } catch (e) { m.err = true; progress(m, m.pct); toast("আপলোড ব্যর্থ: " + e.message); }
  }
}

// ---------- শুরু ----------
const s = sessionStorage.nc_session;
if (s) { try { ({me, room} = JSON.parse(s)); start(); } catch (e) {} }
else $("nameInput").value = localStorage.nc_name || "";
})();
