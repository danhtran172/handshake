// Butz, the voice assistant, is its own app now (Butz_Assistant). Phones still talk to it through
// the remote: Handshake collects what they type or say into the held mic and hands it to Butz
// Remote, the MCP endpoint the Butz app serves on 127.0.0.1 (POST /remote, JSON-RPC tools
// "command", "hear", "link"). Butz runs it out of sight (no orb or chat on the PC) and answers in
// text, which the phone shows and reads. What Butz has for the phones later (a timer due,
// "tìm điện thoại", a call or a text) comes down the same endpoint's event stream (GET, SSE).
//
// Butz is found through %APPDATA%\Butz\remote.json { url, token, launch }. When it is not
// running and a phone asks for it, it is started with --hidden, so no Butz window opens.
//
// Status (to phones as remote.state.dex): state "ready" | "absent" (not running, can be started)
// | "starting" | "missing" (no Butz on this PC), plus Butz's own speech-recognition status.

const fs = require("node:fs");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");

const RATE = 16000;
const MAX_SECONDS = 30; // the longest recording Butz takes
const RETRY_MS = 5000; // looking for Butz again while it is not there
const START_WAIT_MS = 30000; // Butz started by us: how long until it answers
const CALL_TIMEOUT_MS = 150000; // a command may wait for Butz's agent (up to 2 minutes there)

class ButzLink extends EventEmitter {
  constructor({ file }) {
    super();
    this.file = file;
    this.info = null; // remote.json
    this.state = "absent";
    this.error = "";
    this.butz = null; // Butz's status, from "link"
    this.stream = null; // the event stream's request
    this.retry = null;
    this.starting = null; // Promise while Butz is being started
    this.phones = 0;
    this.recordings = new Map(); // phone id -> { mode, chunks, bytes }
    this.id = 0;
    this.stopped = false;
  }

  status() {
    return { state: this.state, error: this.error, version: this.info?.version || "", ...(this.butz ? { whisper: this.butz.state, model: this.butz.model?.state } : {}) };
  }

  setState(state, error = "") {
    if (state === this.state && error === this.error) return;
    this.state = state;
    this.error = error;
    this.emit("status", this.status());
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.stream?.destroy();
    this.stream = null;
  }

  readInfo() {
    try {
      this.info = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      this.info = null;
    }
    return this.info;
  }

  later() {
    clearTimeout(this.retry);
    if (!this.stopped) this.retry = setTimeout(() => this.connect(), RETRY_MS);
  }

  // Open the event stream; Butz counts as there while it is open
  connect() {
    clearTimeout(this.retry);
    if (this.stream || this.stopped) return;
    const info = this.readInfo();
    if (!info?.url || !info.token) {
      if (this.state !== "starting") this.setState(info?.launch ? "absent" : "missing");
      return this.later();
    }
    const req = http.get(info.url, { headers: { Authorization: `Bearer ${info.token}`, Accept: "text/event-stream" } });
    this.stream = req;
    req.on("response", (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return req.destroy(new Error(`Butz trả về ${res.statusCode}`));
      }
      res.setEncoding("utf8");
      let buf = "";
      res.on("data", (chunk) => {
        buf += chunk;
        let end;
        while ((end = buf.indexOf("\n\n")) >= 0) {
          this.event(buf.slice(0, end));
          buf = buf.slice(end + 2);
        }
      });
      res.on("end", () => req.destroy());
      this.setState("ready");
      this.link(true).catch(() => {});
    });
    req.on("error", () => {});
    req.on("close", () => {
      if (this.stream !== req) return;
      this.stream = null;
      this.butz = null;
      if (this.state !== "starting") this.setState(this.readInfo()?.launch ? "absent" : "missing");
      this.later();
    });
  }

  // One server-sent event: "data: {jsonrpc notification}"
  event(block) {
    const data = block
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) return;
    try {
      const msg = JSON.parse(data);
      if ((msg.method === "notifications/alfred/phone" || msg.method === "notifications/butz/phone") && msg.params) this.emit("phone", msg.params);
    } catch {}
  }

  async rpc(method, params) {
    const { url, token } = this.info || {};
    if (!url) throw new Error("Butz chưa chạy trên PC.");
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Butz trả về ${res.status}`);
    const out = await res.json();
    if (out.error) throw new Error(out.error.message);
    return out.result;
  }

  // A Butz Remote tool -> its fields ({ ok, say, text, lang, … })
  async call(name, args) {
    const r = await this.rpc("tools/call", { name, arguments: args });
    return r.structuredContent || { ok: !r.isError, say: r.content?.[0]?.text || "" };
  }

  // Tell Butz how many phones there are (and, warm, to load speech recognition now)
  async link(warm = false) {
    if (this.state !== "ready") return;
    this.butz = await this.call("link", { phones: this.phones, warm });
    this.emit("status", this.status());
  }

  setPhones(n) {
    if (n === this.phones) return;
    this.phones = n;
    this.link().catch(() => {});
  }

  // A phone opened its remote: the first command will be quicker
  warmUp() {
    this.link(true).catch(() => {});
  }

  // Butz running and answering, started hidden when it is not
  async ensure() {
    if (this.state === "ready") return;
    if (!this.starting) this.starting = this.launch(["--hidden"]).finally(() => (this.starting = null));
    await this.starting;
  }

  async launch(extra = []) {
    const info = this.readInfo();
    if (!info?.launch?.exe) throw new Error("Chưa có Butz trên PC này. Cài và mở app Butz một lần.");
    const before = this.state;
    if (before !== "ready") this.setState("starting");
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    let failed = null; // Butz moved or uninstalled: spawn fails a moment later
    try {
      const child = spawn(info.launch.exe, [...(info.launch.args || []), ...extra], { detached: true, stdio: "ignore", env });
      child.on("error", (e) => (failed = e));
      child.unref();
    } catch (e) {
      failed = e;
    }
    const until = Date.now() + (before === "ready" ? 0 : START_WAIT_MS);
    while (this.state !== "ready" && !failed && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 500));
      this.connect();
    }
    if (failed) {
      this.setState(before === "starting" ? "absent" : before);
      throw new Error(`Không mở được Butz (${info.launch.exe}): ${failed.message}`);
    }
    if (this.state !== "ready") {
      this.setState("absent");
      throw new Error("Butz chưa mở lên được. Mở app Butz trên PC rồi thử lại.");
    }
  }

  // The PC page's button: Butz's Console (a running Butz opens it when launched again)
  open() {
    return this.launch().then(
      () => ({ ok: true }),
      (e) => ({ ok: false, error: e.message })
    );
  }

  // A typed command -> what Butz answered
  async command(text, client = "pc") {
    try {
      await this.ensure();
      return answer(await this.call("command", { text, client }));
    } catch (e) {
      return { ok: false, say: e.message };
    }
  }

  // ---- the held mic: PCM frames between begin and finish, sent to Butz in one piece

  begin(client, mode) {
    this.recordings.set(client.id, { mode: mode === "dictate" ? "dictate" : "command", chunks: [], bytes: 0 });
    if (this.state !== "ready") this.ensure().catch(() => {});
  }

  audio(client, data) {
    const rec = this.recordings.get(client.id);
    if (!rec || rec.bytes + data.length > RATE * 2 * MAX_SECONDS) return;
    rec.chunks.push(Buffer.from(data));
    rec.bytes += data.length;
  }

  cancel(client) {
    this.recordings.delete(client.id);
  }

  // reply({ stage: "done", text, say, ok, … }) back to that phone
  async finish(client, reply) {
    const rec = this.recordings.get(client.id);
    this.recordings.delete(client.id);
    if (!rec) return;
    try {
      await this.ensure();
      const res = answer(await this.call("hear", { audio: Buffer.concat(rec.chunks).toString("base64"), mode: rec.mode, client: client.id }));
      reply({ stage: "done", ...res });
    } catch (e) {
      reply({ stage: "done", ok: false, say: e.message });
    }
  }
}

// The agent's full answer, when Butz handed the command to it, replaces its "on it"
function answer(res) {
  if (res.answer) return { ...res, say: res.answer };
  if (res.agentError) return { ...res, ok: false, say: res.lang === "en" ? "The agent couldn't answer right now." : "Agent không trả lời được lúc này." };
  return res;
}

module.exports = { ButzLink };
