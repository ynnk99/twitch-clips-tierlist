/* Twitch-Chat (nur lesen) mit Twitch-, 7TV-, BTTV- und FFZ-Emotes.
 * Verbindet sich anonym über Twitchs IRC-WebSocket – dafür ist kein Login nötig.
 * Badges werden geladen, wenn ein Twitch-Login vorhanden ist.
 */
(() => {
  "use strict";

  const MAX_MESSAGES = 250;
  const NAME_COLORS = ["#FF4A4A", "#5B99FF", "#3BD16F", "#B22222", "#FF7F50", "#9ACD32", "#FF4500", "#2E8B57", "#DAA520", "#D2691E", "#5F9EA0", "#1E90FF", "#FF69B4", "#8A2BE2", "#00FF7F"];

  const unescapeTag = (v = "") => v.replace(/\\(.)/g, (_, c) => ({ s: " ", ":": ";", "\\": "\\", r: "\r", n: "\n" })[c] ?? c);

  function parseIRC(line) {
    const tags = {};
    let prefix = "";
    if (line[0] === "@") {
      const sp = line.indexOf(" ");
      for (const kv of line.slice(1, sp).split(";")) {
        const eq = kv.indexOf("=");
        if (eq < 0) tags[kv] = "";
        else tags[kv.slice(0, eq)] = unescapeTag(kv.slice(eq + 1));
      }
      line = line.slice(sp + 1);
    }
    if (line[0] === ":") {
      const sp = line.indexOf(" ");
      prefix = line.slice(1, sp);
      line = line.slice(sp + 1);
    }
    let trailing = null;
    const ti = line.indexOf(" :");
    if (ti >= 0) { trailing = line.slice(ti + 2); line = line.slice(0, ti); }
    const params = line.split(" ").filter(Boolean);
    const command = params.shift();
    if (trailing !== null) params.push(trailing);
    return { tags, prefix, command, params };
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function nameColor(name) {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return NAME_COLORS[h % NAME_COLORS.length];
  }

  async function getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return r.json();
  }

  // ---------- Emote-Anbieter ----------
  const sevenTvEmote = (e) => {
    const host = e.data && e.data.host;
    if (!host) return null;
    const base = `https:${host.url}`;
    // Flag 1 = zero-width (im Emote-Set), Flag 256 = zero-width (am Emote selbst)
    const zw = ((e.flags || 0) & 1) === 1 || (((e.data && e.data.flags) || 0) & 256) === 256;
    return [e.name, { url: `${base}/1x.webp`, url2: `${base}/2x.webp`, zw, provider: "7TV" }];
  };
  const bttvEmote = (e) => [e.code, {
    url: `https://cdn.betterttv.net/emote/${e.id}/1x`, url2: `https://cdn.betterttv.net/emote/${e.id}/2x`,
    zw: ["cvHazmat", "cvMask", "IceCold", "SoSnowy", "TopHat", "SantaHat", "ReinDeer", "CandyCane"].includes(e.code), provider: "BTTV",
  }];
  const ffzEmote = (e) => [e.code, { url: e.images["1x"], url2: e.images["2x"] || e.images["1x"], zw: false, provider: "FFZ" }];

  const PROVIDERS = {
    global: [
      ["FFZ", () => getJSON("https://api.betterttv.net/3/cached/frankerfacez/emotes/global").then((d) => d.map(ffzEmote))],
      ["BTTV", () => getJSON("https://api.betterttv.net/3/cached/emotes/global").then((d) => d.map(bttvEmote))],
      ["7TV", () => getJSON("https://7tv.io/v3/emote-sets/global").then((d) => (d.emotes || []).map(sevenTvEmote))],
    ],
    channel: [
      ["FFZ", (id) => getJSON(`https://api.betterttv.net/3/cached/frankerfacez/users/twitch/${id}`).then((d) => d.map(ffzEmote))],
      ["BTTV", (id) => getJSON(`https://api.betterttv.net/3/cached/users/twitch/${id}`).then((d) => [...(d.channelEmotes || []), ...(d.sharedEmotes || [])].map(bttvEmote))],
      ["7TV", (id) => getJSON(`https://7tv.io/v3/users/twitch/${id}`).then((d) => ((d.emote_set && d.emote_set.emotes) || []).map(sevenTvEmote))],
    ],
  };

  class TwitchChat {
    /**
     * @param {object} o
     * @param {HTMLElement} o.list        Container für Nachrichten
     * @param {HTMLElement} o.moreBtn     "Neue Nachrichten"-Knopf
     * @param {(s:string, text:string)=>void} o.onStatus
     * @param {(m:object)=>string|null} o.onMessage  Rückgabe: Text für ein kleines Tag an der Nachricht (z. B. Vote)
     * @param {(path:string, params:object)=>Promise<any>} [o.helix]  Für Badges (optional)
     */
    constructor(o) {
      Object.assign(this, o);
      this.channel = "";
      this.roomId = null;
      this.ws = null;
      this.connected = false;
      this.retry = 0;
      this.globalEmotes = [];   // Array von [name, emote] in Ladereihenfolge
      this.channelEmotes = [];
      this.emotes = new Map();
      this.badges = { global: {}, channel: {} };
      this.emoteInfo = {};
      this.globalLoaded = this.loadGlobal();

      this.list.addEventListener("scroll", () => {
        if (this.atBottom()) this.moreBtn.hidden = true;
      });
      this.moreBtn.addEventListener("click", () => this.scrollToBottom());
    }

    // ----- Verbindung -----
    connect(channel) {
      channel = (channel || "").trim().replace(/^#/, "").toLowerCase();
      if (!/^[a-z0-9_]{2,25}$/.test(channel)) { this.setStatus("off", "Kein Kanal"); return; }
      this.disconnect(true);
      this.channel = channel;
      this.roomId = null;
      this.channelEmotes = [];
      this.badges.channel = {};
      this.rebuildEmotes();
      this.list.replaceChildren();
      this.notice(`Verbinde mit #${channel} …`);
      this.open();
    }

    disconnect(silent) {
      clearTimeout(this.retryTimer);
      if (this.ws) {
        this.ws.onclose = null;
        try { this.ws.close(); } catch {}
        this.ws = null;
      }
      this.connected = false;
      if (!silent) { this.setStatus("off", "Getrennt"); this.channel = ""; }
    }

    open() {
      this.setStatus("connecting", "Verbinde …");
      const ws = new WebSocket("wss://irc-ws.chat.twitch.tv:443");
      this.ws = ws;
      ws.onopen = () => {
        ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
        ws.send("PASS SCHMOOPIIE");
        ws.send(`NICK justinfan${Math.floor(10000 + Math.random() * 80000)}`);
        ws.send(`JOIN #${this.channel}`);
      };
      ws.onmessage = (ev) => ev.data.split("\r\n").forEach((l) => l && this.handle(parseIRC(l)));
      ws.onclose = () => {
        this.connected = false;
        this.setStatus("connecting", "Verbindung verloren – verbinde neu …");
        const delay = Math.min(30000, 1000 * 2 ** this.retry++);
        this.retryTimer = setTimeout(() => this.open(), delay);
      };
      ws.onerror = () => {};
    }

    setStatus(state, text) {
      this.status = state;
      this.onStatus && this.onStatus(state, text);
    }

    handle(m) {
      switch (m.command) {
        case "PING": this.ws.send(`PONG :${m.params[0] || "tmi.twitch.tv"}`); break;
        case "RECONNECT": this.ws.close(); break;
        case "JOIN":
          if (m.prefix.startsWith("justinfan")) {
            this.connected = true;
            this.retry = 0;
            this.setStatus("on", `#${this.channel}`);
            this.notice(`Verbunden mit dem Chat von #${this.channel}`);
          }
          break;
        case "ROOMSTATE":
          if (m.tags["room-id"] && m.tags["room-id"] !== this.roomId) {
            this.roomId = m.tags["room-id"];
            this.loadChannel(this.roomId);
          }
          break;
        case "PRIVMSG": this.onPrivmsg(m); break;
        case "USERNOTICE": {
          const sys = m.tags["system-msg"];
          const node = this.notice(sys || "", "usernotice");
          if (m.params[1]) node.append(el("br"), this.buildMessage(m, true));
          break;
        }
        case "CLEARCHAT": {
          const user = m.params[1];
          if (user) this.list.querySelectorAll(`[data-user="${CSS.escape(user)}"]`).forEach((n) => n.classList.add("deleted"));
          else { this.list.replaceChildren(); this.notice("Der Chat wurde von einem Moderator geleert."); }
          break;
        }
        case "CLEARMSG": {
          const id = m.tags["target-msg-id"];
          if (id) this.list.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.add("deleted");
          break;
        }
        case "NOTICE":
          if (m.params[1]) this.notice(m.params[1]);
          break;
      }
    }

    onPrivmsg(m) {
      let text = m.params[1] || "";
      let action = false;
      const am = /^\u0001ACTION (.*)\u0001$/.exec(text);
      if (am) { text = am[1]; action = true; }
      const login = (m.prefix.split("!")[0] || "").toLowerCase();
      const msg = {
        id: m.tags.id, login, name: m.tags["display-name"] || login, userId: m.tags["user-id"],
        color: m.tags.color || nameColor(login), badges: m.tags.badges || "", emotesTag: m.tags.emotes || "",
        text, action, mod: m.tags.mod === "1", firstMsg: m.tags["first-msg"] === "1",
      };
      const tag = this.onMessage ? this.onMessage(msg) : null;
      this.append(this.renderMessage(msg, tag));
    }

    // ----- Darstellung -----
    atBottom() { return this.list.scrollTop + this.list.clientHeight >= this.list.scrollHeight - 40; }
    scrollToBottom() { this.list.scrollTop = this.list.scrollHeight; this.moreBtn.hidden = true; }

    append(node) {
      const stick = this.atBottom();
      this.list.append(node);
      while (this.list.childElementCount > MAX_MESSAGES) this.list.firstElementChild.remove();
      if (stick) this.list.scrollTop = this.list.scrollHeight;
      else this.moreBtn.hidden = false;
    }

    notice(text, cls = "") {
      const n = el("div", `chat-msg notice ${cls}`, text);
      this.append(n);
      return n;
    }

    renderMessage(msg, tag) {
      const line = el("div", `chat-msg${msg.action ? " action" : ""}${msg.firstMsg ? " first" : ""}${tag ? " voted" : ""}`);
      line.dataset.user = msg.login;
      if (msg.id) line.dataset.id = msg.id;
      if (tag) line.append(el("span", "vote-tag", tag));
      for (const b of msg.badges.split(",").filter(Boolean)) {
        const [set, ver] = b.split("/");
        const info = (this.badges.channel[set] && this.badges.channel[set][ver]) || (this.badges.global[set] && this.badges.global[set][ver]);
        if (!info) continue;
        const img = el("img", "badge");
        img.src = info.url; img.srcset = `${info.url2} 2x`; img.alt = info.title; img.title = info.title;
        line.append(img);
      }
      const name = el("span", "name", msg.name);
      name.style.color = msg.color;
      line.append(name, document.createTextNode(msg.action ? " " : ": "));
      const body = el("span", "text");
      body.append(this.buildBody(msg.text, msg.emotesTag));
      line.append(body);
      return line;
    }

    buildMessage(m, inNotice) {
      const login = (m.prefix.split("!")[0] || "").toLowerCase();
      const name = m.tags["display-name"] || m.tags.login || login;
      const span = el("span", inNotice ? "notice-user" : "");
      const n = el("span", "name", name);
      n.style.color = m.tags.color || nameColor(name.toLowerCase());
      span.append(n, document.createTextNode(": "), this.buildBody(m.params[1] || "", m.tags.emotes || ""));
      return span;
    }

    emoteNode(e, name) {
      const wrap = el("span", "emote-wrap");
      const img = el("img", "emote");
      img.src = e.url;
      if (e.url2) img.srcset = `${e.url2} 2x`;
      img.alt = name;
      img.title = e.provider ? `${name} (${e.provider})` : name;
      img.loading = "lazy";
      wrap.append(img);
      return wrap;
    }

    buildBody(text, emotesTag) {
      const frag = document.createDocumentFragment();
      const chars = Array.from(text); // Twitch zählt Positionen in Unicode-Codepoints
      const ranges = [];
      for (const part of (emotesTag || "").split("/").filter(Boolean)) {
        const [id, pos] = part.split(":");
        for (const p of (pos || "").split(",")) {
          const [a, b] = p.split("-").map(Number);
          if (Number.isFinite(a) && Number.isFinite(b)) ranges.push({ a, b, id });
        }
      }
      ranges.sort((x, y) => x.a - y.a);

      const parts = [];
      let i = 0;
      for (const r of ranges) {
        if (r.a < i) continue;
        if (r.a > i) parts.push({ t: chars.slice(i, r.a).join("") });
        const name = chars.slice(r.a, r.b + 1).join("");
        parts.push({ e: { url: `https://static-cdn.jtvnw.net/emoticons/v2/${r.id}/default/dark/1.0`, url2: `https://static-cdn.jtvnw.net/emoticons/v2/${r.id}/default/dark/2.0`, provider: "Twitch" }, name });
        i = r.b + 1;
      }
      if (i < chars.length) parts.push({ t: chars.slice(i).join("") });

      let lastEmote = null;
      for (const p of parts) {
        if (p.e) { lastEmote = this.emoteNode(p.e, p.name); frag.append(lastEmote); continue; }
        for (const w of p.t.split(/(\s+)/)) {
          if (!w) continue;
          if (/^\s+$/.test(w)) { frag.append(" "); continue; }
          const em = this.emotes.get(w);
          if (em) {
            if (em.zw && lastEmote) {
              const over = el("img", "emote zw");
              over.src = em.url; if (em.url2) over.srcset = `${em.url2} 2x`; over.alt = w; over.title = `${w} (${em.provider})`;
              lastEmote.append(over);
            } else {
              lastEmote = this.emoteNode(em, w);
              frag.append(lastEmote);
            }
          } else if (/^https?:\/\/\S+$/i.test(w)) {
            const a = el("a", "", w);
            a.href = w; a.target = "_blank"; a.rel = "noopener noreferrer";
            frag.append(a); lastEmote = null;
          } else if (/^@\w+/.test(w)) {
            frag.append(el("span", "mention", w)); lastEmote = null;
          } else {
            frag.append(w); lastEmote = null;
          }
        }
      }
      return frag;
    }

    // ----- Emotes & Badges -----
    async loadGlobal() {
      const results = await Promise.allSettled(PROVIDERS.global.map(([, f]) => f()));
      this.globalEmotes = [];
      results.forEach((r, idx) => {
        const name = PROVIDERS.global[idx][0];
        if (r.status === "fulfilled") { const list = r.value.filter(Boolean); this.globalEmotes.push(...list); this.emoteInfo[`${name} global`] = list.length; }
      });
      this.rebuildEmotes();
    }

    async loadChannel(roomId) {
      const results = await Promise.allSettled(PROVIDERS.channel.map(([, f]) => f(roomId)));
      if (roomId !== this.roomId) return;
      const counts = [];
      this.channelEmotes = [];
      results.forEach((r, idx) => {
        const name = PROVIDERS.channel[idx][0];
        const list = r.status === "fulfilled" ? r.value.filter(Boolean) : [];
        this.channelEmotes.push(...list);
        counts.push(`${name}: ${list.length}`);
      });
      await this.globalLoaded;
      this.rebuildEmotes();
      this.notice(`Kanal-Emotes geladen – ${counts.join(" · ")}`);
      this.loadBadges(roomId);
    }

    rebuildEmotes() {
      // Spätere Einträge überschreiben frühere: global < Kanal, FFZ < BTTV < 7TV
      this.emotes = new Map([...this.globalEmotes, ...this.channelEmotes]);
    }

    async loadBadges(roomId) {
      if (!this.helix) return;
      const toMap = (data) => Object.fromEntries(data.map((s) => [s.set_id, Object.fromEntries(s.versions.map((v) => [v.id, { url: v.image_url_1x, url2: v.image_url_2x, title: v.title }]))]));
      try {
        if (!Object.keys(this.badges.global).length) this.badges.global = toMap((await this.helix("chat/badges/global")).data);
        this.badges.channel = toMap((await this.helix("chat/badges", { broadcaster_id: roomId })).data);
      } catch { /* ohne Login keine Badges – kein Problem */ }
    }
  }

  window.TwitchChat = TwitchChat;
  window.TwitchChat.parseIRC = parseIRC;
})();
