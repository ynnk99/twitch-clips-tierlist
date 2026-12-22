/* Clip Tier List – Twitch-Clips in eine Tier List einordnen.
 * Reines Frontend: Login per Twitch "Implicit Grant" (kein Server, kein Client-Secret).
 */
(() => {
  "use strict";

  // ---------- Konstanten ----------
  const STORE_KEY = "ctl.state.v1";
  const TOKEN_KEY = "ctl.token";
  const CLIENT_ID_KEY = "ctl.clientId";
  const PREFS_KEY = "ctl.prefs";
  const PENDING_KEY = "ctl.pendingLoad";
  const COLORS = ["#ff7f7f", "#ffbf7f", "#ffdf7f", "#ffff7f", "#bfff7f", "#7fff7f", "#7fffff", "#7fbfff", "#7f7fff", "#ff7fff", "#bf7fbf", "#cfcfcf"];
  const DEFAULT_TIERS = [["S", COLORS[0]], ["A", COLORS[1]], ["B", COLORS[2]], ["C", COLORS[3]], ["D", COLORS[4]], ["F", COLORS[7]]];
  const RANGE_LABELS = { "24h": "letzte 24 Stunden", "7d": "letzte 7 Tage", "30d": "letzte 30 Tage", "90d": "letzte 90 Tage", "365d": "letzte 12 Monate", all: "gesamte Zeit" };

  // ---------- Helfer ----------
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
  const uid = () => Math.random().toString(36).slice(2, 10);
  const fmtNum = (n) => new Intl.NumberFormat("de-DE", { notation: n >= 10000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(n);
  const fmtDate = (d) => new Date(d).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
  const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  const readJSON = (k, fallback = null) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
  const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* Speicher voll oder gesperrt */ } };

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "style") node.style.cssText = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) if (c != null) node.append(c);
    return node;
  }

  function toast(msg, type = "") {
    const t = el("div", { class: `toast ${type}` }, msg);
    $("#toasts").append(t);
    setTimeout(() => t.remove(), type === "error" ? 7000 : 3500);
  }

  // ---------- State ----------
  const freshTiers = () => DEFAULT_TIERS.map(([label, color]) => ({ id: uid(), label, color, items: [] }));
  let state = readJSON(STORE_KEY) || { meta: null, clips: {}, tiers: freshTiers(), pool: [] };
  const prefs = Object.assign({
    cardSize: 144, autoAdvance: true,
    chatEnabled: true, chatChannel: "",
    voteSeconds: 30, voteMode: "median", voteAutoApply: false, voteAutoStart: false, voteNumbers: true, voteAnnounce: false,
  }, readJSON(PREFS_KEY, {}));
  const save = () => writeJSON(STORE_KEY, state);
  const savePrefs = () => writeJSON(PREFS_KEY, prefs);

  const allIdsByRank = () => Object.values(state.clips).sort((a, b) => a.rank - b.rank).map((c) => c.id);
  function tierOf(id) { return state.tiers.findIndex((t) => t.items.includes(id)); }
  function detach(id) {
    state.pool = state.pool.filter((x) => x !== id);
    state.tiers.forEach((t) => (t.items = t.items.filter((x) => x !== id)));
  }
  function insertIntoPoolByRank(id) {
    const r = state.clips[id].rank;
    const idx = state.pool.findIndex((x) => state.clips[x].rank > r);
    idx === -1 ? state.pool.push(id) : state.pool.splice(idx, 0, id);
  }

  // ---------- Auth ----------
  const clientId = () => ((window.CLIP_TIERLIST_CONFIG && window.CLIP_TIERLIST_CONFIG.clientId) || localStorage.getItem(CLIENT_ID_KEY) || "").trim();
  const token = () => (readJSON(TOKEN_KEY) || {}).token || "";
  const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, "");

  function login() {
    if (!clientId()) { openSettings(); toast("Bitte zuerst die Client-ID deiner Twitch-App eintragen."); return; }
    const scope = prefs.voteAnnounce ? "user:write:chat" : "";
    const p = new URLSearchParams({ client_id: clientId(), redirect_uri: redirectUri(), response_type: "token", scope, state: uid() });
    sessionStorage.setItem("ctl.oauthState", p.get("state"));
    location.href = `https://id.twitch.tv/oauth2/authorize?${p}`;
  }
  function logout(silent) {
    const t = token();
    localStorage.removeItem(TOKEN_KEY);
    if (t && clientId()) fetch("https://id.twitch.tv/oauth2/revoke", { method: "POST", body: new URLSearchParams({ client_id: clientId(), token: t }) }).catch(() => {});
    renderAuth();
    if (!silent) toast("Abgemeldet.");
  }
  function handleOAuthRedirect() {
    if (!location.hash) return;
    const p = new URLSearchParams(location.hash.slice(1));
    if (p.get("access_token")) {
      const expected = sessionStorage.getItem("ctl.oauthState");
      if (expected && p.get("state") !== expected) toast("Login-Antwort passte nicht zur Anfrage – bitte erneut verbinden.", "error");
      else writeJSON(TOKEN_KEY, { token: p.get("access_token"), at: Date.now() });
    } else if (p.get("error")) {
      toast(`Twitch-Login fehlgeschlagen: ${p.get("error_description") || p.get("error")}`, "error");
    }
    sessionStorage.removeItem("ctl.oauthState");
    history.replaceState(null, "", location.pathname + location.search);
  }
  async function validateToken() {
    if (!token()) return null;
    try {
      const r = await fetch("https://id.twitch.tv/oauth2/validate", { headers: { Authorization: `OAuth ${token()}` } });
      if (r.status === 401) { logout(true); toast("Twitch-Login ist abgelaufen – bitte neu verbinden.", "error"); return null; }
      if (!r.ok) return null;
      const info = await r.json();
      const cur = readJSON(TOKEN_KEY) || {};
      writeJSON(TOKEN_KEY, { ...cur, login: info.login, userId: info.user_id, scopes: info.scopes || [] });
      return info;
    } catch { return null; }
  }
  function renderAuth() {
    const t = readJSON(TOKEN_KEY);
    $("#loginBtn").hidden = !!t;
    $("#logoutBtn").hidden = !t;
    $("#authStatus").textContent = t ? (t.login ? `Verbunden als ${t.login}` : "Mit Twitch verbunden") : "";
  }

  // ---------- Twitch-API ----------
  async function helix(path, params = {}) {
    const url = new URL(`https://api.twitch.tv/helix/${path}`);
    for (const [k, v] of Object.entries(params)) [].concat(v).forEach((x) => url.searchParams.append(k, x));
    const r = await fetch(url, { headers: { "Client-Id": clientId(), Authorization: `Bearer ${token()}` } });
    if (r.status === 401) { logout(true); throw new Error("Twitch-Login ist abgelaufen – bitte neu verbinden."); }
    if (r.status === 429) throw new Error("Zu viele Anfragen an Twitch – bitte kurz warten.");
    if (!r.ok) {
      let msg = r.statusText;
      try { msg = (await r.json()).message || msg; } catch {}
      throw new Error(`Twitch-API-Fehler (${r.status}): ${msg}`);
    }
    return r.json();
  }

  function rangeDates(range, from, to) {
    const now = new Date();
    const back = { "24h": 1, "7d": 7, "30d": 30, "90d": 90, "365d": 365 }[range];
    if (back) return { start: new Date(now - back * 864e5), end: now };
    if (range === "custom") {
      if (!from || !to) throw new Error("Bitte Start- und Enddatum wählen.");
      const start = new Date(`${from}T00:00:00`);
      const end = new Date(`${to}T00:00:00`);
      end.setDate(end.getDate() + 1); // Enddatum einschließen
      if (end <= start) throw new Error("Das Enddatum muss nach dem Startdatum liegen.");
      return { start, end: end > now ? now : end };
    }
    return { start: null, end: null }; // gesamte Zeit
  }

  async function fetchTopClips({ channel, range, from, to, count }, onProgress) {
    const login = channel.trim().replace(/^https?:\/\/(www\.)?twitch\.tv\//i, "").replace(/[/?#].*$/, "").replace(/^@/, "").toLowerCase();
    if (!/^[a-z0-9_]{2,25}$/.test(login)) throw new Error("Ungültiger Kanalname.");
    const users = await helix("users", { login });
    if (!users.data.length) throw new Error(`Kanal „${login}“ wurde nicht gefunden.`);
    const broadcaster = users.data[0];
    const { start, end } = rangeDates(range, from, to);

    // Twitch liefert Clips nach Aufrufen sortiert, max. 100 pro Seite.
    // Wir holen eine Seite extra und sortieren selbst, damit die Reihenfolge sicher stimmt.
    const maxPages = Math.min(10, Math.ceil(count / 100) + 1);
    const seen = new Map();
    let cursor, page = 0;
    do {
      const params = { broadcaster_id: broadcaster.id, first: 100 };
      if (start) { params.started_at = start.toISOString(); params.ended_at = end.toISOString(); }
      if (cursor) params.after = cursor;
      const res = await helix("clips", params);
      res.data.forEach((c) => seen.set(c.id, c));
      cursor = res.pagination && res.pagination.cursor;
      page++;
      onProgress && onProgress(`Lade Clips … (${seen.size})`);
    } while (cursor && page < maxPages);

    const clips = [...seen.values()].sort((a, b) => b.view_count - a.view_count).slice(0, count);

    // Spielnamen nachladen (optional, Fehler hier sind egal)
    const games = {};
    const gameIds = [...new Set(clips.map((c) => c.game_id).filter(Boolean))];
    try {
      for (let i = 0; i < gameIds.length; i += 100) {
        const g = await helix("games", { id: gameIds.slice(i, i + 100) });
        g.data.forEach((x) => (games[x.id] = x.name));
      }
    } catch {}

    return {
      broadcaster,
      start, end,
      clips: clips.map((c, i) => ({
        id: c.id, rank: i + 1, title: c.title || "(ohne Titel)", views: c.view_count, creator: c.creator_name,
        created: c.created_at, thumb: c.thumbnail_url, url: c.url, duration: c.duration, game: games[c.game_id] || "",
      })),
    };
  }

  async function loadClips(opts) {
    if (!token()) {
      sessionStorage.setItem(PENDING_KEY, JSON.stringify(opts));
      toast("Bitte zuerst mit Twitch verbinden – danach geht's automatisch weiter.");
      login();
      return;
    }
    const placed = state.tiers.reduce((n, t) => n + t.items.length, 0);
    if (placed > 0 && !confirm("Neue Clips laden? Deine aktuelle Einordnung wird ersetzt (Tipp: vorher über „Mehr → Export“ sichern).")) return;

    const btn = $("#loadBtn");
    btn.disabled = true;
    btn.textContent = "Lade …";
    try {
      const res = await fetchTopClips(opts, (m) => (btn.textContent = m));
      if (!res.clips.length) { toast("In diesem Zeitraum gibt es keine Clips für diesen Kanal.", "error"); return; }
      state = {
        meta: {
          channel: res.broadcaster.display_name, login: res.broadcaster.login, range: opts.range,
          start: res.start && res.start.toISOString(), end: res.end && res.end.toISOString(),
          count: opts.count, found: res.clips.length, fetchedAt: new Date().toISOString(),
        },
        clips: Object.fromEntries(res.clips.map((c) => [c.id, c])),
        tiers: state.tiers.map((t) => ({ ...t, items: [] })),
        pool: res.clips.map((c) => c.id),
      };
      render();
      if (res.clips.length < opts.count) toast(`Nur ${res.clips.length} Clips in diesem Zeitraum gefunden.`);
      else toast(`${res.clips.length} Clips geladen – viel Spaß beim Ranken!`);
      const url = new URL(location.href);
      url.search = new URLSearchParams({ channel: res.broadcaster.login, range: opts.range, count: opts.count, ...(opts.range === "custom" ? { from: opts.from, to: opts.to } : {}) });
      history.replaceState(null, "", url);
    } catch (e) {
      toast(e.message || String(e), "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Clips laden";
      renderAuth();
    }
  }

  // ---------- Rendering ----------
  function cardEl(id) {
    const c = state.clips[id];
    return el("div", { class: "card", "data-id": id, tabindex: 0, title: `#${c.rank} · ${c.title}\n${fmtNum(c.views)} Aufrufe` },
      el("img", { src: c.thumb, alt: "", loading: "lazy", draggable: "false" }),
      el("span", { class: "badge" }, `#${c.rank}`),
      el("span", { class: "views" }, `👁 ${fmtNum(c.views)}`),
      el("span", { class: "title" }, c.title),
    );
  }

  function renderTiers() {
    const root = $("#tierlist");
    root.replaceChildren(...state.tiers.map((t, i) =>
      el("div", { class: "tier", "data-tier": t.id },
        el("div", { class: `tier-label${t.label.length > 3 ? " long" : ""}`, style: `background:${t.color}`, title: "Klicken zum Bearbeiten", onclick: () => openTierDialog(i) }, t.label),
        el("div", { class: "dropzone", "data-zone": t.id }, t.items.filter((id) => state.clips[id]).map(cardEl)),
        el("button", { class: "tier-gear", title: "Tier bearbeiten", "aria-label": `Tier ${t.label} bearbeiten`, onclick: () => openTierDialog(i) }, "⚙"),
      )));
  }

  function renderPool() {
    $("#pool").replaceChildren(...state.pool.filter((id) => state.clips[id]).map(cardEl));
    const total = Object.keys(state.clips).length;
    const has = total > 0;
    $("#poolCount").textContent = has ? state.pool.length : "";
    $("#emptyState").hidden = has;
    $("#pool").hidden = !has;
    $("#toolbar").hidden = !has;
    const done = total - state.pool.length;
    $("#progressFill").style.width = has ? `${(done / total) * 100}%` : "0";
    $("#progressText").textContent = `${done} / ${total} eingeordnet`;
    $("#watchBtn").disabled = state.pool.length === 0;
  }

  function renderMeta() {
    const m = state.meta, line = $("#metaLine");
    if (!m) { line.textContent = ""; return; }
    const period = m.range === "custom" || !RANGE_LABELS[m.range]
      ? `${fmtDate(m.start)} – ${fmtDate(new Date(new Date(m.end) - 1))}`
      : RANGE_LABELS[m.range];
    line.replaceChildren("Top ", el("b", {}, String(m.found)), " Clips von ",
      el("a", { href: `https://www.twitch.tv/${m.login}/clips`, target: "_blank", rel: "noopener" }, m.channel),
      ` · Zeitraum: ${period} · geladen am ${fmtDate(m.fetchedAt)}`);
  }

  function render() {
    renderTiers();
    renderPool();
    renderMeta();
    save();
  }

  // ---------- Drag & Drop (Pointer-Events: Maus, Touch, Stift) ----------
  let drag = null;

  document.addEventListener("pointerdown", (e) => {
    const card = e.target.closest(".card:not(.ghost)");
    if (!card || e.button !== 0) return;
    if (e.pointerType === "mouse") e.preventDefault();
    const r = card.getBoundingClientRect();
    drag = { card, id: card.dataset.id, sx: e.clientX, sy: e.clientY, ox: e.clientX - r.left, oy: e.clientY - r.top, w: r.width, h: r.height, started: false };
  });

  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
      drag.started = true;
      drag.ghost = drag.card.cloneNode(true);
      drag.ghost.classList.add("ghost");
      Object.assign(drag.ghost.style, { width: `${drag.w}px`, height: `${drag.h}px` });
      document.body.append(drag.ghost);
      drag.card.classList.add("dragging");
      document.body.classList.add("is-dragging");
    }
    drag.ghost.style.left = `${e.clientX - drag.ox}px`;
    drag.ghost.style.top = `${e.clientY - drag.oy}px`;

    // Auto-Scroll am Bildschirmrand
    const edge = 70;
    if (e.clientY < edge) window.scrollBy(0, -14);
    else if (e.clientY > innerHeight - edge) window.scrollBy(0, 14);

    const zone = document.elementFromPoint(e.clientX, e.clientY)?.closest(".dropzone");
    $$(".dropzone.over").forEach((z) => z !== zone && z.classList.remove("over"));
    if (!zone) return;
    zone.classList.add("over");
    const before = $$(".card:not(.dragging)", zone).find((c) => {
      const r = c.getBoundingClientRect();
      return e.clientY < r.top || (e.clientY <= r.bottom && e.clientX < r.left + r.width / 2);
    });
    if (before) { if (drag.card.nextSibling !== before) zone.insertBefore(drag.card, before); }
    else if (zone.lastElementChild !== drag.card) zone.append(drag.card);
  });

  function endDrag(e, cancelled) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.started) { if (!cancelled) openViewer(d.id); return; }
    d.ghost.remove();
    d.card.classList.remove("dragging");
    document.body.classList.remove("is-dragging");
    $$(".dropzone.over").forEach((z) => z.classList.remove("over"));
    // Reihenfolge aus dem DOM übernehmen
    state.tiers.forEach((t) => {
      const zone = $(`.dropzone[data-zone="${t.id}"]`);
      t.items = $$(".card", zone).map((c) => c.dataset.id);
    });
    state.pool = $$("#pool .card").map((c) => c.dataset.id);
    render();
  }
  document.addEventListener("pointerup", (e) => endDrag(e, false));
  document.addEventListener("pointercancel", (e) => endDrag(e, true));

  // Tastatur: Enter auf einer Karte öffnet den Viewer
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.classList?.contains("card")) openViewer(e.target.dataset.id);
  });

  // ---------- Clip-Viewer ----------
  const viewer = $("#viewer");
  let currentId = null;

  function embedSrc(id) {
    const parents = new Set([location.hostname || "localhost"]);
    const p = new URLSearchParams({ clip: id, autoplay: "true", muted: "false" });
    parents.forEach((h) => p.append("parent", h));
    return `https://clips.twitch.tv/embed?${p}`;
  }

  function openViewer(id) {
    if (!state.clips[id]) return;
    if (vote && vote.clipId !== id) cancelVote(true);
    currentId = id;
    const c = state.clips[id];
    $("#vRank").textContent = `#${c.rank}`;
    $("#vTitle").textContent = c.title;
    $("#vTitle").title = c.title;
    $("#vFrame").src = embedSrc(id);
    $("#vInfo").replaceChildren(
      el("span", {}, `👁 ${fmtNum(c.views)} Aufrufe`),
      el("span", {}, `⏱ ${fmtDur(c.duration)}`),
      c.game ? el("span", {}, `🎮 ${c.game}`) : null,
      el("span", {}, `✂ geclippt von ${c.creator}`),
      el("span", {}, `📅 ${fmtDate(c.created)}`),
      el("a", { href: c.url, target: "_blank", rel: "noopener" }, "Auf Twitch öffnen ↗"),
    );
    renderViewerTiers();
    $("#vAuto").checked = prefs.autoAdvance;
    if (!viewer.open) {
      if (prefs.chatEnabled) {
        $("#viewerChatSlot").append($("#chatPanel"));
        $("#viewerChatSlot").hidden = false;
        viewer.classList.add("with-chat");
      }
      viewer.showModal();
      chat.scrollToBottom();
    }
    viewer.focus();
    renderVote();
    if (prefs.voteAutoStart && !vote && tierOf(id) === -1 && chat.connected) setTimeout(() => { if (currentId === id && !vote) startVote(); }, 400);
  }

  function renderViewerTiers() {
    const cur = tierOf(currentId);
    $("#vTiers").replaceChildren(
      ...state.tiers.map((t, i) => el("button", {
        class: `tier-btn${cur === i ? " current" : ""}`, style: `background:${t.color}`, title: `In ${t.label} einordnen${i < 9 ? ` (Taste ${i + 1})` : ""}`,
        onclick: () => assign(currentId, i),
      }, t.label, i < 9 ? el("small", {}, String(i + 1)) : null)),
      el("button", { class: `tier-btn pool-btn${cur === -1 ? " current" : ""}`, title: "Zurück in den Pool (Taste 0)", onclick: () => assign(currentId, -1) }, "Pool", el("small", {}, "0")),
    );
  }

  function assign(id, tierIndex) {
    if (!id) return;
    if (vote && vote.clipId === id) cancelVote(true);
    const wasUnranked = tierOf(id) === -1;
    detach(id);
    if (tierIndex < 0) insertIntoPoolByRank(id);
    else state.tiers[tierIndex].items.push(id);
    render();
    if (tierIndex >= 0 && prefs.autoAdvance) {
      const next = nextUnranked(id);
      if (next) openViewer(next);
      else { closeViewer(); toast("🎉 Alle Clips eingeordnet!"); }
    } else {
      renderViewerTiers();
      if (tierIndex >= 0 && wasUnranked) toast(`In ${state.tiers[tierIndex].label} eingeordnet.`);
    }
  }

  function nextUnranked(afterId) {
    if (!state.pool.length) return null;
    const r = (state.clips[afterId] && state.clips[afterId].rank) || 0;
    const sorted = [...state.pool].sort((a, b) => state.clips[a].rank - state.clips[b].rank);
    return sorted.find((x) => state.clips[x].rank > r) || sorted[0];
  }

  function step(dir) {
    const ids = allIdsByRank();
    const i = ids.indexOf(currentId);
    openViewer(ids[(i + dir + ids.length) % ids.length]);
  }

  function closeViewer() {
    if (viewer.open) viewer.close();
  }
  viewer.addEventListener("close", () => {
    $("#vFrame").src = "about:blank";
    currentId = null;
    cancelVote(true);
    $("#chatHome").append($("#chatPanel"));
    $("#viewerChatSlot").hidden = true;
    viewer.classList.remove("with-chat");
    chat.scrollToBottom();
  });
  viewer.addEventListener("click", (e) => { if (e.target === viewer) closeViewer(); });
  $("#vClose").onclick = closeViewer;
  $("#vPrev").onclick = () => step(-1);
  $("#vNext").onclick = () => step(1);
  $("#vAuto").onchange = (e) => { prefs.autoAdvance = e.target.checked; savePrefs(); };
  viewer.addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea")) return;
    if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
    else if (e.key === "0") assign(currentId, -1);
    else if (e.key === "v" || e.key === "V") { if (vote && !vote.done) finishVote(); else startVote(); }
    else if (/^[1-9]$/.test(e.key) && state.tiers[+e.key - 1]) assign(currentId, +e.key - 1);
  });


  // ---------- Chat ----------
  const chat = new window.TwitchChat({
    list: $("#chatList"),
    moreBtn: $("#chatMore"),
    helix: (path, params) => (token() && clientId() ? helix(path, params) : Promise.reject(new Error("kein Login"))),
    onStatus: (st, text) => {
      const dot = $("#chatDot");
      dot.className = `dot ${st}`;
      dot.title = text;
      renderVote();
    },
    onMessage: (m) => registerVote(m),
  });

  function applyChatVisibility() {
    $("#chatHome").hidden = !prefs.chatEnabled;
    $("#chatToggle").classList.toggle("primary", prefs.chatEnabled);
    if (prefs.chatEnabled && prefs.chatChannel && !chat.channel) chat.connect(prefs.chatChannel);
    if (!prefs.chatEnabled) chat.disconnect();
  }
  function connectChat(channel) {
    channel = (channel || "").trim().replace(/^https?:\/\/(www\.)?twitch\.tv\//i, "").replace(/[/?#].*$/, "").replace(/^[@#]/, "").toLowerCase();
    if (!channel) return;
    prefs.chatChannel = channel;
    savePrefs();
    $("#chatChannel").value = channel;
    if (prefs.chatEnabled) chat.connect(channel);
  }
  $("#chatForm").addEventListener("submit", (e) => { e.preventDefault(); connectChat($("#chatChannel").value); });
  $("#chatToggle").onclick = () => { prefs.chatEnabled = !prefs.chatEnabled; savePrefs(); applyChatVisibility(); };
  $("#chatClose").onclick = () => {
    if (viewer.open) { viewer.close(); }
    prefs.chatEnabled = false; savePrefs(); applyChatVisibility();
  };

  // ---------- Chat-Voting ----------
  let vote = null; // { clipId, endsAt, votes: Map(login → tierIndex), done, result, applyTimer }

  function voteTokens() {
    return state.tiers.map((t, i) => (prefs.voteNumbers ? `${t.label}/${i + 1}` : t.label));
  }

  function parseVote(text) {
    const t = text.replace(/[\u034f\u200b-\u200d\u2060\u{E0000}]/gu, "").trim()
      .replace(/[!.?]+$/, "").replace(/\s*-?\s*tier$/i, "").trim().toLowerCase();
    if (!t || t.length > 40) return null;
    const i = state.tiers.findIndex((x) => x.label.trim().toLowerCase() === t);
    if (i >= 0) return i;
    if (prefs.voteNumbers && /^\d{1,2}$/.test(t) && +t >= 1 && +t <= state.tiers.length) return +t - 1;
    return null;
  }

  function registerVote(m) {
    if (!vote || vote.done) return null;
    const idx = parseVote(m.text);
    if (idx == null) return null;
    vote.votes.set(m.userId || m.login, idx); // pro Person zählt die letzte Stimme
    scheduleVoteRender();
    return `🗳 ${state.tiers[idx].label}`;
  }

  let voteRenderQueued = false;
  function scheduleVoteRender() {
    if (voteRenderQueued) return;
    voteRenderQueued = true;
    requestAnimationFrame(() => { voteRenderQueued = false; renderVote(); });
  }

  function computeResult(votes) {
    const vals = [...votes.values()].sort((a, b) => a - b);
    const n = vals.length;
    if (!n) return null;
    const avg = vals.reduce((s, v) => s + v, 0) / n;
    const med = n % 2 ? vals[(n - 1) / 2] : (vals[n / 2 - 1] + vals[n / 2]) / 2;
    const value = prefs.voteMode === "avg" ? avg : med;
    // Runden: bei genau x,5 gewinnt das bessere (höhere) Tier
    const index = Math.max(0, Math.min(state.tiers.length - 1, Math.ceil(value - 0.5)));
    return { n, avg, med, value, index };
  }

  function startVote() {
    if (!currentId) return;
    if (!chat.connected) { toast("Der Chat ist nicht verbunden – bitte rechts im Chat einen Kanal eintragen.", "error"); return; }
    cancelVote(true);
    const secs = Math.max(5, Math.min(600, +prefs.voteSeconds || 30));
    vote = { clipId: currentId, endsAt: Date.now() + secs * 1000, votes: new Map(), done: false };
    vote.timer = setInterval(tickVote, 200);
    renderVote();
    const c = state.clips[currentId];
    announce(`🗳 Voting für Clip #${c.rank} „${c.title.slice(0, 80)}“: Schreibt ${state.tiers.map((t) => t.label).join(", ")}${prefs.voteNumbers ? ` (oder 1–${state.tiers.length})` : ""} in den Chat! ${secs} Sekunden.`);
  }

  function tickVote() {
    if (!vote || vote.done) return;
    if (Date.now() >= vote.endsAt) finishVote();
    else renderVoteTimer();
  }

  function finishVote() {
    if (!vote || vote.done) return;
    clearInterval(vote.timer);
    vote.done = true;
    vote.endsAt = Math.min(vote.endsAt, Date.now());
    vote.result = computeResult(vote.votes);
    renderVote();
    const r = vote.result;
    if (!r) { announce("Voting beendet – keine Stimmen abgegeben."); return; }
    const t = state.tiers[r.index];
    announce(`Ergebnis: ${t.label}-Tier! (${prefs.voteMode === "avg" ? "Durchschnitt" : "Median"} aus ${r.n} ${r.n === 1 ? "Stimme" : "Stimmen"})`);
    if (prefs.voteAutoApply) {
      const v = vote;
      v.applyTimer = setTimeout(() => { if (vote === v) applyVote(); }, 2500);
      renderVote();
    }
  }

  function applyVote() {
    if (!vote || !vote.result) return;
    const { clipId, result } = vote;
    cancelVote(true);
    assign(clipId, result.index);
  }

  function cancelVote(silent) {
    if (!vote) return;
    clearInterval(vote.timer);
    clearTimeout(vote.applyTimer);
    vote = null;
    renderVote();
    if (!silent) toast("Voting abgebrochen.");
  }

  function renderVoteTimer() {
    if (!vote) return;
    const left = Math.max(0, vote.endsAt - Date.now());
    const el2 = $("#voteTimer");
    if (vote.done) { el2.textContent = "Ende"; el2.className = "vote-timer done"; return; }
    const s = Math.ceil(left / 1000);
    el2.textContent = s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${s}s`;
    el2.className = `vote-timer${s <= 5 ? " low" : ""}`;
  }

  function renderVote() {
    const panel = $("#votePanel");
    const startBtn = $("#voteStart");
    if (!startBtn) return;
    const active = vote && vote.clipId === currentId;
    panel.hidden = !active;
    viewer.classList.toggle("voting", !!active);
    startBtn.disabled = !!(vote && !vote.done);
    startBtn.textContent = vote && vote.done ? "🗳 Nochmal abstimmen" : "🗳 Chat abstimmen lassen";
    startBtn.title = chat.connected ? "Chat abstimmen lassen (Taste V)" : "Zuerst den Chat verbinden";
    if (!active) return;

    renderVoteTimer();
    $("#voteHint").replaceChildren(
      vote.done ? "Abstimmung beendet." : "Chat, stimmt ab! Schreibt ",
      ...(vote.done ? [] : voteTokens().flatMap((t, i, a) => [el("b", {}, t), i < a.length - 1 ? " " : ""])),
    );

    const counts = state.tiers.map(() => 0);
    vote.votes.forEach((i) => { if (counts[i] != null) counts[i]++; });
    const max = Math.max(1, ...counts);
    const live = computeResult(vote.votes);
    const winner = vote.done && vote.result ? vote.result.index : -1;
    $("#voteBars").replaceChildren(...state.tiers.map((t, i) =>
      el("div", { class: `vote-col${i === winner ? " winner" : ""}` },
        el("div", { class: "count" }, String(counts[i])),
        el("div", { class: "bar-area" }, el("div", { class: "bar", style: `height:${(counts[i] / max) * 100}%;background:${t.color}` })),
        el("div", { class: "lbl", style: `background:${t.color}`, title: t.label }, t.label),
      )));

    const fmt = (v) => v.toLocaleString("de-DE", { maximumFractionDigits: 2 });
    const tierAt = (v) => state.tiers[Math.max(0, Math.min(state.tiers.length - 1, Math.ceil(v - 0.5)))].label;
    const stats = $("#voteStats");
    if (!live) stats.replaceChildren(el("b", {}, "0"), " Stimmen bisher");
    else {
      const modeName = prefs.voteMode === "avg" ? "Durchschnitt" : "Median";
      stats.replaceChildren(
        el("b", {}, String(live.n)), live.n === 1 ? " Stimme · " : " Stimmen · ",
        `Median: ${tierAt(live.med)} (${fmt(live.med + 1)}) · Ø ${tierAt(live.avg)} (${fmt(live.avg + 1)})`,
        vote.done ? el("div", { class: "result" }, `Ergebnis (${modeName}): `, el("b", {}, state.tiers[live.index].label)) : "",
      );
    }

    const acts = [];
    if (!vote.done) {
      acts.push(el("button", { class: "btn", onclick: finishVote }, "⏹ Jetzt beenden"));
      acts.push(el("button", { class: "btn ghost", onclick: () => cancelVote(false) }, "Abbrechen"));
    } else {
      if (vote.result) acts.push(el("button", { class: "btn primary", onclick: applyVote }, vote.applyTimer ? `Übernehme ${state.tiers[vote.result.index].label} …` : `In ${state.tiers[vote.result.index].label} einordnen`));
      if (vote.applyTimer) acts.push(el("button", { class: "btn ghost", onclick: () => { clearTimeout(vote.applyTimer); vote.applyTimer = null; renderVote(); } }, "Nicht übernehmen"));
      acts.push(el("button", { class: "btn ghost", onclick: () => cancelVote(true) }, "Schließen"));
    }
    $("#voteActions").replaceChildren(...acts);
  }

  // Ankündigung im Chat (optional, braucht Scope user:write:chat)
  let announceWarned = false;
  async function announce(message) {
    if (!prefs.voteAnnounce || !chat.roomId) return;
    const t = readJSON(TOKEN_KEY) || {};
    if (!t.userId || !(t.scopes || []).includes("user:write:chat")) {
      if (!announceWarned) { announceWarned = true; toast("Für Chat-Ankündigungen bitte neu mit Twitch verbinden (Schreibrecht fehlt).", "error"); }
      return;
    }
    try {
      const r = await fetch("https://api.twitch.tv/helix/chat/messages", {
        method: "POST",
        headers: { "Client-Id": clientId(), Authorization: `Bearer ${t.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ broadcaster_id: chat.roomId, sender_id: t.userId, message: message.slice(0, 500) }),
      });
      const d = await r.json().catch(() => ({}));
      const sent = d.data && d.data[0];
      if (!r.ok || (sent && !sent.is_sent)) throw new Error((sent && sent.drop_reason && sent.drop_reason.message) || d.message || r.status);
    } catch (e) {
      if (!announceWarned) { announceWarned = true; toast(`Ankündigung im Chat fehlgeschlagen: ${e.message}`, "error"); }
    }
  }

  // Voting-Einstellungen
  $("#voteSeconds").value = prefs.voteSeconds;
  $("#voteMode").value = prefs.voteMode;
  $("#voteAutoApply").checked = prefs.voteAutoApply;
  $("#voteAutoStart").checked = prefs.voteAutoStart;
  $("#voteNumbers").checked = prefs.voteNumbers;
  $("#voteAnnounce").checked = prefs.voteAnnounce;
  $("#voteSeconds").addEventListener("change", (e) => { prefs.voteSeconds = Math.max(5, Math.min(600, Math.round(+e.target.value) || 30)); e.target.value = prefs.voteSeconds; savePrefs(); });
  $("#voteMode").addEventListener("change", (e) => {
    prefs.voteMode = e.target.value; savePrefs();
    if (vote && vote.done) { vote.result = computeResult(vote.votes); }
    renderVote();
  });
  for (const [id, key] of [["voteAutoApply", "voteAutoApply"], ["voteAutoStart", "voteAutoStart"], ["voteNumbers", "voteNumbers"]]) {
    $(`#${id}`).addEventListener("change", (e) => { prefs[key] = e.target.checked; savePrefs(); renderVote(); });
  }
  $("#voteAnnounce").addEventListener("change", (e) => {
    prefs.voteAnnounce = e.target.checked; savePrefs();
    announceWarned = false;
    const t = readJSON(TOKEN_KEY) || {};
    if (e.target.checked && !(t.scopes || []).includes("user:write:chat")) {
      if (confirm("Damit die Seite im Chat schreiben darf, musst du dich einmal neu mit Twitch verbinden (Berechtigung „Chat-Nachrichten senden“). Jetzt neu verbinden?\n\nDeine Tier List bleibt erhalten.")) login();
    }
  });
  $("#voteStart").onclick = startVote;

  // ---------- Tier bearbeiten ----------
  const tierDialog = $("#tierDialog");
  let editIndex = -1;

  function openTierDialog(i) {
    editIndex = i;
    const t = state.tiers[i];
    $("#tierName").value = t.label;
    renderSwatches(t.color);
    tierDialog.showModal();
    $("#tierName").select();
  }
  function renderSwatches(active) {
    const custom = el("input", { type: "color", value: active, title: "Eigene Farbe" });
    custom.oninput = () => setTierColor(custom.value);
    $("#swatches").replaceChildren(
      ...COLORS.map((c) => el("button", { type: "button", class: `swatch${c === active ? " active" : ""}`, style: `background:${c}`, "aria-label": c, onclick: () => setTierColor(c) })),
      custom,
    );
  }
  function setTierColor(c) {
    state.tiers[editIndex].color = c;
    renderSwatches(c);
    render();
  }
  $("#tierName").addEventListener("input", (e) => {
    state.tiers[editIndex].label = e.target.value.trim() || "?";
    render();
  });
  $$(".tier-actions button").forEach((b) => b.addEventListener("click", () => {
    const i = editIndex, T = state.tiers;
    const act = b.dataset.act;
    if (act === "up" && i > 0) { [T[i - 1], T[i]] = [T[i], T[i - 1]]; editIndex--; }
    else if (act === "down" && i < T.length - 1) { [T[i + 1], T[i]] = [T[i], T[i + 1]]; editIndex++; }
    else if (act === "addAbove" || act === "addBelow") {
      const at = act === "addAbove" ? i : i + 1;
      T.splice(at, 0, { id: uid(), label: "Neu", color: COLORS[T.length % COLORS.length], items: [] });
      render(); tierDialog.close(); openTierDialog(at); return;
    } else if (act === "clear") {
      T[i].items.forEach(insertIntoPoolByRank); T[i].items = [];
    } else if (act === "delete") {
      if (T.length <= 1) { toast("Mindestens eine Zeile muss bleiben."); return; }
      T[i].items.forEach(insertIntoPoolByRank);
      T.splice(i, 1);
      render(); tierDialog.close(); return;
    }
    render();
  }));

  // ---------- Einstellungen ----------
  const settingsDialog = $("#settingsDialog");
  function openSettings() {
    const fromConfig = window.CLIP_TIERLIST_CONFIG && window.CLIP_TIERLIST_CONFIG.clientId;
    $("#redirectUri").textContent = redirectUri();
    $("#clientIdInput").value = clientId();
    $("#clientIdInput").disabled = !!fromConfig;
    $("#clientIdHint").textContent = fromConfig
      ? "Die Client-ID ist fest in config.js hinterlegt."
      : "Wird nur in deinem Browser gespeichert. Tipp: In config.js eintragen, damit Besucher nichts einstellen müssen.";
    settingsDialog.showModal();
  }
  settingsDialog.addEventListener("close", () => {
    if (settingsDialog.returnValue !== "save" || $("#clientIdInput").disabled) return;
    const v = $("#clientIdInput").value.trim();
    if (v !== localStorage.getItem(CLIENT_ID_KEY)) logout(true);
    v ? localStorage.setItem(CLIENT_ID_KEY, v) : localStorage.removeItem(CLIENT_ID_KEY);
    toast("Gespeichert.");
  });
  $("#copyRedirect").onclick = () => navigator.clipboard.writeText(redirectUri()).then(() => toast("Redirect-URL kopiert."));

  // ---------- Formular ----------
  let count = 50;
  function setCount(n) {
    count = Math.max(1, Math.min(500, Math.round(n) || 50));
    $("#countInput").value = count;
    $$("#countSeg button").forEach((b) => b.classList.toggle("active", +b.dataset.count === count));
  }
  $$("#countSeg button").forEach((b) => (b.onclick = () => setCount(+b.dataset.count)));
  $("#countInput").addEventListener("change", (e) => setCount(+e.target.value));
  $("#rangeSelect").addEventListener("change", (e) => {
    $("#customRange").hidden = e.target.value !== "custom";
    if (e.target.value === "custom" && !$("#fromInput").value) {
      const today = new Date();
      $("#toInput").value = today.toISOString().slice(0, 10);
      $("#fromInput").value = new Date(today - 30 * 864e5).toISOString().slice(0, 10);
    }
  });
  const formValues = () => ({
    channel: $("#channelInput").value, range: $("#rangeSelect").value,
    from: $("#fromInput").value, to: $("#toInput").value, count,
  });
  function fillForm(o) {
    if (o.channel) $("#channelInput").value = o.channel;
    if (o.range && RANGE_LABELS[o.range] || o.range === "custom") $("#rangeSelect").value = o.range;
    $("#customRange").hidden = $("#rangeSelect").value !== "custom";
    if (o.from) $("#fromInput").value = o.from;
    if (o.to) $("#toInput").value = o.to;
    if (o.count) setCount(+o.count);
  }
  $("#loadForm").addEventListener("submit", (e) => { e.preventDefault(); loadClips(formValues()); });

  // ---------- Toolbar ----------
  $("#watchBtn").onclick = () => {
    const first = [...state.pool].sort((a, b) => state.clips[a].rank - state.clips[b].rank)[0];
    if (first) openViewer(first);
  };
  function applySize() {
    document.documentElement.style.setProperty("--card-w", `${prefs.cardSize}px`);
    document.body.classList.toggle("compact", prefs.cardSize < 120);
    $("#sizeRange").value = prefs.cardSize;
  }
  $("#sizeRange").addEventListener("input", (e) => { prefs.cardSize = +e.target.value; applySize(); savePrefs(); });

  const closeMenu = () => $(".menu").removeAttribute("open");
  document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) closeMenu(); });

  $("#resetBtn").onclick = () => {
    closeMenu();
    if (!confirm("Alle Clips zurück in den Pool legen?")) return;
    state.tiers.forEach((t) => (t.items = []));
    state.pool = allIdsByRank();
    render();
  };
  $("#sortPoolBtn").onclick = () => {
    closeMenu();
    state.pool.sort((a, b) => state.clips[a].rank - state.clips[b].rank);
    render();
  };
  $("#addTierBtn").onclick = () => {
    closeMenu();
    state.tiers.push({ id: uid(), label: "Neu", color: COLORS[state.tiers.length % COLORS.length], items: [] });
    render();
    openTierDialog(state.tiers.length - 1);
  };
  $("#textBtn").onclick = () => {
    closeMenu();
    const m = state.meta;
    const lines = [m ? `Clip Tier List – ${m.channel} (Top ${m.found})` : "Clip Tier List", ""];
    state.tiers.forEach((t) => {
      lines.push(`${t.label}:`);
      t.items.forEach((id) => { const c = state.clips[id]; lines.push(`  • ${c.title} (#${c.rank}, ${fmtNum(c.views)} Aufrufe) – ${c.url}`); });
      if (!t.items.length) lines.push("  –");
    });
    navigator.clipboard.writeText(lines.join("\n")).then(() => toast("Tier List als Text kopiert."), () => toast("Kopieren nicht möglich.", "error"));
  };
  $("#exportBtn").onclick = () => {
    closeMenu();
    const blob = new Blob([JSON.stringify({ app: "clip-tierlist", version: 1, ...state }, null, 2)], { type: "application/json" });
    const a = el("a", { href: URL.createObjectURL(blob), download: `tierlist-${state.meta?.login || "clips"}-${new Date().toISOString().slice(0, 10)}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $("#importBtn").onclick = () => { closeMenu(); $("#importFile").click(); };
  $("#importFile").onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!d.clips || !Array.isArray(d.tiers) || !Array.isArray(d.pool)) throw new Error();
      state = { meta: d.meta || null, clips: d.clips, tiers: d.tiers, pool: d.pool };
      render();
      toast("Tier List importiert.");
    } catch { toast("Die Datei ist keine gültige Tier-List-Datei.", "error"); }
  };
  $("#imageBtn").onclick = async () => {
    closeMenu();
    if (!window.html2canvas) { toast("Bild-Export konnte nicht geladen werden.", "error"); return; }
    const node = $("#tierlist");
    node.classList.add("exporting");
    try {
      const canvas = await html2canvas(node, { useCORS: true, backgroundColor: "#1a1a17", scale: 2, ignoreElements: (x) => x.classList?.contains("tier-gear") });
      const a = el("a", { href: canvas.toDataURL("image/png"), download: `tierlist-${state.meta?.login || "clips"}.png` });
      a.click();
    } catch (err) {
      toast("Bild konnte nicht erstellt werden.", "error");
    } finally { node.classList.remove("exporting"); }
  };

  $("#loginBtn").onclick = login;
  $("#logoutBtn").onclick = () => logout(false);
  $("#settingsBtn").onclick = openSettings;

  // ---------- Start ----------
  handleOAuthRedirect();
  renderAuth();
  applySize();
  if (state.meta) fillForm({ channel: state.meta.login, range: state.meta.range, count: state.meta.count });
  fillForm(Object.fromEntries(new URLSearchParams(location.search)));
  render();

  $("#chatChannel").value = prefs.chatChannel;
  applyChatVisibility();

  validateToken().then((info) => {
    renderAuth();
    if (info && !prefs.chatChannel) connectChat(info.login); // Standard: Chat des eingeloggten Kanals
    const pending = sessionStorage.getItem(PENDING_KEY);
    if (pending && token()) {
      sessionStorage.removeItem(PENDING_KEY);
      const opts = JSON.parse(pending);
      fillForm(opts);
      loadClips(opts);
    }
  });
})();
