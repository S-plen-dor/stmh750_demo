const WebSocket = require('ws');
const express = require('express');
const path = require('path');
const http = require('http');
const net = require('net');
const fs = require('fs');

const config = require('./config');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });
const frontendPath = path.join(__dirname, '../frontend');

let sensorSequence = 0;
const sensorHistory = [];
const timeFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: config.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
});

function normalizeBasePath(basePath) {
    if (!basePath || basePath === '/') {
        return '';
    }

    return `/${String(basePath).replace(/^\/+|\/+$/g, '')}`;
}

function normalizeRoute(routePath) {
    if (!routePath || routePath === '/') {
        return '/';
    }

    return `/${String(routePath).replace(/^\/+/, '')}`;
}

function routePath(basePath, suffix) {
    const normalizedBase = normalizeBasePath(basePath);
    const normalizedSuffix = normalizeRoute(suffix);

    if (normalizedBase === '') {
        return normalizedSuffix;
    }

    return normalizedSuffix === '/'
        ? `${normalizedBase}/`
        : `${normalizedBase}${normalizedSuffix}`;
}

function formatClock(date) {
    return date.toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    });
}

function formatMinute(date) {
    return date.toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
    });
}

function sameLocalDay(a, b) {
    return a.getFullYear() === b.getFullYear()
        && a.getMonth() === b.getMonth()
        && a.getDate() === b.getDate();
}

function addSensorRecord(payload) {
    const timestamp = new Date();
    const record = {
        id: ++sensorSequence,
        timestamp,
        temp: payload.temp ?? null,
        hum: payload.hum ?? null,
        pm25: payload.pm25 ?? null,
    };

    sensorHistory.push(record);

    while (sensorHistory.length > config.sensorHistoryLimit) {
        sensorHistory.shift();
    }
}

function buildRecentHistory(limit) {
    return sensorHistory.slice(-limit).map((row) => ({
        id: row.id,
        time: formatClock(row.timestamp),
        temp: row.temp,
        hum: row.hum,
        pm25: row.pm25,
    }));
}

function buildDailyHistory(day) {
    const targetDate = new Date();

    if (day === 'yesterday') {
        targetDate.setDate(targetDate.getDate() - 1);
    }

    const buckets = new Map();

    sensorHistory.forEach((row) => {
        if (!sameLocalDay(row.timestamp, targetDate)) {
            return;
        }

        const key = formatMinute(row.timestamp);
        const bucket = buckets.get(key) || {
            time: key,
            tempSum: 0,
            humSum: 0,
            pm25Sum: 0,
            tempCount: 0,
            humCount: 0,
            pm25Count: 0,
        };

        if (row.temp !== null) {
            bucket.tempSum += Number(row.temp);
            bucket.tempCount += 1;
        }

        if (row.hum !== null) {
            bucket.humSum += Number(row.hum);
            bucket.humCount += 1;
        }

        if (row.pm25 !== null) {
            bucket.pm25Sum += Number(row.pm25);
            bucket.pm25Count += 1;
        }

        buckets.set(key, bucket);
    });

    return Array.from(buckets.values()).map((bucket) => ({
        time: bucket.time,
        temp: bucket.tempCount > 0 ? Number((bucket.tempSum / bucket.tempCount).toFixed(1)) : null,
        hum: bucket.humCount > 0 ? Number((bucket.humSum / bucket.humCount).toFixed(1)) : null,
        pm25: bucket.pm25Count > 0 ? Math.round(bucket.pm25Sum / bucket.pm25Count) : null,
    }));
}

function broadcastMessage(message) {
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(message);
        }
    });
}

/* ---- Audio level broadcasting (for waveform visualization) ---- */
let audioLevelBuffer = [];
const AUDIO_LEVEL_MAX = 400; // rolling snapshot for late-joiners

function calcAudioPeak(pcm) {
    let maxAbs = 0;
    for (let i = 0; i < pcm.length - 1; i += 2) {
        const abs = Math.abs(pcm.readInt16LE(i));
        if (abs > maxAbs) maxAbs = abs;
    }
    return maxAbs / 32768;
}

function broadcastLevel(peak) {
    const msg = `LEVEL:${peak.toFixed(3)}`;
    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(msg);
        }
    });
}

function buildTimeSyncMessage() {
    const formatted = timeFormatter.format(new Date()).replace(/[\s:]/g, '-');
    return `TIME:${formatted}\n`;
}

function sendTimeSync(ws) {
    if (ws.readyState !== WebSocket.OPEN) {
        return;
    }

    ws.send(buildTimeSyncMessage());
}

function broadcastTimeSync() {
    const message = buildTimeSyncMessage();

    wss.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
            client.send(message);
        }
    });
}

function buildHelloAckMessage() {
    return `HELLO_ACK:${new Date().toISOString()}\n`;
}

const basePath = normalizeBasePath(config.basePath);
const wsRoute = routePath(basePath, config.wsPath);
const router = express.Router();

router.use(express.static(frontendPath));
router.use(express.json());

router.get('/api/meetings', (req, res) => {
    res.json(meetings.slice(-50).reverse());
});

router.delete('/api/meetings/:id', (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    const idx = meetings.findIndex((m) => m.id === id);
    if (idx < 0) {
        res.status(404).json({ error: `meeting #${id} not found` });
        return;
    }
    const removed = meetings.splice(idx, 1)[0];
    saveJson(meetingsFile, meetings);
    /* Also delete the audio file if present */
    if (removed.audioFile) {
        try {
            const audioPath = path.join(config.recordingsDir, removed.audioFile);
            if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath);
        } catch (e) { /* non-fatal */ }
    }
    console.log(`Meeting #${id} deleted: ${(removed.summary || '').slice(0, 40)}`);
    res.json({ ok: true });
});

/* GET meeting detail (for node details panel) */
router.get('/api/meetings/:id', (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    const m = meetings.find((m) => m.id === id);
    if (!m) { res.status(404).json({ error: `meeting #${id} not found` }); return; }
    res.json(m);
});

/* GET meeting audio file */
router.get('/api/meetings/:id/audio', (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    const m = meetings.find((m) => m.id === id);
    if (!m || !m.audioFile) { res.status(404).json({ error: 'audio not found' }); return; }
    const audioPath = path.join(config.recordingsDir, m.audioFile);
    if (!fs.existsSync(audioPath)) { res.status(404).json({ error: 'audio file missing' }); return; }
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Accept-Ranges', 'bytes');
    const stat = fs.statSync(audioPath);
    res.setHeader('Content-Length', stat.size);

    /* Handle Range requests for seeking */
    const range = req.headers.range;
    if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('Content-Length', (end - start) + 1);
        fs.createReadStream(audioPath, { start, end }).pipe(res);
    } else {
        fs.createReadStream(audioPath).pipe(res);
    }
});

/* ---- Edge deletion (manual edge management) ---- */
router.delete('/api/graph/edges/:source/:target', (req, res) => {
    const key = `${req.params.source}-${req.params.target}`;
    const alt  = `${req.params.target}-${req.params.source}`;
    deletedEdges.add(key);
    deletedEdges.add(alt);
    saveJson(deletedEdgesFile, Array.from(deletedEdges));
    console.log(`Edge deleted: ${key}`);
    res.json({ ok: true });
});

router.post('/api/graph/edges/reset', (req, res) => {
    deletedEdges.clear();
    saveJson(deletedEdgesFile, []);
    console.log('All deleted edges restored');
    res.json({ ok: true });
});

router.get('/api/schedule', (req, res) => {
    res.json(schedules);
});

router.post('/api/schedule', (req, res) => {
    const { date, time, text } = req.body || {};

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^\d{2}:\d{2}$/.test(time || '') || !text) {
        res.status(400).json({ error: 'need date=YYYY-MM-DD, time=HH:MM, text' });
        return;
    }

    const item = { id: ++scheduleSequence, date, time, text: String(text).slice(0, 40) };
    schedules.push(item);
    saveJson(schedulesFile, schedules);
    pushSchedulesToDevice();
    res.json(item);
});

router.delete('/api/schedule/:id', (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    const index = schedules.findIndex((s) => s.id === id);

    if (index < 0) {
        res.status(404).json({ error: 'not found' });
        return;
    }

    schedules.splice(index, 1);
    saveJson(schedulesFile, schedules);
    pushSchedulesToDevice();
    res.json({ ok: true });
});

router.get('/api/weather', async (req, res) => {
    try {
        const apiKey = 'Sq2lcRLPdizdJcpRH';
        const location = config.weatherLocation;

        const [nowRes, dailyRes, lifeRes] = await Promise.all([
            fetch(`https://api.seniverse.com/v3/weather/now.json?key=${apiKey}&location=${location}&language=en&unit=c`),
            fetch(`https://api.seniverse.com/v3/weather/daily.json?key=${apiKey}&location=${location}&language=en&unit=c&start=0&days=3`),
            fetch(`https://api.seniverse.com/v3/life/suggestion.json?key=${apiKey}&location=${location}&language=en`),
        ]);

        if (!nowRes.ok || !dailyRes.ok) {
            throw new Error('API fetch failed');
        }

        const nowData = await nowRes.json();
        const dailyData = await dailyRes.json();
        let lifeData = {};

        if (lifeRes.ok) {
            lifeData = await lifeRes.json();
        }

        res.json({
            now: nowData.results[0].now,
            daily: dailyData.results[0].daily,
            life: lifeData.results && lifeData.results[0] ? lifeData.results[0].suggestion : {},
            last_update: nowData.results[0].last_update,
            location: nowData.results[0].location,
        });
    } catch (error) {
        console.error('Weather API Error:', error);
        res.status(500).json({ error: 'Failed to fetch weather' });
    }
});

router.get('/api/sensor/history', (req, res) => {
    const requested = Number.parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requested) && requested > 0 ? requested : 200;

    res.json(buildRecentHistory(limit));
});

router.get('/api/sensor/daily', (req, res) => {
    const day = req.query.day === 'yesterday' ? 'yesterday' : 'today';
    res.json(buildDailyHistory(day));
});

/* ---- Knowledge graph ---- */
function classifyGroup(summary, keywords) {
    const text = (summary + ' ' + (keywords || []).join(' ')).toLowerCase();
    const techPatt = /技术|架构|代码|重构|api|服务器|部署|协议|算法|数据|系统|接口/;
    const resPatt  = /预算|资源|人力|成本|费用|资金|采购|时间/;
    const todoPatt = /待办|任务|完成|分配|跟进|实施|执行|交付/;

    if (techPatt.test(text)) return 'tech';
    if (resPatt.test(text))  return 'resource';
    if (todoPatt.test(text)) return 'todo';
    return 'other';
}

function calcInfoDensity(meeting) {
    const k = (meeting.keywords || []).length;
    const t = (meeting.todos || []).length;
    const digits = (meeting.transcript || '').replace(/\D/g, '').length;
    const raw = Math.min(1, (k * 0.15 + t * 0.25 + digits * 0.02));
    return Math.round(raw * 100) / 100;
}

router.get('/api/graph', (req, res) => {
    const nodes = meetings.map((m) => ({
        id: String(m.id),
        label: (m.summary || m.transcript || '会议片段').slice(0, 30),
        group: classifyGroup(m.summary, m.keywords),
        density: calcInfoDensity(m),
        time: m.time,
        keywords: m.keywords || [],
        summary: m.summary || '',
        env: m.env || null,
    }));

    /* --- Keyword edges (silver threads) --- */
    const keywordMap = new Map();
    nodes.forEach((n) => {
        n.keywords.forEach((kw) => {
            const lower = kw.toLowerCase();
            if (!keywordMap.has(lower)) keywordMap.set(lower, []);
            keywordMap.get(lower).push(n.id);
        });
    });

    const edgeMap = new Map();  // "src-tgt" → { weight, type }
    const addEdge = (src, tgt, w, type) => {
        const key = Number(src) < Number(tgt) ? `${src}-${tgt}` : `${tgt}-${src}`;
        const existing = edgeMap.get(key);
        if (!existing || w > existing.weight) {
            edgeMap.set(key, { source: key.split('-')[0], target: key.split('-')[1], weight: Math.min(w, 5), type });
        }
    };

    for (const [, nodeIds] of keywordMap) {
        for (let i = 0; i < nodeIds.length; i++) {
            for (let j = i + 1; j < nodeIds.length; j++) {
                const existing = edgeMap.get(`${nodeIds[i]}-${nodeIds[j]}`) || edgeMap.get(`${nodeIds[j]}-${nodeIds[i]}`);
                addEdge(nodeIds[i], nodeIds[j], (existing ? existing.weight : 0) + 1, 'keyword');
            }
        }
    }

    /* --- Semantic edges (dashed blue) — cosine similarity on embeddings --- */
    const withEmb = meetings.filter((m) => m.embedding && m.embedding.length > 0);
    for (let i = 0; i < withEmb.length; i++) {
        for (let j = i + 1; j < withEmb.length; j++) {
            const sim = cosineSimilarity(withEmb[i].embedding, withEmb[j].embedding);
            if (sim >= config.semanticEdgeThreshold) {
                const gap = Math.abs(withEmb[j].id - withEmb[i].id);
                const type = gap >= 2 ? 'semantic_dashed' : 'semantic';
                const weight = 1 + Math.round(sim * 4); // 1-5
                addEdge(String(withEmb[i].id), String(withEmb[j].id), weight, type);
            }
        }
    }

    /* --- Response edges (amber thick) — later todo answers earlier keyword --- */
    for (let i = 0; i < meetings.length; i++) {
        const earlier = meetings[i];
        const ekws = (earlier.keywords || []).map((k) => k.toLowerCase());
        if (ekws.length === 0) continue;

        for (let j = i + 1; j < meetings.length; j++) {
            const later = meetings[j];
            const todos = (later.todos || []).map((t) => t.toLowerCase());
            if (todos.length === 0) continue;

            const matched = ekws.filter((kw) => todos.some((td) => td.includes(kw)));
            if (matched.length > 0) {
                addEdge(String(earlier.id), String(later.id), Math.min(matched.length, 5), 'response');
            }
        }
    }

    const edges = Array.from(edgeMap.values())
        .filter((e) => !deletedEdges.has(`${e.source}-${e.target}`));

    res.json({ nodes, edges });
});

router.get('/api/runtime', (req, res) => {
    res.json({
        basePath,
        wsPath: wsRoute,
        sensorCount: sensorHistory.length,
    });
});

app.use(basePath || '/', router);

if (basePath !== '') {
    app.get('/', (req, res) => {
        res.redirect(`${basePath}/`);
    });
}

server.on('upgrade', (request, socket, head) => {
    const requestUrl = new URL(request.url, `http://${request.headers.host}`);

    if (requestUrl.pathname !== wsRoute) {
        socket.destroy();
        return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
    });
});

wss.on('connection', (ws, request) => {
    console.log(`Client connected: ${request.socket.remoteAddress || 'unknown'}`);
    sendTimeSync(ws);

    ws.on('message', (message) => {
        const msgStr = message.toString();
        console.log(`Received: ${msgStr}`);

        if (msgStr.startsWith('HELLO:')) {
            console.log(`Device hello detected: ${msgStr.trim()}`);
            ws.send(buildHelloAckMessage());
        }

        if (msgStr.startsWith('{') && msgStr.includes('"type"') && msgStr.includes('"sensor"')) {
            try {
                const data = JSON.parse(msgStr);

                if (data.type === 'sensor') {
                    addSensorRecord(data);
                }
            } catch (error) {
                console.error('Failed to parse sensor payload:', error);
            }
        }

        if (/^(WEATHER|TIME|MSG|ALARM):/.test(msgStr)) {
            sendToDevice(msgStr);
        }

        broadcastMessage(message);
    });

    ws.on('close', () => {
        console.log('Client disconnected');
    });

    ws.on('error', (error) => {
        console.error('WebSocket error:', error);
    });
});

/* ---------------- Device link (Air780EP transparent TCP) ----------------
 * Uplink frames from the STM32:
 *   [0xAA][0x55][type][len_lo][len_hi][payload][xor of type..payload]
 *   type 0x01 = text line, type 0x02 = 16 kHz / 16-bit / mono PCM
 * Downlink to the STM32 stays plain "CMD:payload\n" text lines. */

/* ---------------- Meetings & schedules (JSON file persistence) ---------------- */

const meetingsFile = path.join(__dirname, 'meetings.json');
const schedulesFile = path.join(__dirname, 'schedules.json');
const deletedEdgesFile = path.join(__dirname, 'deleted_edges.json');

function loadJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return fallback;
    }
}

function saveJson(file, data) {
    try {
        fs.writeFileSync(file, JSON.stringify(data, null, 2));
    } catch (error) {
        console.error(`Failed to save ${file}:`, error);
    }
}

const meetings = loadJson(meetingsFile, []);
const schedules = loadJson(schedulesFile, []);
const deletedEdges = new Set(loadJson(deletedEdgesFile, []));
let scheduleSequence = schedules.reduce((max, s) => Math.max(max, s.id), 0);

/* ---- Embedding & semantic utilities ---- */
async function getEmbedding(text) {
    if (!config.embeddingApiKey) return null;

    const input = String(text || '').slice(0, 512);
    if (!input.trim()) return null;

    try {
        const res = await fetch(`${config.embeddingBaseUrl}/embeddings`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${config.embeddingApiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: config.embeddingModel,
                input,
                encoding_format: 'float',
            }),
        });

        if (!res.ok) {
            console.error(`Embedding HTTP ${res.status}: ${await res.text()}`);
            return null;
        }

        const data = await res.json();
        return (data.data && data.data[0] && data.data[0].embedding) || null;
    } catch (e) {
        console.error('Embedding request failed:', e.message);
        return null;
    }
}

function cosineSimilarity(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na  += a[i] * a[i];
        nb  += b[i] * b[i];
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom === 0 ? 0 : dot / denom;
}

function pushSchedulesToDevice() {
    sendToDevice('SCHED:CLR');

    schedules.slice(0, 8).forEach((s) => {
        sendToDevice(`SCHED:ADD:${s.date}|${s.time}|${s.text}`);
    });
}

async function generateMinutes(transcript) {
    const prompt = '你是会议纪要助手。根据以下会议语音转写内容，输出严格的JSON（不要markdown代码块），'
        + '格式：{"summary":"一段话摘要","keywords":["关键词1","关键词2"],"todos":["待办1","待办2"]}。'
        + '摘要不超过120字；关键词3-5个；待办没有就给空数组。转写内容：\n' + transcript;

    const response = await fetch(`${config.llmBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${config.llmApiKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            model: config.llmModel,
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.3,
            response_format: { type: 'json_object' },
        }),
    });

    if (!response.ok) {
        throw new Error(`LLM HTTP ${response.status}: ${await response.text()}`);
    }

    const data = await response.json();
    const content = (data.choices?.[0]?.message?.content || '').replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(content);

    return {
        summary: String(parsed.summary || ''),
        keywords: Array.isArray(parsed.keywords) ? parsed.keywords.map(String) : [],
        todos: Array.isArray(parsed.todos) ? parsed.todos.map(String) : [],
    };
}

function formatMinutesForDevice(minutes) {
    const lines = [`【摘要】${minutes.summary}`];

    if (minutes.keywords.length > 0) {
        lines.push(`【关键词】${minutes.keywords.join('、')}`);
    }

    if (minutes.todos.length > 0) {
        lines.push('【待办】');
        minutes.todos.forEach((todo, i) => lines.push(`${i + 1}. ${todo}`));
    }

    /* Newlines escaped as literal "\n": the device line protocol is \n-delimited.
     * Device RX line buffer is 2048 bytes; leave headroom for the prefix. */
    let text = lines.join('\\n');

    if (Buffer.byteLength(text, 'utf8') > 1900) {
        text = `${[...text].slice(0, 600).join('')}...`;
    }

    return text;
}

const FRAME_SOF0 = 0xaa;
const FRAME_SOF1 = 0x55;
const FRAME_TYPE_TEXT = 0x01;
const FRAME_TYPE_AUDIO = 0x02;   // raw 16kHz PCM (legacy)
const FRAME_TYPE_ADPCM = 0x03;   // 8kHz IMA-ADPCM (compressed)
const FRAME_MAX_PAYLOAD = 4096;
const AUDIO_MAX_BYTES = 32 * 1024 * 1024;
const PCM_SAMPLE_RATE = 16000;
const ADPCM_SAMPLE_RATE = 16000; // device now sends 16kHz ADPCM (no downsampling)
const ASR_DEVICE_MAX_CHARS = 60; // device RX line buffer is 2048 bytes

let deviceSocket = null;
let deviceRxBuffer = Buffer.alloc(0);
let audioChunks = [];
let audioBytes = 0;
let audioIsAdpcm = false;
let audioIsPcm = false;    /* true = chunks already decoded into PCM */
let audioChunkCount = 0;     /* received chunk count for diagnostics */
let audioIdleTimer = null;
const AUDIO_IDLE_MS = 20000; // 20s fallback — REC:STOP triggers immediate finalize

/* Environment snapshots during recording — used for knowledge-graph halos */
let envAtRecStart = null;
let envAtRecStop  = null;

/* IMA ADPCM decoder — mirror of the STM32 encoder, continuous state per session. */
const ADPCM_STEP_TABLE = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
    50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
    253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
    1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
    3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442,
    11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const ADPCM_INDEX_TABLE = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];

function decodeAdpcmChunk(data, initPredictor, initStepIdx) {
    let predictor = initPredictor;
    let stepIndex = initStepIdx;
    const out = Buffer.alloc(data.length * 4); // 2 nibbles/byte, 2 bytes/sample
    let o = 0;

    for (let i = 0; i < data.length; i++) {
        const byte = data[i];

        for (const nibble of [byte & 0x0f, (byte >> 4) & 0x0f]) {
            const step = ADPCM_STEP_TABLE[stepIndex];
            let diff = step >> 3;

            if (nibble & 4) diff += step;
            if (nibble & 2) diff += step >> 1;
            if (nibble & 1) diff += step >> 2;

            predictor += (nibble & 8) ? -diff : diff;
            if (predictor > 32767) predictor = 32767;
            else if (predictor < -32768) predictor = -32768;

            stepIndex += ADPCM_INDEX_TABLE[nibble];
            if (stepIndex < 0) stepIndex = 0;
            else if (stepIndex > 88) stepIndex = 88;

            out.writeInt16LE(predictor, o);
            o += 2;
        }
    }

    return out.subarray(0, o);
}

function sendToDevice(line) {
    if (!deviceSocket || deviceSocket.destroyed) {
        return;
    }

    deviceSocket.write(line.endsWith('\n') ? line : `${line}\n`);
}

function buildWav(pcm, sampleRate) {
    const header = Buffer.alloc(44);

    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(1, 22); // mono
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcm.length, 40);

    return Buffer.concat([header, pcm]);
}

async function requestTranscription(wav) {
    const form = new FormData();

    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'record.wav');
    form.append('model', config.asrModel);

    const response = await fetch(`${config.asrBaseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.asrApiKey}` },
        body: form,
    });

    if (!response.ok) {
        throw new Error(`ASR HTTP ${response.status}: ${await response.text()}`);
    }

    const result = await response.json();
    return (result.text || '').trim();
}

async function finishAudioSession() {
    if (audioIdleTimer) {
        clearTimeout(audioIdleTimer);
        audioIdleTimer = null;
    }

    if (audioBytes === 0) {
        return;
    }

    const raw = Buffer.concat(audioChunks);
    const isAdpcm = audioIsAdpcm;
    const isPcm   = audioIsPcm;
    audioChunks = [];
    audioBytes = 0;
    audioIsPcm = false;

    /* New protocol: chunks already decoded → raw is PCM.
     * Legacy: raw is continuous ADPCM → decode globally. */
    const pcm = (isAdpcm && !isPcm) ? decodeAdpcmChunk(raw, 0, 0) : raw;
    const sampleRate = isAdpcm ? ADPCM_SAMPLE_RATE : PCM_SAMPLE_RATE;
    const wav = buildWav(pcm, sampleRate);
    const wavName = `rec_${Date.now()}.wav`;

    try {
        fs.mkdirSync(config.recordingsDir, { recursive: true });
        fs.writeFileSync(path.join(config.recordingsDir, wavName), wav);
        console.log(`Saved ${wavName} (${(pcm.length / (sampleRate * 2)).toFixed(1)}s of audio,`
            + ` ${audioChunkCount} chunks, ${isAdpcm ? 'ADPCM' : 'PCM'})`);
    } catch (error) {
        console.error('Failed to save recording:', error);
    }

    if (!config.asrApiKey) {
        console.warn('ASR_API_KEY not set, skipping transcription');
        sendToDevice('ASR:[ASR_API_KEY not set]');
        return;
    }

    let transcript;

    try {
        const text = await requestTranscription(wav);
        transcript = text.replace(/\s+/g, ' ').trim() || '(no speech detected)';
        const forDevice = [...transcript].slice(0, ASR_DEVICE_MAX_CHARS).join('');

        console.log(`ASR result: ${transcript}`);
        sendToDevice(`ASR:${forDevice}`);
        broadcastMessage(`ASR:${transcript}`);
    } catch (error) {
        console.error('ASR request failed:', error);
        sendToDevice('ASR:[recognition failed]');
        return;
    }

    try {
        const minutes = await generateMinutes(transcript);

        /* Snapshot environment at recording end */
        envAtRecStop = sensorHistory.length > 0
            ? { temp: sensorHistory[sensorHistory.length - 1].temp,
                hum:  sensorHistory[sensorHistory.length - 1].hum,
                time: new Date() }
            : null;

        /* Generate embedding for semantic search (non-blocking; stored if succeeds) */
        let embedding = null;
        try {
            embedding = await getEmbedding(transcript);
            if (embedding) console.log(`Embedding generated: ${embedding.length} dims`);
        } catch (e) {
            console.error('Embedding failed (non-fatal):', e.message);
        }

        const record = {
            id: meetings.length + 1,
            time: timeFormatter.format(new Date()),
            transcript,
            ...minutes,
            env: {
                start: envAtRecStart,
                end:   envAtRecStop,
            },
            embedding: embedding || undefined,
            audioFile: wavName,
        };

        meetings.push(record);
        saveJson(meetingsFile, meetings);

        const deviceText = formatMinutesForDevice(minutes);
        console.log(`Minutes: ${minutes.summary}`);
        sendToDevice(`MINUTES:${deviceText}`);
        broadcastMessage(`MINUTES:${minutes.summary}`);
    } catch (error) {
        console.error('LLM minutes failed:', error);
        sendToDevice('MINUTES:[minutes generation failed]');
    }
}

function handleDeviceText(text) {
    console.log(`[device] ${text}`);

    /* AUDIO:<seq>/<total>:<base64> — Base64-encoded ADPCM chunk from STM32.
     * ACK immediately so the device can send the next chunk. */
    const audioMatch = text.match(/^AUDIO:(\d+)\/(\d+):(.+)$/);
    if (audioMatch) {
        const seq = parseInt(audioMatch[1], 10);
        const total = parseInt(audioMatch[2], 10);

        /* Always ACK so the device doesn't retry endlessly. */
        sendToDevice(`ACK:${seq}`);

        /* Dedup: retransmitted chunks are silently skipped. */
        if (seq <= audioLastSeq) {
            return;
        }

        /* Gap detection: chunks arrived out-of-order. Missing ones are lost;
         * just log and continue — ADPCM will glitch but recover quickly. */
        if (seq > audioLastSeq + 1 && audioLastSeq >= 0) {
            console.log(`[audio] gap: expected ${audioLastSeq + 1}, got ${seq}`);
        }
        audioLastSeq = seq;

        try {
            const payload = Buffer.from(audioMatch[3], 'base64');
            handleDeviceAudio(payload, true); /* true = ADPCM */
        } catch (error) {
            console.error(`[audio] base64 decode failed for chunk ${seq}:`, error.message);
        }
        return;
    }

    if (text.startsWith('HELLO:')) {
        sendToDevice(buildHelloAckMessage());
    } else if (text === 'REC:START') {
        audioChunks = [];
        audioBytes = 0;
        audioIsAdpcm = true;
        audioIsPcm   = false;
        audioChunkCount = 0;
        audioLastSeq = -1;
        audioLevelBuffer = [];
        broadcastMessage('LEVEL:CLEAR');

        /* Snapshot environment at recording start */
        envAtRecStart = sensorHistory.length > 0
            ? { temp: sensorHistory[sensorHistory.length - 1].temp,
                hum:  sensorHistory[sensorHistory.length - 1].hum,
                time: new Date() }
            : null;

        console.log('[audio] session started');
    } else if (text.startsWith('REC:STOP')) {
        /* REC:STOP:<frames>:<bytes> — parse stats if present. */
        const parts = text.split(':');
        if (parts.length >= 3) {
            console.log(`[audio] device reports ${parts[2]} frames, ${parts[3]} bytes`);
        }
        broadcastMessage('LEVEL:END');
        finishAudioSession();
    } else if (text.startsWith('{') && text.includes('"sensor"')) {
        try {
            const data = JSON.parse(text);

            if (data.type === 'sensor') {
                addSensorRecord(data);
            }
        } catch (error) {
            console.error('Failed to parse sensor payload:', error);
        }
    }

    broadcastMessage(text);
}

function handleDeviceAudio(payload, isAdpcm) {
    /* New protocol: 3-byte state header + ADPCM data — decode immediately.
     * Each chunk is independently decodable; one lost frame = ~32 ms gap. */
    if (isAdpcm && payload.length > 3) {
        const statePredictor = payload.readInt16LE(0);
        const stateStepIdx   = payload[2];
        const adpcmData      = payload.subarray(3);

        try {
            const pcm = decodeAdpcmChunk(adpcmData, statePredictor, stateStepIdx);
            if (audioBytes + pcm.length > AUDIO_MAX_BYTES) return;
            audioIsAdpcm = true;
            audioIsPcm   = true;
            audioChunks.push(pcm);
            audioBytes  += pcm.length;

            /* Broadcast peak level for real-time waveform on web */
            broadcastLevel(calcAudioPeak(pcm));
        } catch (e) {
            console.error('[audio] chunk decode error:', e.message);
            return;
        }
    } else {
        // Legacy: raw ADPCM without state header
        if (audioBytes + payload.length > AUDIO_MAX_BYTES) return;
        audioIsAdpcm = isAdpcm;
        audioIsPcm   = false;
        audioChunks.push(payload);
        audioBytes  += payload.length;
    }

    audioChunkCount++;

    if (audioChunks.length % 8 === 0) {
        console.log(`[audio] rx ${audioBytes}B / ${audioChunks.length} chunks (chunk #${audioChunkCount})`);
    }

    if (audioIdleTimer) clearTimeout(audioIdleTimer);
    audioIdleTimer = setTimeout(() => {
        console.log('[audio] idle timeout, finalizing session');
        finishAudioSession();
    }, AUDIO_IDLE_MS);
}

function parseDeviceFrames() {
    while (true) {
        const sof = deviceRxBuffer.indexOf(FRAME_SOF0);

        if (sof < 0) {
            deviceRxBuffer = Buffer.alloc(0);
            return;
        }

        if (sof > 0) {
            deviceRxBuffer = deviceRxBuffer.subarray(sof);
        }

        if (deviceRxBuffer.length < 5) {
            return;
        }

        if (deviceRxBuffer[1] !== FRAME_SOF1) {
            deviceRxBuffer = deviceRxBuffer.subarray(1);
            continue;
        }

        const type = deviceRxBuffer[2];
        const length = deviceRxBuffer.readUInt16LE(3);

        /* Reject a false 0xAA55 inside audio data: type/length must be valid. */
        const typeOk = type === FRAME_TYPE_TEXT || type === FRAME_TYPE_AUDIO || type === FRAME_TYPE_ADPCM;
        if (!typeOk || length === 0 || length > FRAME_MAX_PAYLOAD) {
            deviceRxBuffer = deviceRxBuffer.subarray(1);
            continue;
        }

        if (deviceRxBuffer.length < 5 + length + 1) {
            return;
        }

        const payload = deviceRxBuffer.subarray(5, 5 + length);
        let checksum = type ^ deviceRxBuffer[3] ^ deviceRxBuffer[4];

        for (const byte of payload) {
            checksum ^= byte;
        }

        if (checksum !== deviceRxBuffer[5 + length]) {
            deviceRxBuffer = deviceRxBuffer.subarray(1); // step one byte, rescan
            continue;
        }

        if (type === FRAME_TYPE_TEXT) {
            handleDeviceText(payload.toString('utf8').trim());
        } else if (type === FRAME_TYPE_AUDIO) {
            handleDeviceAudio(Buffer.from(payload), false);
        } else if (type === FRAME_TYPE_ADPCM) {
            handleDeviceAudio(Buffer.from(payload), true);
        }

        deviceRxBuffer = deviceRxBuffer.subarray(5 + length + 1);
    }
}

const deviceServer = net.createServer((socket) => {
    const peer = socket.remoteAddress || 'unknown';
    const connectedAt = Date.now();
    let rxBytes = 0;
    console.log(`Device connected: ${peer}`);

    if (deviceSocket && !deviceSocket.destroyed) {
        deviceSocket.destroy();
    }

    deviceSocket = socket;
    deviceRxBuffer = Buffer.alloc(0);
    socket.setNoDelay(true);
    sendToDevice(buildTimeSyncMessage());
    pushSchedulesToDevice();

    socket.on('data', (chunk) => {
        rxBytes += chunk.length;
        deviceRxBuffer = Buffer.concat([deviceRxBuffer, chunk]);
        parseDeviceFrames();
    });

    socket.on('close', (hadError) => {
        console.log(`Device disconnected: ${peer} rx=${rxBytes}B dur=${Date.now() - connectedAt}ms hadError=${hadError}`);

        if (deviceSocket === socket) {
            deviceSocket = null;
        }
    });

    socket.on('error', (error) => {
        console.error(`Device socket error: ${peer} ${error.message} (rx=${rxBytes}B)`);
    });
});

deviceServer.listen(config.devicePort, config.host, () => {
    console.log(`Device TCP ready at ${config.host}:${config.devicePort}`);
});

if (config.timeSyncIntervalMs > 0) {
    setInterval(broadcastTimeSync, config.timeSyncIntervalMs);
    setInterval(() => sendToDevice(buildTimeSyncMessage()), config.timeSyncIntervalMs);
}

server.listen(config.port, config.host, () => {
    const httpBase = basePath === '' ? '/' : `${basePath}/`;

    console.log(`Server running at http://${config.host}:${config.port}${httpBase}`);
    console.log(`WebSocket ready at ws://${config.host}:${config.port}${wsRoute}`);
});
