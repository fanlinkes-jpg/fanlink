import { chromium } from "playwright";
import { WebSocketServer, WebSocket } from "ws";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
await page.setContent(`<body style="margin:0;font:13px Arial"><div id=t style="height:900px">Texto 13 px email@ejemplo.com ñ ç € á é</div><script>let n=0;addEventListener('mousedown',()=>{document.body.style.background=(++n%2)?'#3b6cff':'#fff'});addEventListener('keydown',()=>{document.body.style.background=(++n%2)?'#ff3b3b':'#fff'})</script></body>`);
const cdp = await context.newCDPSession(page);
const wss = new WebSocketServer({ port: 18999 });
const results = { frame: [], click: [], key: [], sizes: [] };
wss.on("connection", (socket) => {
  socket.on("message", (raw) => { const e = JSON.parse(String(raw)); if (e.type === "click") void cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 100, y: 100, button: "left", clickCount: 1 }).then(() => cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 100, y: 100, button: "left", clickCount: 1 })); if (e.type === "key") void cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" }); });
  cdp.on("Page.screencastFrame", (f) => {
    void cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    if (socket.bufferedAmount > 160000) return;
    const buf = Buffer.from(f.data, "base64");
    const head = Buffer.alloc(8); head.writeDoubleLE(f.metadata.timestamp * 1000);
    socket.send(Buffer.concat([head, buf]), { compress: false });
  });
  void cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: 1440, maxHeight: 900, everyNthFrame: 1 });
});
const client = new WebSocket("ws://127.0.0.1:18999");
let waiting = null;
client.on("message", (data) => {
  const now = Date.now();
  const ts = data.readDoubleLE(0);
  results.frame.push(now - ts); results.sizes.push(data.length - 8);
  if (waiting) { waiting.resolve(now - waiting.at); waiting = null; }
});
await new Promise((r) => client.on("open", r));
await new Promise((r) => setTimeout(r, 1000));
for (let i = 0; i < 20; i++) {
  for (const kind of ["click", "key"]) {
    const p = new Promise((resolve) => { waiting = { at: Date.now(), resolve }; });
    client.send(JSON.stringify({ type: kind }));
    results[kind].push(await Promise.race([p, new Promise((r) => setTimeout(() => r(-1), 2000))]));
    await new Promise((r) => setTimeout(r, 150));
  }
}
const stat = (a) => { const s = a.filter((x) => x >= 0).sort((x, y) => x - y); return `p50=${s[Math.floor(s.length / 2)]?.toFixed?.(0) ?? s[Math.floor(s.length/2)]} p95=${s[Math.floor(s.length * 0.95)]} n=${s.length}`; };
console.log("frame->cliente ms", stat(results.frame));
console.log("clic->fotograma ms", stat(results.click));
console.log("tecla->fotograma ms", stat(results.key));
console.log("bytes/fotograma", stat(results.sizes));
client.close(); wss.close(); await browser.close();
