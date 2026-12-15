// Rebuilds the PDF from system-design.html with Google Chrome on a Mac: node docs/make-pdf.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "eco-paie-pdf-"));
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--remote-debugging-port=9378", `--user-data-dir=${dir}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let tab;
  for (let i = 0; i < 60 && !tab; i++) { await wait(250); tab = await fetch("http://127.0.0.1:9378/json").then((r) => r.json()).then((l) => l.find((x) => x.type === "page")).catch(() => null); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl), answers = new Map();
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => { const d = JSON.parse(m.data); answers.get(d.id)?.(d.result); };
  let n = 0;
  const send = (method, params) => new Promise((r) => { answers.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send("Page.navigate", { url: new URL("system-design.html", import.meta.url).href });
  await wait(1500);
  const footer = `<div style="width:100%;padding:0 17mm;font:8px -apple-system,Arial;color:#52627a;display:flex;justify-content:space-between"><span>ECO Paie: System Design</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;
  const { data } = await send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: footer, generateDocumentOutline: true, generateTaggedPDF: true });
  writeFileSync(new URL("ECO-Paie-System-Design.pdf", import.meta.url), Buffer.from(data, "base64"));
  ws.close();
} finally { chrome.kill(); await wait(800); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
process.exit();
