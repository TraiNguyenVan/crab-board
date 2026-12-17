// Live-sync probe against the deployed board (Cloudflare route, wss://).
// Joins read-only over WS, verifies init, confirms a WS write is refused, then
// saves through the HTTP API with the edit key and expects a broadcast.
const HOST = process.argv[2] || "board.mairapvipproforsure.id.vn";
const BOARD = process.argv[3] || "dsa";
const VIEW = process.argv[4];
const EDIT = process.argv[5];

const ws = new WebSocket(`wss://${HOST}/api/ws?board=${BOARD}&k=${encodeURIComponent(VIEW)}`);
const log = [];
let done;

const finished = new Promise((r) => (done = r));
const timer = setTimeout(() => { log.push("TIMEOUT"); done(); }, 25000);

ws.onopen = () => {
  log.push("open");
  ws.send(JSON.stringify({ type: "save", elements: [{ id: "evil" }] }));
};

ws.onmessage = async (ev) => {
  const m = JSON.parse(ev.data);
  if (m.type === "init") {
    log.push(`init elements=${(m.elements || []).length} rev=${m.rev}`);
    // editor writes through HTTP: every viewer should get a broadcast
    const r = await fetch(`https://${HOST}/api/save?board=${BOARD}&k=${encodeURIComponent(EDIT)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        baseRev: m.rev,
        elements: [
          ...(m.elements || []),
          { type: "text", id: "ws-live-" + Date.now(), x: 60, y: 140, width: 320, height: 30,
            text: "live sync over websocket", fontSize: 18, fontFamily: 5,
            strokeColor: "#1e1e1e", seed: 42, version: 1, versionNonce: 11, updated: Date.now() },
        ],
      }),
    });
    log.push(`http save ${r.status}`);
    return;
  }
  if (m.type === "refused" || m.type === "error") {
    log.push(`ws write refused: ${JSON.stringify(m).slice(0, 60)}`);
    return;
  }
  if (m.type === "scene") {
    log.push(`BROADCAST elements=${(m.elements || []).length} rev=${m.rev}`);
    log.push("ids=" + (m.elements || []).map((e) => e.id).slice(-3).join(","));
    clearTimeout(timer);
    done();
  }
};

ws.onerror = (e) => { log.push("ERROR " + (e.message || "ws error")); clearTimeout(timer); done(); };
await finished;
ws.close();
console.log(log.join("\n"));
process.exit(0);
