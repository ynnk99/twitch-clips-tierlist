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
  const COLORS = ["#FF4D00", "#FF9F1C", "#FFD23F", "#3DDC97", "#5B9BFF", "#BDBDB6", "#FF6FB5", "#9B7BFF", "#2EC4D6", "#A3E635", "#F2EFE4", "#B08968"];
  const DEFAULT_TIERS = [["S", COLORS[0]], ["A", COLORS[1]], ["B", COLORS[2]], ["C", COLORS[3]], ["D", COLORS[4]], ["F", COLORS[5]]];
  // Alte Standardfarben (Pastell) automatisch auf die neue Palette umstellen
  const OLD_DEFAULT_COLORS = { S: "#ff7f7f", A: "#ffbf7f", B: "#ffdf7f", C: "#ffff7f", D: "#bfff7f", F: "#7fbfff" };
  const RANGE_LABELS = { "24h": "letzte 24 Stunden", "7d": "letzte 7 Tage", "30d": "letzte 30 Tage", "90d": "letzte 90 Tage", "365d": "letzte 12 Monate", all: "gesamte Zeit", y2026: "das Jahr 2026" };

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

  const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));

  function toast(msg, type = "") {
    const t = el("div", { class: `toast ${type}` }, msg);
    $("#toasts").append(t);
    setTimeout(() => t.remove(), type === "error" ? 7000 : 3500);
  }

  // ---------- State ----------
  const freshTiers = () => DEFAULT_TIERS.map(([label, color]) => ({ id: uid(), label, color, items: [] }));
  let state = readJSON(STORE_KEY) || { meta: null, clips: {}, tiers: freshTiers(), pool: [], chat: {} };
  state.tiers.forEach((t) => {
    if (OLD_DEFAULT_COLORS[t.label] && t.color.toLowerCase() === OLD_DEFAULT_COLORS[t.label]) t.color = DEFAULT_TIERS.find(([l]) => l === t.label)[1];
  });
  state.chat = state.chat || {}; // Chat-Wertungen: clipId → { tierId, n, avg, med, mode, counts, at }
  const prefs = Object.assign({
    cardSize: 144, autoAdvance: true,
    chatEnabled: true, chatChannel: "",
    voteSeconds: 30, voteMode: "median", voteBlind: true, voteAutoStart: false, voteNumbers: true, voteAnnounce: false,
    view: "mine", poolSort: "views", catSort: "clips", catOpen: true,
  }, readJSON(PREFS_KEY, {}));
  const save = () => writeJSON(STORE_KEY, state);
  const savePrefs = () => writeJSON(PREFS_KEY, prefs);

  const allIdsByRank = () => Object.values(state.clips).sort((a, b) => a.rank - b.rank).map((c) => c.id);

  // Sortierung der Clip-Ansicht: "views" (Rang), "new" (neueste zuerst), "old" (älteste zuerst)
  function sortIds(ids) {
    const C = state.clips;
    const mode = prefs.poolSort;
    const byDate = (a, b) => new Date(C[a].created) - new Date(C[b].created) || C[a].rank - C[b].rank;
    if (mode === "new") return [...ids].sort((a, b) => byDate(b, a));
    if (mode === "old") return [...ids].sort(byDate);
    return [...ids].sort((a, b) => C[a].rank - C[b].rank);
  }
  const sortedIds = () => sortIds(Object.keys(state.clips));
  const monthKey = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const monthLabel = (iso) => new Date(iso).toLocaleDateString("de-DE", { month: "long", year: "numeric" });
  function tierOf(id) { return state.tiers.findIndex((t) => t.items.includes(id)); }
  function chatTierOf(id) { const r = state.chat[id]; return r ? state.tiers.findIndex((t) => t.id === r.tierId) : -1; }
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
    fill($("#authStatus"), t ? (t.login ? ["Verbunden als ", el("b", {}, t.login)] : "Mit Twitch verbunden") : null);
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
    const year = /^y(\d{4})$/.exec(range);
    if (year) {
      const y = +year[1];
      const start = new Date(y, 0, 1);
      if (start > now) throw new Error(`Das Jahr ${y} hat noch nicht begonnen.`);
      const end = new Date(y + 1, 0, 1);
      return { start, end: end > now ? now : end };
    }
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
    const placed = state.tiers.reduce((n, t) => n + t.items.length, 0) + Object.keys(state.chat).length;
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
        chat: {},
      };
      render();
      if (res.clips.length < opts.count) toast(`Nur ${res.clips.length} Clips in diesem Zeitraum gefunden.`);
      else toast(`${res.clips.length} Clips geladen – viel Spaß beim Ranken!`);
      const url = new URL(location.href);
      url.search = new URLSearchParams({ range: opts.range, count: opts.count, ...(opts.range === "custom" ? { from: opts.from, to: opts.to } : {}) });
      history.replaceState(null, "", url);
    } catch (e) {
      toast(e.message || String(e), "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Laden →";
      renderAuth();
    }
  }

  // ---------- Rendering ----------
  const VIEW_TEXT = {
    mine: null,
    chat: "Die Chat-Tier-List wird nach jedem Voting automatisch befüllt. Sie lässt sich nicht von Hand verschieben – öffne einen Clip, um neu abstimmen zu lassen.",
    compare: "Links deine Wertung, rechts die des Chats. Die kleinen Marker zeigen, wo die jeweils andere Seite den Clip einsortiert hat.",
  };

  function tierChip(idx, who, extra = "") {
    const t = state.tiers[idx];
    if (!t) return null;
    return el("span", { class: "chip", style: `background:${t.color}`, title: `${who === "chat" ? "Chat" : "Streamer"}: ${t.label}${extra}` },
      who === "chat" ? "Chat " : "Du ", t.label);
  }

  function cardEl(id, opts = {}) {
    const c = state.clips[id];
    const chip = opts.chip || null;
    const r = state.chat[id];
    const dim = catFilter !== null && (c.game || "") !== catFilter;
    return el("div", { class: `card${chip ? " has-chip" : ""}${opts.match ? ` ${opts.match}` : ""}${dim ? " dim" : ""}`, "data-id": id, tabindex: 0, title: `#${c.rank} · ${c.title}\n${fmtNum(c.views)} Aufrufe · ${fmtDate(c.created)}${r ? `\nChat: ${r.n} Stimmen` : ""}` },
      el("img", { src: c.thumb, alt: "", loading: "lazy", draggable: "false" }),
      el("span", { class: "badge" }, `#${c.rank}`),
      el("span", { class: "views" }, opts.votes ? `${fmtNum(r.n)} Stimmen` : opts.date ? new Date(c.created).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" }) : fmtNum(c.views)),
      el("span", { class: "title" }, c.title),
      chip,
    );
  }

  const chatChip = (id) => { const i = chatTierOf(id); return i < 0 ? null : tierChip(i, "chat", ` (${state.chat[id].n} Stimmen)`); };
  const mineChip = (id) => { const i = tierOf(id); return i < 0 ? null : tierChip(i, "mine"); };
  const matchClass = (id) => {
    const a = tierOf(id), b = chatTierOf(id);
    if (a < 0 || b < 0) return "";
    return a === b ? "match" : Math.abs(a - b) >= 2 ? "clash" : "";
  };

  function chatItems(t) {
    return Object.keys(state.chat)
      .filter((id) => state.clips[id] && state.chat[id].tierId === t.id)
      .sort((a, b) => state.chat[a].avg - state.chat[b].avg || state.chat[b].n - state.chat[a].n || state.clips[a].rank - state.clips[b].rank);
  }

  function tierLabel(t, i, editable) {
    return el("div", {
      class: `tier-label${t.label.length > 3 ? " long" : ""}`, style: `background:${t.color}`,
      title: editable ? "Klicken zum Bearbeiten" : t.label, onclick: editable ? () => openTierDialog(i) : null,
    }, t.label);
  }

  function renderTiers() {
    const root = $("#tierlist");
    const view = prefs.view;
    root.className = `tierlist view-${view}`;
    const rows = state.tiers.map((t, i) => {
      if (view === "chat") {
        return el("div", { class: "tier", "data-tier": t.id },
          tierLabel(t, i, true),
          el("div", { class: "zone" }, chatItems(t).map((id) => cardEl(id, { chip: mineChip(id), votes: true, match: matchClass(id) }))),
          el("button", { class: "tier-gear", title: "Tier bearbeiten", onclick: () => openTierDialog(i) }, "⋮"));
      }
      if (view === "compare") {
        return el("div", { class: "tier compare", "data-tier": t.id },
          tierLabel(t, i, false),
          el("div", { class: "zone mine" }, t.items.filter((id) => state.clips[id]).map((id) => cardEl(id, { chip: chatChip(id), match: matchClass(id) }))),
          el("div", { class: "zone chat" }, chatItems(t).map((id) => cardEl(id, { chip: mineChip(id), match: matchClass(id) }))));
      }
      return el("div", { class: "tier", "data-tier": t.id },
        tierLabel(t, i, true),
        el("div", { class: "dropzone", "data-zone": t.id }, t.items.filter((id) => state.clips[id]).map((id) => cardEl(id, { chip: chatChip(id) }))),
        el("button", { class: "tier-gear", title: "Tier bearbeiten", "aria-label": `Tier ${t.label} bearbeiten`, onclick: () => openTierDialog(i) }, "⋮"));
    });
    if (view === "compare") {
      const who = (readJSON(TOKEN_KEY) || {}).login;
      rows.unshift(el("div", { class: "tier compare compare-head" },
        el("div", {}),
        el("div", {}, who ? who : "Streamer"),
        el("div", {}, "Chat")));
    }
    fill(root, ...rows);
    const banner = $("#viewBanner");
    banner.hidden = !VIEW_TEXT[view] || !Object.keys(state.clips).length;
    banner.textContent = VIEW_TEXT[view] || "";
    $$("#viewTabs button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  }

  function renderPool() {
    const total = Object.keys(state.clips).length;
    const has = total > 0;
    const view = prefs.view;
    const pool = $("#pool");
    const isChat = view === "chat";
    const ids = sortIds(isChat ? Object.keys(state.clips).filter((id) => !state.chat[id]) : state.pool.filter((id) => state.clips[id]));
    const zoneCls = isChat ? "zone" : "dropzone";
    const byDate = prefs.poolSort !== "views";
    const mk = (id) => cardEl(id, { chip: isChat ? mineChip(id) : chatChip(id), date: byDate });
    $("#poolTitle").textContent = isChat ? "Noch ohne Chat-Voting" : "Nicht eingeordnet";
    $("#poolHint").textContent = isChat ? "Klicken zum Anschauen & Abstimmen lassen" : "Klicken zum Anschauen · Ziehen zum Einordnen";
    $$("#sortSeg button").forEach((b) => b.classList.toggle("active", b.dataset.sort === prefs.poolSort));
    if (!byDate) {
      pool.className = `${zoneCls} pool`;
      fill(pool, ids.map(mk));
    } else {
      // Nach Monat gruppiert
      pool.className = `${zoneCls} pool grouped`;
      const groups = [];
      for (const id of ids) {
        const key = monthKey(state.clips[id].created);
        if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, label: monthLabel(state.clips[id].created), ids: [] });
        groups[groups.length - 1].ids.push(id);
      }
      fill(pool, groups.map((g) => {
        const views = g.ids.reduce((n, id) => n + state.clips[id].views, 0);
        return el("div", { class: "month" },
          el("div", { class: "month-head" },
            el("span", { class: "month-name" }, g.label),
            el("span", { class: "muted small" }, `${g.ids.length} ${g.ids.length === 1 ? "Clip" : "Clips"} · ${fmtNum(views)} Aufrufe`)),
          el("div", { class: `${zoneCls} month-zone` }, g.ids.map(mk)));
      }));
    }
    $("#poolCount").textContent = has ? ids.length : "";
    $("#poolPanel").hidden = has && view === "compare";
    $("#emptyState").hidden = has;
    pool.hidden = !has;
    $("#toolbar").hidden = !has;

    const done = total - state.pool.length;
    const chatDone = Object.keys(state.chat).filter((id) => state.clips[id]).length;
    $("#progressFill").style.width = has ? `${(done / total) * 100}%` : "0";
    $("#progressText").textContent = `${done}/${total}`;
    $("#progressFillChat").style.width = has ? `${(chatDone / total) * 100}%` : "0";
    $("#progressTextChat").textContent = `${chatDone}/${total}`;
    $("#watchBtn").disabled = !nextTodo(null);
  }

  function renderCompare() {
    const panel = $("#comparePanel");
    const show = prefs.view === "compare" && Object.keys(state.clips).length > 0;
    panel.hidden = !show;
    if (!show) return;
    const both = allIdsByRank().filter((id) => tierOf(id) >= 0 && chatTierOf(id) >= 0);
    if (!both.length) {
      fill(panel, el("p", { class: "muted" }, "Sobald Clips von dir und vom Chat bewertet sind, erscheint hier der Vergleich."));
      return;
    }
    const diffs = both.map((id) => ({ id, mine: tierOf(id), chat: chatTierOf(id), d: chatTierOf(id) - tierOf(id) }));
    const same = diffs.filter((x) => x.d === 0).length;
    const meanAbs = diffs.reduce((s, x) => s + Math.abs(x.d), 0) / diffs.length;
    const meanSigned = diffs.reduce((s, x) => s + x.d, 0) / diffs.length;
    const fmt1 = (v) => v.toLocaleString("de-DE", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
    const tone = Math.abs(meanSigned) < 0.25 ? "Ihr seid euch im Schnitt ziemlich einig."
      : meanSigned > 0 ? `Der Chat ist strenger als du – im Schnitt ${fmt1(meanSigned)} Tiers schlechter.`
      : `Der Chat ist großzügiger als du – im Schnitt ${fmt1(-meanSigned)} Tiers besser.`;
    const totalVotes = Object.values(state.chat).reduce((s, r) => s + r.n, 0);

    const worst = diffs.filter((x) => x.d !== 0).sort((a, b) => Math.abs(b.d) - Math.abs(a.d) || state.clips[a.id].rank - state.clips[b.id].rank).slice(0, 8);
    const pill = (idx) => { const t = state.tiers[idx]; return el("span", { class: "tpill", style: `background:${t.color}` }, t.label); };

    fill(panel, 
      el("div", { class: "stat-grid" },
        el("div", { class: "stat" }, el("b", {}, `${Math.round((same / both.length) * 100)} %`), el("span", {}, `Übereinstimmung (${same} von ${both.length})`)),
        el("div", { class: "stat" }, el("b", {}, fmt1(meanAbs)), el("span", {}, "Tiers Abweichung im Schnitt")),
        el("div", { class: "stat" }, el("b", {}, fmtNum(totalVotes)), el("span", {}, "Chat-Stimmen insgesamt")),
        el("div", { class: "stat wide" }, el("span", {}, tone)),
      ),
      worst.length ? el("h3", { class: "sub-h" }, "Größte Meinungsverschiedenheiten") : el("p", { class: "muted" }, "Bei allen gemeinsam bewerteten Clips seid ihr euch einig!"),
      worst.length ? el("div", { class: "clash-list" }, worst.map((x) => {
        const c = state.clips[x.id];
        return el("button", { class: "clash-row", onclick: () => openViewer(x.id) },
          el("img", { src: c.thumb, alt: "" }),
          el("span", { class: "clash-title" }, el("span", { class: "muted" }, `#${c.rank} `), c.title),
          el("span", { class: "clash-tiers" }, "Du ", pill(x.mine), " vs. Chat ", pill(x.chat)),
          el("span", { class: `clash-d ${x.d > 0 ? "worse" : "better"}` }, `Chat ${Math.abs(x.d)} ${Math.abs(x.d) === 1 ? "Tier" : "Tiers"} ${x.d > 0 ? "schlechter" : "besser"}`));
      })) : null,
    );
  }

  function renderMeta() {
    const m = state.meta, line = $("#metaLine");
    if (!m) {
      line.textContent = "";
      $("#heroKicker").textContent = "Twitch-Clips ranken";
      fill($("#heroTitle"), "Clip Tier List");
      return;
    }
    const period = m.range === "custom" || !RANGE_LABELS[m.range]
      ? `${fmtDate(m.start)} – ${fmtDate(new Date(new Date(m.end) - 1))}`
      : RANGE_LABELS[m.range];
    $("#heroKicker").textContent = m.range === "custom" ? period : `Zeitraum: ${period}`;
    fill($("#heroTitle"), `Top ${m.found} `, el("span", { class: "outline" }, m.channel));
    fill(line, "Top ", el("b", {}, String(m.found)), " Clips von ",
      el("a", { href: `https://www.twitch.tv/${m.login}/clips`, target: "_blank", rel: "noopener" }, m.channel),
      ` · Zeitraum: ${period} · geladen am ${fmtDate(m.fetchedAt)}`);
  }

  // ---------- Kategorien-Ranking ----------
  let catFilter = null; // null = kein Filter, "" = ohne Kategorie, sonst Kategoriename
  let catShowAll = false;
  const CAT_TOP = 6;

  function categoryStats() {
    const map = new Map();
    for (const c of Object.values(state.clips)) {
      const key = c.game || "";
      if (!map.has(key)) map.set(key, { name: key, clips: 0, views: 0, top: null, mine: [], chat: [] });
      const g = map.get(key);
      g.clips++;
      g.views += c.views;
      if (!g.top || c.rank < g.top.rank) g.top = c;
      const mi = tierOf(c.id), ci = chatTierOf(c.id);
      if (mi >= 0) g.mine.push(mi);
      if (ci >= 0) g.chat.push(ci);
    }
    const list = [...map.values()];
    const by = prefs.catSort === "views" ? (a, b) => b.views - a.views || b.clips - a.clips : (a, b) => b.clips - a.clips || b.views - a.views;
    return list.sort(by);
  }

  function avgTierLabel(arr) {
    if (!arr.length) return null;
    const v = arr.reduce((s, x) => s + x, 0) / arr.length;
    const t = state.tiers[Math.max(0, Math.min(state.tiers.length - 1, Math.ceil(v - 0.5)))];
    return t ? { label: t.label, color: t.color, n: arr.length } : null;
  }

  function renderCategories() {
    const panel = $("#catPanel");
    const total = Object.keys(state.clips).length;
    panel.hidden = !total;
    if (!total) return;
    const cats = categoryStats();
    const totalViews = cats.reduce((s, g) => s + g.views, 0);
    const metric = prefs.catSort === "views" ? (g) => g.views : (g) => g.clips;
    const max = Math.max(1, ...cats.map(metric));
    const shown = catShowAll ? cats : cats.slice(0, CAT_TOP);
    if (catFilter !== null && !cats.some((g) => g.name === catFilter)) catFilter = null;

    $("#catCount").textContent = `${cats.length} ${cats.length === 1 ? "Kategorie" : "Kategorien"}`;
    $("#catToggle").setAttribute("aria-expanded", String(prefs.catOpen));
    panel.classList.toggle("closed", !prefs.catOpen);
    $$("[data-catsort]").forEach((b) => b.classList.toggle("active", b.dataset.catsort === prefs.catSort));

    const note = $("#catFilterNote");
    note.hidden = catFilter === null;
    if (catFilter !== null) fill(note, "Hervorgehoben: ", el("b", {}, catFilter || "Ohne Kategorie"), " ",
      el("button", { type: "button", class: "btn small-btn", onclick: () => setCatFilter(null) }, "Aufheben"));

    fill($("#catList"), shown.map((g, i) => {
      const mine = avgTierLabel(g.mine), chat = avgTierLabel(g.chat);
      const share = prefs.catSort === "views" ? (g.views / totalViews) * 100 : (g.clips / total) * 100;
      const active = catFilter === g.name;
      return el("li", {},
        el("button", {
          type: "button", class: `cat-row${active ? " active" : ""}`, "aria-pressed": String(active),
          title: `${g.name || "Ohne Kategorie"} – klicken, um diese Clips hervorzuheben`,
          onclick: () => setCatFilter(active ? null : g.name),
        },
          el("span", { class: "cat-rank" }, String(i + 1)),
          el("span", { class: "cat-name" }, g.name || "Ohne Kategorie"),
          el("span", { class: "cat-bar", "aria-hidden": "true" }, el("span", { style: `width:${(metric(g) / max) * 100}%` })),
          el("span", { class: "cat-num" }, el("b", {}, String(g.clips)), g.clips === 1 ? " Clip" : " Clips"),
          el("span", { class: "cat-num" }, el("b", {}, fmtNum(g.views)), " Aufrufe"),
          el("span", { class: "cat-share" }, `${share.toLocaleString("de-DE", { maximumFractionDigits: share < 10 ? 1 : 0 })} %`),
          el("span", { class: "cat-tiers" },
            mine ? el("span", { class: "tpill", style: `background:${mine.color}`, title: `Dein Ø aus ${mine.n} Clips` }, `Du ${mine.label}`) : null,
            chat ? el("span", { class: "tpill", style: `background:${chat.color}`, title: `Chat-Ø aus ${chat.n} Clips` }, `Chat ${chat.label}`) : null),
          el("span", { class: "cat-top" }, el("span", { class: "muted" }, "Top: "), `#${g.top.rank} ${g.top.title}`),
        ));
    }));
    const more = $("#catMore");
    more.hidden = cats.length <= CAT_TOP;
    more.textContent = catShowAll ? "Weniger anzeigen" : `Alle ${cats.length} Kategorien anzeigen`;
  }

  function setCatFilter(name) {
    catFilter = name;
    render();
  }

  function render() {
    renderCategories();
    renderTiers();
    renderPool();
    renderCompare();
    renderMeta();
    save();
    if (viewer.open && currentId) renderViewerTiers();
  }

  // ---------- Drag & Drop (Pointer-Events: Maus, Touch, Stift) ----------
  let drag = null;

  document.addEventListener("pointerdown", (e) => {
    const card = e.target.closest(".card:not(.ghost)");
    if (!card || e.button !== 0) return;
    if (e.pointerType === "mouse") e.preventDefault();
    const r = card.getBoundingClientRect();
    const draggable = !!card.closest(".dropzone");
    drag = { card, id: card.dataset.id, sx: e.clientX, sy: e.clientY, ox: e.clientX - r.left, oy: e.clientY - r.top, w: r.width, h: r.height, started: false, draggable };
  });

  document.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.started) {
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
      if (!drag.draggable) { drag = null; return; }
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
    const before = $$(":scope > .card:not(.dragging)", zone).find((c) => {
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
    fill($("#vInfo"), 
      el("span", {}, el("b", {}, fmtNum(c.views)), " Aufrufe"),
      el("span", {}, `⏱ ${fmtDur(c.duration)}`),
      c.game ? el("span", {}, c.game) : null,
      el("span", {}, `geclippt von ${c.creator}`),
      el("span", {}, fmtDate(c.created)),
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
    if (prefs.voteAutoStart && !vote && !state.chat[id] && chat.connected) setTimeout(() => { if (currentId === id && !vote) startVote(); }, 400);
  }

  const blindActive = () => !!(vote && vote.clipId === currentId && !vote.done && prefs.voteBlind);

  function renderViewerTiers() {
    if (!currentId) return;
    const blind = blindActive();
    const cur = blind ? -2 : tierOf(currentId);
    fill($("#vTiers"), 
      ...state.tiers.map((t, i) => el("button", {
        class: `tier-btn${cur === i ? " current" : ""}`, style: `background:${t.color}`, title: `In ${t.label} einordnen${i < 9 ? ` (Taste ${i + 1})` : ""}`,
        onclick: () => assign(currentId, i),
      }, t.label, i < 9 ? el("small", {}, String(i + 1)) : null)),
      el("button", { class: `tier-btn pool-btn${cur === -1 ? " current" : ""}`, title: "Zurück in den Pool (Taste 0)", onclick: () => assign(currentId, -1) }, "Pool", el("small", {}, "0")),
      blind ? el("span", { class: "blind-note" }, vote.streamerPick != null ? "Deine Wahl ist gespeichert – wird nach dem Voting aufgedeckt" : "Blind-Wertung: deine Wahl bleibt bis zum Ende verdeckt") : null,
    );

    const r = state.chat[currentId];
    const ci = chatTierOf(currentId);
    const box = $("#vChat");
    if (!r || ci < 0) {
      fill(box, el("span", { class: "muted" }, vote && vote.clipId === currentId && !vote.done ? "Voting läuft …" : "Noch kein Chat-Voting für diesen Clip"));
      return;
    }
    const t = state.tiers[ci];
    const mine = tierOf(currentId);
    fill(box, 
      el("span", { class: "tier-btn static", style: `background:${t.color}` }, t.label),
      el("span", { class: "muted small" }, `${fmtNum(r.n)} ${r.n === 1 ? "Stimme" : "Stimmen"} · ${r.mode === "avg" ? "Durchschnitt" : "Median"}`),
      !blindActive() && mine >= 0 ? el("span", { class: `verdict ${mine === ci ? "ok" : ""}` }, verdictText(mine, ci)) : null,
      mine !== ci && !blindActive() ? el("button", { class: "btn ghost small-btn", onclick: () => { placeStreamer(currentId, ci); toast(`Chat-Wertung ${t.label} in deine Liste übernommen.`); } }, "In meine Liste übernehmen") : null,
      el("button", { class: "btn ghost small-btn", title: "Chat-Wertung für diesen Clip löschen", onclick: () => { delete state.chat[currentId]; render(); } }, "✕"),
    );
  }

  function verdictText(mine, chatIdx) {
    const d = chatIdx - mine;
    if (d === 0) return "Einig!";
    const n = Math.abs(d);
    return `Chat sieht's ${n} ${n === 1 ? "Tier" : "Tiers"} ${d > 0 ? "schlechter" : "besser"}`;
  }

  // Nur die Streamer-Liste verändern (ohne Weiterblättern)
  function placeStreamer(id, tierIndex) {
    detach(id);
    if (tierIndex < 0) insertIntoPoolByRank(id);
    else state.tiers[tierIndex].items.push(id);
    render();
  }

  // Einordnen durch den Streamer (Knopf, Taste)
  function assign(id, tierIndex) {
    if (!id) return;
    const running = vote && vote.clipId === id && !vote.done;
    if (running && prefs.voteBlind) {
      vote.streamerPick = tierIndex >= 0 ? tierIndex : null; // verdeckt merken
      renderViewerTiers();
      return;
    }
    const wasUnranked = tierOf(id) === -1;
    placeStreamer(id, tierIndex);
    if (tierIndex >= 0 && prefs.autoAdvance && !running && !(vote && vote.clipId === id && vote.done)) advanceFrom(id);
    else if (tierIndex >= 0 && prefs.autoAdvance && vote && vote.clipId === id && vote.done) scheduleAdvance(1200);
    else if (tierIndex >= 0 && wasUnranked && !running) toast(`In ${state.tiers[tierIndex].label} eingeordnet.`);
  }

  // Ein Clip ist "offen", wenn du ihn noch nicht eingeordnet hast – oder (bei Auto-Voting) der Chat noch nicht abgestimmt hat
  const isTodo = (id) => tierOf(id) === -1 || (prefs.voteAutoStart && !state.chat[id]);
  function nextTodo(afterId) {
    // Reihenfolge folgt der gewählten Sortierung (Aufrufe oder Datum)
    const order = sortedIds();
    const pos = afterId ? order.indexOf(afterId) : -1;
    const rotated = [...order.slice(pos + 1), ...order.slice(0, pos + 1)];
    return rotated.find((x) => x !== afterId && isTodo(x)) || null;
  }
  function advanceFrom(id) {
    const next = nextTodo(id);
    if (next) openViewer(next);
    else { closeViewer(); toast("Alle Clips sind bewertet!"); }
  }

  function step(dir) {
    const ids = sortedIds();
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
  document.addEventListener("keydown", (e) => {
    if (!viewer.open || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.matches && e.target.matches("input, textarea, select")) return;
    if ($("#tierDialog").open || $("#settingsDialog").open) return;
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
    $("#chatToggle").classList.toggle("active", prefs.chatEnabled);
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
  let vote = null; // { clipId, endsAt, votes: Map(user → tierIndex), done, result, streamerPick, advanceTimer }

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
    return state.tiers[idx].label;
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
    vote = { clipId: currentId, endsAt: Date.now() + secs * 1000, votes: new Map(), done: false, streamerPick: null };
    vote.timer = setInterval(tickVote, 200);
    renderVote();
    renderViewerTiers();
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
    const id = vote.clipId;

    // 1) Chat-Ergebnis automatisch in die Chat-Tier-List
    if (vote.result) saveChatResult(id, vote);
    // 2) Verdeckte Streamer-Wahl aufdecken
    if (vote.streamerPick != null) { placeStreamer(id, vote.streamerPick); vote.revealed = true; }
    render();
    renderVote();

    const r = vote.result;
    if (!r) { announce("Voting beendet – keine Stimmen abgegeben."); return; }
    const t = state.tiers[r.index];
    const mine = tierOf(id);
    let msg = `Chat sagt: ${t.label}-Tier! (${prefs.voteMode === "avg" ? "Durchschnitt" : "Median"} aus ${r.n} ${r.n === 1 ? "Stimme" : "Stimmen"})`;
    if (mine >= 0) msg += ` · Streamer: ${state.tiers[mine].label}${mine === r.index ? " – Einig! ✅" : ""}`;
    announce(msg);
    if (prefs.autoAdvance && mine >= 0) scheduleAdvance(4000);
  }

  function saveChatResult(id, v) {
    const counts = {};
    v.votes.forEach((i) => { const tid = state.tiers[i] && state.tiers[i].id; if (tid) counts[tid] = (counts[tid] || 0) + 1; });
    state.chat[id] = {
      tierId: state.tiers[v.result.index].id, n: v.result.n, avg: v.result.avg, med: v.result.med,
      mode: prefs.voteMode, counts, at: new Date().toISOString(),
    };
  }

  function scheduleAdvance(ms) {
    if (!vote) return;
    clearTimeout(vote.advanceTimer);
    const v = vote;
    v.advanceTimer = setTimeout(() => { if (vote === v && currentId === v.clipId) advanceFrom(v.clipId); }, ms);
    renderVote();
  }

  function cancelVote(silent) {
    if (!vote) return;
    clearInterval(vote.timer);
    clearTimeout(vote.advanceTimer);
    const v = vote;
    vote = null;
    // Eine verdeckte Streamer-Wahl geht beim Abbrechen nicht verloren
    if (!v.done && v.streamerPick != null) placeStreamer(v.clipId, v.streamerPick);
    renderVote();
    if (currentId) renderViewerTiers();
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
    startBtn.textContent = vote && vote.done ? "Nochmal abstimmen" : "Chat abstimmen lassen";
    startBtn.title = chat.connected ? "Chat abstimmen lassen (Taste V)" : "Zuerst den Chat verbinden";
    if (!active) return;

    renderVoteTimer();
    fill($("#voteHint"), 
      vote.done ? "Abstimmung beendet." : "Chat, stimmt ab! Schreibt ",
      ...(vote.done ? [] : voteTokens().flatMap((t, i, a) => [el("b", {}, t), i < a.length - 1 ? " " : ""])),
    );

    const counts = state.tiers.map(() => 0);
    vote.votes.forEach((i) => { if (counts[i] != null) counts[i]++; });
    const max = Math.max(1, ...counts);
    const live = computeResult(vote.votes);
    const winner = vote.done && vote.result ? vote.result.index : -1;
    fill($("#voteBars"), ...state.tiers.map((t, i) =>
      el("div", { class: `vote-col${i === winner ? " winner" : ""}` },
        el("div", { class: "count" }, String(counts[i])),
        el("div", { class: "bar-area" }, el("div", { class: "bar", style: `height:${(counts[i] / max) * 100}%;background:${t.color}` })),
        el("div", { class: "lbl", style: `background:${t.color}`, title: t.label }, t.label),
      )));

    const fmt = (v) => v.toLocaleString("de-DE", { maximumFractionDigits: 2 });
    const tierAt = (v) => state.tiers[Math.max(0, Math.min(state.tiers.length - 1, Math.ceil(v - 0.5)))].label;
    const stats = $("#voteStats");
    if (!live) fill(stats, el("b", {}, "0"), " Stimmen bisher");
    else {
      const modeName = prefs.voteMode === "avg" ? "Durchschnitt" : "Median";
      fill(stats, 
        el("b", {}, String(live.n)), live.n === 1 ? " Stimme · " : " Stimmen · ",
        `Median: ${tierAt(live.med)} (${fmt(live.med + 1)}) · Ø ${tierAt(live.avg)} (${fmt(live.avg + 1)})`,
      );
    }

    // Aufdecken: Streamer vs. Chat
    const reveal = $("#voteReveal") || (() => { const n = el("div", { id: "voteReveal", class: "vote-reveal" }); $("#voteBars").after(n); return n; })();
    reveal.hidden = !vote.done;
    if (vote.done) {
      const mine = tierOf(vote.clipId);
      const res = vote.result;
      const big = (idx, who) => idx >= 0 && state.tiers[idx]
        ? el("div", { class: "rv-side" }, el("span", { class: "rv-who" }, who), el("span", { class: "rv-tier", style: `background:${state.tiers[idx].color}` }, state.tiers[idx].label))
        : el("div", { class: "rv-side" }, el("span", { class: "rv-who" }, who), el("span", { class: "rv-tier empty" }, "?"));
      fill(reveal, 
        big(mine, "Streamer"),
        el("div", { class: "rv-mid" }, res && mine >= 0 ? verdictText(mine, res.index) : res ? "Drück 1–9 für deine Wertung" : "Keine Stimmen"),
        big(res ? res.index : -1, `Chat · ${prefs.voteMode === "avg" ? "Ø" : "Median"}`),
      );
    }

    const acts = [];
    if (!vote.done) {
      acts.push(el("button", { class: "btn", onclick: finishVote }, "⏹ Jetzt beenden"));
      acts.push(el("button", { class: "btn ghost", onclick: () => cancelVote(false) }, "Abbrechen"));
    } else {
      if (vote.advanceTimer) {
        acts.push(el("button", { class: "btn primary", onclick: () => advanceFrom(vote.clipId) }, "Gleich geht's weiter … ›"));
        acts.push(el("button", { class: "btn ghost", onclick: () => { clearTimeout(vote.advanceTimer); vote.advanceTimer = null; renderVote(); } }, "Hierbleiben"));
      } else {
        acts.push(el("button", { class: "btn primary", onclick: () => advanceFrom(vote.clipId) }, "Nächster Clip ›"));
        acts.push(el("button", { class: "btn ghost", onclick: () => cancelVote(true) }, "Schließen"));
      }
    }
    fill($("#voteActions"), ...acts);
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
  $("#voteBlind").checked = prefs.voteBlind;
  $("#voteAutoStart").checked = prefs.voteAutoStart;
  $("#voteNumbers").checked = prefs.voteNumbers;
  $("#voteAnnounce").checked = prefs.voteAnnounce;
  $("#voteSeconds").addEventListener("change", (e) => { prefs.voteSeconds = Math.max(5, Math.min(600, Math.round(+e.target.value) || 30)); e.target.value = prefs.voteSeconds; savePrefs(); });
  $("#voteMode").addEventListener("change", (e) => {
    prefs.voteMode = e.target.value; savePrefs();
    if (vote && vote.done) {
      vote.result = computeResult(vote.votes);
      if (vote.result) { saveChatResult(vote.clipId, vote); render(); }
    }
    renderVote();
  });
  for (const [id, key] of [["voteBlind", "voteBlind"], ["voteAutoStart", "voteAutoStart"], ["voteNumbers", "voteNumbers"]]) {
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
    fill($("#swatches"), 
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
      Object.keys(state.chat).forEach((id) => { if (state.chat[id].tierId === T[i].id) delete state.chat[id]; });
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
    const first = nextTodo(null);
    if (first) openViewer(first);
  };
  $$("#viewTabs button").forEach((b) => (b.onclick = () => { prefs.view = b.dataset.view; savePrefs(); render(); }));
  function applySize() {
    document.documentElement.style.setProperty("--card-w", `${prefs.cardSize}px`);
    document.body.classList.toggle("compact", prefs.cardSize < 120);
    $("#sizeRange").value = prefs.cardSize;
  }
  $("#sizeRange").addEventListener("input", (e) => { prefs.cardSize = +e.target.value; applySize(); savePrefs(); });

  const closeMenu = () => $$(".menu").forEach((m) => m.removeAttribute("open"));
  document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) closeMenu(); });

  $("#resetBtn").onclick = () => {
    closeMenu();
    if (!confirm("Deine Wertung zurücksetzen und alle Clips zurück in den Pool legen? (Die Chat-Wertung bleibt.)")) return;
    state.tiers.forEach((t) => (t.items = []));
    state.pool = allIdsByRank();
    render();
  };
  $("#resetChatBtn").onclick = () => {
    closeMenu();
    if (!confirm("Alle Chat-Wertungen löschen? (Deine Wertung bleibt.)")) return;
    state.chat = {};
    render();
  };
  $$("#sortSeg button").forEach((b) => (b.onclick = () => { prefs.poolSort = b.dataset.sort; savePrefs(); render(); }));
  $$("[data-catsort]").forEach((b) => (b.onclick = () => { prefs.catSort = b.dataset.catsort; savePrefs(); render(); }));
  $("#catToggle").onclick = () => { prefs.catOpen = !prefs.catOpen; savePrefs(); renderCategories(); };
  $("#catMore").onclick = () => { catShowAll = !catShowAll; renderCategories(); };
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
    lines.push("MEINE WERTUNG", "");
    state.tiers.forEach((t) => {
      lines.push(`${t.label}:`);
      t.items.forEach((id) => {
        const c = state.clips[id], ci = chatTierOf(id);
        lines.push(`  • ${c.title} (#${c.rank}, ${fmtNum(c.views)} Aufrufe${ci >= 0 ? `, Chat: ${state.tiers[ci].label}` : ""}) – ${c.url}`);
      });
      if (!t.items.length) lines.push("  –");
    });
    if (Object.keys(state.chat).length) {
      lines.push("", "CHAT-WERTUNG", "");
      state.tiers.forEach((t) => {
        const ids = chatItems(t);
        lines.push(`${t.label}:`);
        ids.forEach((id) => { const c = state.clips[id]; lines.push(`  • ${c.title} (#${c.rank}, ${state.chat[id].n} Stimmen) – ${c.url}`); });
        if (!ids.length) lines.push("  –");
      });
    }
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
      state = { meta: d.meta || null, clips: d.clips, tiers: d.tiers, pool: d.pool, chat: d.chat || {} };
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
      const canvas = await html2canvas(node, { useCORS: true, backgroundColor: getComputedStyle(document.documentElement).getPropertyValue("--surface").trim() || "#ffffff", scale: 2, ignoreElements: (x) => x.classList?.contains("tier-gear") });
      const a = el("a", { href: canvas.toDataURL("image/png"), download: `tierlist-${state.meta?.login || "clips"}.png` });
      a.click();
    } catch (err) {
      toast("Bild konnte nicht erstellt werden.", "error");
    } finally { node.classList.remove("exporting"); }
  };

  // ---------- Hell / Dunkel ----------
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    $("#themeBtn").title = t === "dark" ? "Zum hellen Modus wechseln" : "Zum dunklen Modus wechseln";
    $("#themeBtn").setAttribute("aria-label", $("#themeBtn").title);
  }
  const systemDark = window.matchMedia ? matchMedia("(prefers-color-scheme: dark)") : null;
  applyTheme(prefs.theme === "light" || prefs.theme === "dark" ? prefs.theme : systemDark && systemDark.matches ? "dark" : "light");
  if (systemDark) systemDark.addEventListener("change", (e) => { if (!prefs.theme) applyTheme(e.matches ? "dark" : "light"); });
  $("#themeBtn").onclick = () => {
    prefs.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    savePrefs();
    applyTheme(prefs.theme);
  };

  $("#loginBtn").onclick = login;
  $("#logoutBtn").onclick = () => logout(false);
  $("#settingsBtn").onclick = openSettings;

  // ---------- Start ----------
  handleOAuthRedirect();
  renderAuth();
  applySize();
  // Das Kanal-Feld bleibt beim Öffnen leer – nur Zeitraum und Anzahl werden übernommen
  if (state.meta) fillForm({ range: state.meta.range, count: state.meta.count });
  const urlOpts = Object.fromEntries(new URLSearchParams(location.search));
  delete urlOpts.channel;
  fillForm(urlOpts);
  $("#channelInput").value = "";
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
