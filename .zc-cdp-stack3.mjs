import WebSocket from "ws";
const list = await (await fetch("http://127.0.0.1:9229/json/list")).json();
const page = list.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.once("open", r));
let id = 0; const pending = new Map(); let hits = [];
ws.on("message", (raw) => { const m = JSON.parse(raw); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") hits.push("CONSOLE " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" | ").slice(0, 4000) + "\nSTACK " + (m.params.stackTrace?.callFrames || []).slice(0, 25).map((f) => `${f.functionName}@${f.url.split("/").pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`).join(" <- "));
  if (m.method === "Runtime.exceptionThrown") hits.push("EXCEPTION " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 3000) + "\nFRAMES " + JSON.stringify(m.params.exceptionDetails.stackTrace?.callFrames?.slice(0, 25).map((f) => `${f.functionName}@${f.url.split("/").pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`)));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable"); await send("Page.enable");
for (let round = 1; round <= 5; round++) {
  hits = [];
  await send("Page.reload");
  await new Promise((r) => setTimeout(r, 14000));
  const got = hits.filter((h) => /length/.test(h));
  console.log(`round ${round}: ${got.length} hit(s), total console errors ${hits.length}`);
  if (got.length) { console.log(got[0].slice(0, 4500)); break; }
}
ws.close();
