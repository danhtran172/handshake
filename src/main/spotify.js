// Spotify for the phone remote: play a song or playlist by name, or a random liked song, on
// the Spotify app of this PC (started first when it is not running). Uses the Web API with the
// user's own Client ID (Authorization Code + PKCE, no secret); playback control needs Premium.
// Login runs once in the PC browser through a loopback redirect; tokens live in userData.

const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const { EventEmitter } = require("node:events");

const REDIRECT_PORT = 7428;
const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}/callback`;
const SCOPES = "user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative user-library-read user-read-private";
const API = "https://api.spotify.com/v1";

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// "Sơn Tùng" matches "son tung"
const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase().trim();

class SpotifyError extends Error {}

class Spotify extends EventEmitter {
  constructor({ file, openExternal }) {
    super();
    this.file = file;
    this.openExternal = openExternal;
    this.cfg = {}; // { clientId, refreshToken, accessToken, expiresAt, user, premium }
    this.login = null; // { server, verifier, state, timer }
    this.playlistCache = null; // { at, list }
    try {
      this.cfg = JSON.parse(fs.readFileSync(file, "utf8")) || {};
    } catch {}
  }

  save() {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.cfg, null, 2));
    } catch (e) {
      console.error("[spotify] save", e.message);
    }
  }

  status() {
    return {
      clientId: this.cfg.clientId || "",
      connected: !!this.cfg.refreshToken,
      loggingIn: !!this.login,
      user: this.cfg.user || null,
      premium: this.cfg.premium ?? null,
      redirectUri: REDIRECT_URI,
    };
  }

  // ------------------------------------------------------------------ login (PKCE)

  startLogin(clientId) {
    clientId = String(clientId || this.cfg.clientId || "").trim();
    if (!/^[0-9a-f]{32}$/i.test(clientId)) throw new SpotifyError("Client ID gồm 32 ký tự 0-9, a-f");
    if (clientId !== this.cfg.clientId) this.cfg = { clientId };
    this.cancelLogin();
    const verifier = b64url(crypto.randomBytes(48));
    const state = b64url(crypto.randomBytes(12));
    const server = http.createServer((req, res) => this.onCallback(req, res));
    this.login = { server, verifier, state, timer: setTimeout(() => this.cancelLogin(), 5 * 60_000) };
    server.on("error", (e) => {
      this.cancelLogin();
      this.emit("error", e.code === "EADDRINUSE" ? `Cổng ${REDIRECT_PORT} đang bị chiếm` : e.message);
    });
    server.listen(REDIRECT_PORT, "127.0.0.1");
    const url = new URL("https://accounts.spotify.com/authorize");
    url.search = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: REDIRECT_URI,
      code_challenge_method: "S256",
      code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()),
      scope: SCOPES,
      state,
    }).toString();
    this.openExternal(url.toString());
    this.emit("status", this.status());
  }

  cancelLogin() {
    if (!this.login) return;
    clearTimeout(this.login.timer);
    this.login.server.close();
    this.login = null;
    this.emit("status", this.status());
  }

  async onCallback(req, res) {
    const url = new URL(req.url, REDIRECT_URI);
    if (url.pathname !== "/callback") return res.writeHead(404).end();
    const login = this.login;
    const page = (ok, text) => {
      res.writeHead(ok ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><meta charset="utf-8"><title>Handshake · Spotify</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh;margin:0"><p>${text}</p></body>`);
    };
    if (!login || url.searchParams.get("state") !== login.state) return page(false, "Phiên đăng nhập đã hết hạn, thử lại từ điện thoại.");
    const code = url.searchParams.get("code");
    if (!code) {
      this.cancelLogin();
      return page(false, "Spotify từ chối: " + (url.searchParams.get("error") || "không rõ lý do"));
    }
    try {
      await this.token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI, code_verifier: login.verifier });
      await this.loadProfile();
      page(true, `Đã kết nối Spotify${this.cfg.user ? ` (${this.cfg.user})` : ""}. Có thể đóng tab này.`);
    } catch (e) {
      page(false, "Không lấy được token: " + e.message);
    }
    this.cancelLogin();
  }

  logout() {
    this.cfg = { clientId: this.cfg.clientId };
    this.playlistCache = null;
    this.save();
    this.emit("status", this.status());
  }

  async token(params) {
    const r = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.cfg.clientId, ...params }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      // Refresh token revoked or app deleted: back to "not connected"
      if (params.grant_type === "refresh_token" && j.error === "invalid_grant") this.logout();
      throw new SpotifyError(j.error_description || j.error || `HTTP ${r.status}`);
    }
    this.cfg.accessToken = j.access_token;
    this.cfg.expiresAt = Date.now() + (j.expires_in - 60) * 1000;
    if (j.refresh_token) this.cfg.refreshToken = j.refresh_token;
    this.save();
  }

  async accessToken() {
    if (!this.cfg.refreshToken) throw new SpotifyError("Chưa kết nối Spotify");
    if (!this.cfg.accessToken || Date.now() > this.cfg.expiresAt) {
      await this.token({ grant_type: "refresh_token", refresh_token: this.cfg.refreshToken });
    }
    return this.cfg.accessToken;
  }

  async api(method, pathAndQuery, body) {
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(API + pathAndQuery, {
        method,
        headers: { Authorization: `Bearer ${await this.accessToken()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (r.status === 401 && attempt === 0) {
        this.cfg.accessToken = null;
        continue;
      }
      if (r.status === 429 && attempt < 2) {
        await sleep(Math.min(5, Number(r.headers.get("retry-after")) || 1) * 1000);
        continue;
      }
      const text = await r.text();
      const j = text ? JSON.parse(text) : null;
      if (!r.ok) {
        const reason = j?.error?.reason;
        const err = new SpotifyError(reason === "PREMIUM_REQUIRED" ? "Điều khiển phát nhạc cần Spotify Premium" : j?.error?.message || `HTTP ${r.status}`);
        err.status = r.status;
        err.reason = reason;
        throw err;
      }
      return j;
    }
  }

  async loadProfile() {
    const me = await this.api("GET", "/me");
    this.cfg.user = me.display_name || me.id;
    this.cfg.premium = me.product ? me.product === "premium" : null;
    this.save();
    this.emit("status", this.status());
  }

  // ------------------------------------------------------------------ device (this PC)

  // Spotify desktop names its Connect device after the computer
  pickDevice(devices) {
    const host = os.hostname().toLowerCase();
    const computers = devices.filter((d) => d.type === "Computer" && !d.is_restricted);
    return computers.find((d) => d.name.toLowerCase() === host) || computers.find((d) => d.is_active) || computers[0] || null;
  }

  // Finds the Spotify app on this PC, starting it first when it is not running
  async device(progress) {
    let { devices } = await this.api("GET", "/me/player/devices");
    let d = this.pickDevice(devices);
    if (d) return d;
    progress?.("Đang mở Spotify trên PC…");
    await this.openExternal("spotify:");
    const until = Date.now() + 25_000;
    while (Date.now() < until) {
      await sleep(1200);
      ({ devices } = await this.api("GET", "/me/player/devices"));
      d = this.pickDevice(devices);
      if (d) return d;
    }
    throw new SpotifyError("Spotify trên PC chưa sẵn sàng (đã đăng nhập chưa?)");
  }

  async play(body, progress) {
    const d = await this.device(progress);
    const go = () => this.api("PUT", `/me/player/play?device_id=${encodeURIComponent(d.id)}`, body);
    try {
      await go();
    } catch (e) {
      // A freshly started app is listed before it accepts commands
      if (e.status !== 404 && e.status !== 502) throw e;
      await this.api("PUT", "/me/player", { device_ids: [d.id], play: false }).catch(() => {});
      await sleep(1200);
      await go();
    }
    return d;
  }

  // The desktop app answers 204 to play { uris } yet stays silent, so a track is started inside
  // its album (offset = the track), which it does play. Then wait until the app reports it.
  async playTrackObject(t, progress) {
    const body = t.album?.uri ? { context_uri: t.album.uri, offset: { uri: t.uri } } : { uris: [t.uri] };
    await this.play(body, progress);
    await this.confirm((p) => p.item && (p.item.id === t.id || p.item.linked_from?.id === t.id || fold(p.item.name) === fold(t.name)));
    return { title: t.name, sub: t.artists.map((a) => a.name).join(", ") };
  }

  async confirm(isPlayingIt) {
    const until = Date.now() + 8000;
    while (Date.now() < until) {
      await sleep(700);
      const p = await this.api("GET", "/me/player").catch(() => null);
      if (p?.is_playing && isPlayingIt(p)) return;
    }
    throw new SpotifyError("Spotify trên PC nhận lệnh nhưng không phát, thử lại");
  }

  // ------------------------------------------------------------------ actions

  async playlists(force) {
    if (!force && this.playlistCache && Date.now() - this.playlistCache.at < 120_000) return this.playlistCache.list;
    const list = [];
    for (let url = "/me/playlists?limit=50"; url && list.length < 300; ) {
      const page = await this.api("GET", url);
      for (const p of page.items || []) {
        if (!p) continue;
        list.push({ uri: p.uri, name: p.name, owner: p.owner?.display_name || "", count: p.tracks?.total ?? p.items?.total ?? null, image: p.images?.at(-1)?.url || p.images?.[0]?.url || "" });
      }
      url = page.next ? page.next.slice(API.length) : null;
    }
    this.playlistCache = { at: Date.now(), list };
    return list;
  }

  async playTrack(query, progress) {
    query = String(query || "").trim().slice(0, 200);
    if (!query) throw new SpotifyError("Nhập tên bài hát");
    // limit=1 often returns a related song instead of the one asked for; take 10 and prefer
    // the title that matches what was typed, keeping Spotify's order between equals
    const res = await this.api("GET", `/search?type=track&limit=10&market=from_token&q=${encodeURIComponent(query)}`);
    const q = fold(query);
    const score = (t) => {
      const n = fold(t.name);
      return n === q ? 3 : q.startsWith(n) || n.startsWith(q) ? 2 : q.includes(n) || n.includes(q) ? 1 : 0;
    };
    const items = (res.tracks?.items || []).filter((t) => t && t.is_playable !== false);
    const t = items.reduce((best, x) => (!best || score(x) > score(best) ? x : best), null);
    if (!t) throw new SpotifyError(`Không tìm thấy bài "${query}"`);
    return this.playTrackObject(t, progress);
  }

  // A tapped playlist (uri) plays as is; typed text matches the user's own playlists first,
  // then the first playlist Spotify search returns
  async playPlaylist({ uri, query }, progress) {
    let hit = null;
    if (uri) {
      if (!/^spotify:playlist:[A-Za-z0-9]+$/.test(uri)) throw new SpotifyError("Playlist không hợp lệ");
      hit = (this.playlistCache?.list || []).find((p) => p.uri === uri) || { uri, name: "Playlist" };
    } else {
      const q = fold(query);
      if (!q) throw new SpotifyError("Nhập tên playlist");
      const mine = await this.playlists().catch(() => []);
      hit = mine.find((p) => fold(p.name) === q) || mine.find((p) => fold(p.name).startsWith(q)) || mine.find((p) => fold(p.name).includes(q));
      if (!hit) {
        const res = await this.api("GET", `/search?type=playlist&limit=5&q=${encodeURIComponent(String(query).slice(0, 200))}`);
        const p = res.playlists?.items?.find(Boolean);
        if (!p) throw new SpotifyError(`Không tìm thấy playlist "${query}"`);
        hit = { uri: p.uri, name: p.name, owner: p.owner?.display_name || "", count: p.tracks?.total ?? p.items?.total ?? null };
      }
    }
    // Playlists play shuffled: start on a random song, then shuffle the rest
    const body = { context_uri: hit.uri };
    if (hit.count > 1) body.offset = { position: crypto.randomInt(hit.count) };
    // count includes songs not available here; an offset landing past the end is refused
    const d = await this.play(body, progress).catch((e) => {
      if (!body.offset || !e.status || e.status === 403) throw e;
      delete body.offset;
      return this.play(body, progress);
    });
    await this.api("PUT", `/me/player/shuffle?state=true&device_id=${encodeURIComponent(d.id)}`).catch((e) => console.error("[spotify] shuffle", e.message));
    await this.confirm((p) => p.context?.uri === hit.uri);
    return { title: hit.name, sub: `Playlist ngẫu nhiên${hit.owner ? ` · ${hit.owner}` : ""}` };
  }

  // A random liked song; with no liked songs, a random pick from a random search. Liked songs
  // can be greyed out in this country (is_playable false with market), so those are skipped,
  // and a song the app still refuses is swapped for another one.
  async playRandom(progress) {
    const usable = (t) => t && !t.is_local && t.is_playable !== false && t.album?.uri;
    let pool = [];
    const liked = await this.api("GET", "/me/tracks?limit=1");
    if (liked.total > 0) {
      const offset = crypto.randomInt(Math.max(1, liked.total - 49));
      const page = await this.api("GET", `/me/tracks?limit=50&market=from_token&offset=${offset}`);
      pool = (page.items || []).map((i) => i?.track).filter(usable);
    }
    if (!pool.length) {
      const letter = "abcdefghijklmnopqrstuvwxyz"[crypto.randomInt(26)];
      const res = await this.api("GET", `/search?type=track&limit=10&market=from_token&offset=${crypto.randomInt(100)}&q=${letter}`);
      pool = (res.tracks?.items || []).filter(usable);
    }
    if (!pool.length) throw new SpotifyError("Không chọn được bài ngẫu nhiên");
    for (let attempt = 0; ; attempt++) {
      const t = pool.splice(crypto.randomInt(pool.length), 1)[0];
      try {
        return await this.playTrackObject(t, progress);
      } catch (e) {
        if (!(e instanceof SpotifyError) || e.status || attempt >= 2 || !pool.length) throw e;
        progress?.("Bài này không phát được, đổi bài khác…");
      }
    }
  }
}

module.exports = { Spotify, SpotifyError };
