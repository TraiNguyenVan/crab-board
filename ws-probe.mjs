// Live-broadcast probe: joins as a read-only viewer over WS, waits for the
// server broadcast that follows the editor's next save.
const url = "ws://127.0.0.1:8771/api/ws?board=board&k=localview";
const ws = new WebSocket(url);
const seen = [];
let initEls = -1;

ws.onopen = () => {
  console.log("open");
  // try to write through a read-only socket: must be refused
  ws.send(JSON.stringify({ type: "save", elements: [{ id: "evil" }] }));
};
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.type === "init") initEls = (m.elements || []).length;
  if (m.type === "scene") {
    console.log("BROADCAST elements=" + (m.elements || []).length + " rev=" + m.rev);
    const ids = (m.elements || []).map((e) => e.id).join(",");
    console.log("IDS " + ids);
    ws.close();
    process.exit(0);
  }
  if (m.type === "error") console.log("REFUSED " + m.error);
  seen.push(m.type);
};
ws.onclose = () => {
  console.log("closed; init elements=" + initEls + " msgs=" + seen.join(","));
};
setTimeout(() => { console.log("timeout; init=" + initEls); process.exit(1); }, 20000);
