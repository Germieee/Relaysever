import express from 'express';
import http from 'http';
import { WebSocketServer } from 'ws';
import crypto from 'crypto';

const PORT = process.env.PORT || 8080;
const SECRET_TOKEN = process.env.SECRET_TOKEN;

const app = express();
app.use(express.json({ limit: '10mb' }));

// Cho phép test từ trình duyệt nếu cần
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/agent' });

let vnAgent = null;
const pendingRequests = new Map();

// Kênh WebSocket cho MacBook ở Việt Nam kết nối lên
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const token = url.searchParams.get('token');

  if (!SECRET_TOKEN || token !== SECRET_TOKEN) {
    ws.close(1008, 'Unauthorized');
    return;
  }

  console.log('[Relay] MacBook VN đã kết nối!');
  vnAgent = ws;

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg.id !== undefined && pendingRequests.has(msg.id)) {
        const resolve = pendingRequests.get(msg.id);
        pendingRequests.delete(msg.id);
        resolve(msg);
      }
    } catch (err) {
      console.error('[Relay] Lỗi JSON từ Agent:', err.message);
    }
  });

  ws.on('close', () => {
    console.log('[Relay] MacBook VN đã ngắt kết nối.');
    if (vnAgent === ws) vnAgent = null;
  });
});

// Kênh HTTP cho Antigravity ở Đài Loan gửi lệnh
app.post('/mcp', async (req, res) => {
  const authHeader = req.headers.authorization || '';
  if (!SECRET_TOKEN || authHeader !== `Bearer ${SECRET_TOKEN}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (!vnAgent || vnAgent.readyState !== 1) {
    return res.status(503).json({ error: 'Agent ở Việt Nam đang offline' });
  }

  const rpcPayload = req.body;
  if (rpcPayload.id === undefined) {
    vnAgent.send(JSON.stringify(rpcPayload));
    return res.status(202).json({ status: 'sent' });
  }

  const reqId = rpcPayload.id ?? crypto.randomUUID();
  try {
    const responseData = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(reqId);
        reject(new Error('Timeout chờ phản hồi từ máy VN'));
      }, 30000);

      pendingRequests.set(reqId, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });

      vnAgent.send(JSON.stringify({ ...rpcPayload, id: reqId }));
    });
    res.json(responseData);
  } catch (err) {
    res.status(504).json({ error: err.message });
  }
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    vnAgentConnected: Boolean(vnAgent && vnAgent.readyState === 1),
  });
});

server.listen(PORT, () => console.log(`[Relay] Đang chạy tại port ${PORT}`));
