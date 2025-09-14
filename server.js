import express from "express";
import http from "http";
import { WebSocketServer } from "ws";
import helmet from "helmet";
import cors from "cors";
import morgan from "morgan";

// بيئة
const PORT = process.env.PORT || 3000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "change-me";
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "*")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);

const app = express();
app.use(helmet());
app.use(cors({ origin: (origin, cb) => cb(null, true) }));
app.use(express.json({ limit: "100kb" }));
app.use(morgan("tiny"));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// تخزين العملاء حسب القناة
// structure: Map<channel, Set<WebSocket>>
const channels = new Map();

function joinChannel(ws, channel) {
  if (!channels.has(channel)) channels.set(channel, new Set());
  channels.get(channel).add(ws);
  ws._channel = channel;
}
function leaveChannel(ws) {
  const ch = ws._channel;
  if (!ch) return;
  const set = channels.get(ch);
  if (set) {
    set.delete(ws);
    if (set.size === 0) channels.delete(ch);
  }
  ws._channel = null;
}
function broadcastToChannel(channel, payload) {
  const set = channels.get(channel);
  if (!set) return 0;
  let sent = 0;
  const data = JSON.stringify(payload);
  for (const ws of set) {
    if (ws.readyState === ws.OPEN) {
      ws.send(data);
      sent++;
    }
  }
  return sent;
}

// WebSocket handshake
wss.on("connection", (ws, req) => {
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));

  ws.on("message", (buf) => {
    try {
      const msg = JSON.parse(buf.toString());
      // {type:"hello", channel:"xyz", clientId:"...", token?:string}
      if (msg.type === "hello") {
        // خيار: لو حبيت قناة محمية، تحقق من tokenChannel
        // لكن هنا نركّز على ADMIN_TOKEN للبث الإداري فقط.
        joinChannel(ws, String(msg.channel || "default"));
        ws.send(JSON.stringify({ type: "hello_ack", channel: ws._channel }));
        return;
      }

      // أمر إداري من عميل (لو تم تزويد adminToken)
      if (msg.type === "command" && msg.adminToken === ADMIN_TOKEN) {
        const channel = String(msg.channel || "default");
        const payload = msg.payload || {};
        const sent = broadcastToChannel(channel, payload);
        ws.send(JSON.stringify({ type: "command_ack", channel, delivered: sent }));
        return;
      }

      // تجاهل أي شيء آخر
    } catch {}
  });

  ws.on("close", () => leaveChannel(ws));
  ws.on("error", () => leaveChannel(ws));
});

// ping/health
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

// HTTP: فحص
app.get("/", (req, res) => {
  res.json({ ok: true, channels: [...channels.keys()] });
});

// HTTP: بث إداري عبر REST (اختياري)
app.post("/broadcast", (req, res) => {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (token !== ADMIN_TOKEN) return res.status(401).json({ error: "Unauthorized" });

  const { channel = "default", payload } = req.body || {};
  if (!payload) return res.status(400).json({ error: "Missing payload" });
  const sent = broadcastToChannel(String(channel), payload);
  res.json({ ok: true, delivered: sent });
});

server.listen(PORT, () => {
  console.log(`MILANO redirect server listening on :${PORT}`);
});
