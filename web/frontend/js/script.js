/**
 * 智能终端控制台 - 动效交互脚本
 * 包含3D倾斜效果、平滑动画和交互增强
 */

// ============================================
// WebSocket 连接管理
// ============================================
const connectBtn = document.getElementById('connectBtn');
const sendBtn = document.getElementById('sendBtn');
const msgInput = document.getElementById('msgInput');
const messagesDiv = document.getElementById('messages');
let ws;

const APP_CONFIG = window.APP_CONFIG || {};
const DETECTED_BASE_PATH = (() => {
    const pathname = window.location.pathname || '/';
    const trimmed = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    const lastSlash = trimmed.lastIndexOf('/');

    if (trimmed === '' || trimmed === '/index.html') {
        return '';
    }

    if (trimmed.endsWith('.html')) {
        return lastSlash > 0 ? trimmed.slice(0, lastSlash) : '';
    }

    return trimmed;
})();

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

function buildApiUrl(pathname) {
    const basePath = APP_CONFIG.basePath || DETECTED_BASE_PATH;
    return `${normalizeBasePath(basePath)}${normalizeRoute(pathname)}`;
}

function getDefaultWsUrl() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = APP_CONFIG.basePath || DETECTED_BASE_PATH;
    const wsPath = `${normalizeBasePath(basePath)}${normalizeRoute(APP_CONFIG.wsPath || '/ws')}`;
    return `${protocol}//${window.location.host}${wsPath}`;
}

// 初始化
document.addEventListener('DOMContentLoaded', () => {
    const addressInput = document.getElementById('serverAddress');
    if (addressInput && !addressInput.value.trim()) {
        addressInput.value = getDefaultWsUrl();
    }

    initTimePicker();
    initScheduleForm();
    initWaveform();
    initTiltEffect();
    initScrollAnimations();
    initMagneticButtons();
    initParticleBackground();
    
    // 默认激活日志卡片
    const logCard = document.getElementById('card-log');
    if (logCard) logCard.classList.add('active');
});

// WebSocket 连接
connectBtn.addEventListener('click', () => {
    const addressInput = document.getElementById('serverAddress');
    const address = addressInput.value.trim() || getDefaultWsUrl();
    
    if (connectBtn.textContent === '断开连接') {
        if (ws) ws.close();
        return;
    }

    if (ws) {
        ws.close();
    }

    try {
        ws = new WebSocket(address);

        ws.onopen = () => {
            updateStatus(true);
            appendMessage('Connected to ' + address, 'system');
            animateConnectionSuccess();
        };

        ws.onmessage = (event) => {
            processMessage(event.data);
        };

        ws.onclose = () => {
            updateStatus(false);
            appendMessage('Disconnected', 'system');
        };

        ws.onerror = (error) => {
            updateStatus(false);
            appendMessage('Error occurred', 'system');
            console.error(error);
        };
    } catch (e) {
        console.error(e);
        appendMessage('Init failed: ' + e.message, 'system');
    }
});

function updateStatus(isConnected) {
    const dot = document.getElementById('status-dot');
    const text = document.getElementById('status');
    const btn = document.getElementById('connectBtn');
    const devStatus = document.getElementById('device-status-text');

    if (isConnected) {
        text.textContent = '已连接';
        text.style.color = 'var(--success-green)';
        dot.style.background = 'var(--success-green)';
        btn.textContent = '断开连接';
        btn.style.background = 'linear-gradient(135deg, var(--error-red) 0%, #dc2626 100%)';
        dot.style.animation = 'ripple 2s ease-out infinite';
        if (devStatus) { devStatus.textContent = '在线'; devStatus.style.color = 'var(--success-green)'; }
    } else {
        text.textContent = '未连接';
        text.style.color = 'var(--text-secondary)';
        dot.style.background = 'var(--text-secondary)';
        btn.textContent = '连接';
        btn.style.background = '';
        dot.style.animation = 'none';
        if (devStatus) { devStatus.textContent = '离线'; devStatus.style.color = 'var(--text-secondary)'; }
    }
}

function animateConnectionSuccess() {
    const card = document.querySelector('.connection-card');
    if (card) {
        card.style.animation = 'pulse 0.5s ease-in-out';
        setTimeout(() => {
            card.style.animation = '';
        }, 500);
    }
}

function processMessage(data) {
    if (data instanceof Blob) {
        const reader = new FileReader();
        reader.onload = () => handleTextData(reader.result);
        reader.readAsText(data);
    } else {
        handleTextData(data);
    }
}

function handleTextData(text) {
    // Sensor JSON → dashboard cards
    try {
        const data = JSON.parse(text);
        if (data.type === 'sensor') {
            updateDashboard(data);
            return;
        }
    } catch (e) { /* not JSON */ }

    // ASR voice recognition result → highlighted
    if (text.startsWith('ASR:')) {
        const transcript = text.substring(4).trim();
        appendMessage(transcript, 'asr');
        return;
    }

    // Meeting minutes (LLM summary) → highlighted
    if (text.startsWith('MINUTES:')) {
        const summary = text.substring(8).trim();
        appendMessage(summary, 'minutes');
        return;
    }

    // LEVEL: value — audio waveform data
    if (text.startsWith('LEVEL:')) {
        const body = text.substring(6).trim();
        if (body === 'CLEAR') {
            clearWaveform();
        } else if (body === 'END') {
            endWaveform();
        } else {
            const peak = parseFloat(body);
            if (!isNaN(peak)) {
                pushWaveformLevel(peak);
                if (!waveformRecording) {
                    waveformRecording = true;
                    updateRecordingIndicator(true);
                    if (!waveformAnimId) animateWaveform();
                }
            }
        }
        return;
    }

    // REC:START / REC:STOP:frames:bytes → recording status
    if (text.startsWith('REC:START')) {
        appendMessage('🎙️ 开始录音', 'system');
        return;
    }
    if (text.startsWith('REC:STOP')) {
        const parts = text.split(':');
        if (parts.length >= 3) {
            appendMessage(`✅ 上传完成 — ${parts[2]} 帧, ${(parts[3] / 1000).toFixed(1)} KB`, 'system');
        } else {
            appendMessage('✅ 上传完成', 'system');
        }
        return;
    }

    // Default: raw server message
    appendMessage(text, 'server');
}

function updateDashboard(data) {
    if (data.temp !== undefined) {
        const el = document.querySelector('#card-temp .value');
        if(el) {
            animateValueChange(el, data.temp + '°C');
            pulseCard('card-temp');
        }
        if (chartModes['temp'] === 'realtime') updateChart(tempChart, data.temp);
    }
    if (data.hum !== undefined) {
        const el = document.querySelector('#card-hum .value');
        if(el) {
            animateValueChange(el, data.hum + '%');
            pulseCard('card-hum');
        }
        if (chartModes['hum'] === 'realtime') updateChart(humChart, data.hum);
    }
}

function animateValueChange(element, newValue) {
    element.style.transform = 'scale(1.2)';
    element.style.opacity = '0.5';
    setTimeout(() => {
        element.textContent = newValue;
        element.style.transform = 'scale(1)';
        element.style.opacity = '1';
    }, 150);
}

function pulseCard(id) {
    const card = document.getElementById(id);
    if(card) {
        card.classList.add('active');
        card.style.transform = 'scale(1.02)';
        setTimeout(() => {
            card.classList.remove('active');
            card.style.transform = '';
        }, 300);
    }
}

function updateChart(chart, val, customTime = null) {
    if (!chart) return;
    
    // 如果传入了 customTime 则用它，否则获取当前时间
    const now = customTime || new Date().toLocaleTimeString('en-US', {hour12:false, hour:'2-digit', minute:'2-digit', second:'2-digit'});
    
    const labels = chart.data.labels;
    const data = chart.data.datasets[0].data;
    
    // 扩大图表容量，目前设定为容纳 15 分钟的 5s 数据 (约 180个数据点)
    if (labels.length > 180) {
        labels.shift();
        data.shift();
    }
    
    labels.push(now);
    data.push(val);
    
    // 固定纵轴比例，使整数值变化更明显且防止图表随极小波动而产生剧烈缩放
    const minVal = Math.min(...data);
    const maxVal = Math.max(...data);
    
    // 动态调整比例尺逻辑：不再死锁在10的跨度
    // 如果数据本身波动大，就自然放开范围；如果数据波动极小（比如一直全是25，或者25到26），则至少保证上下有2度的缓冲，使得曲线居中且网格疏密舒适。
    const padding = 5;

    chart.options.scales.y.suggestedMin = Math.floor(minVal - padding);
    chart.options.scales.y.suggestedMax = Math.ceil(maxVal + padding);

    chart.update();
}

// 发送消息
sendBtn.addEventListener('click', sendMessage);
msgInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') sendMessage();
});

function sendMessage() {
    if (ws && ws.readyState === WebSocket.OPEN) {
        const msg = msgInput.value;
        if (msg.trim()) {
            ws.send(msg);
            appendMessage(msg, 'me');
            msgInput.value = '';
            
            // 输入框动画
            msgInput.style.transform = 'scale(0.98)';
            setTimeout(() => msgInput.style.transform = '', 100);
        }
    } else {
        showToast('请先连接服务器');
    }
}

function appendMessage(text, type = 'server') {
    const msg = document.createElement('div');

    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    if (type === 'asr') {
        // Voice recognition result — prominent speech bubble
        msg.className = 'message-bubble from-asr';
        msg.innerHTML = `<span class="asr-icon">🎤</span>`
                      + `<span class="asr-text">${escapeHtml(text)}</span>`
                      + `<span class="message-time">${timeStr}</span>`;
    } else if (type === 'minutes') {
        // LLM meeting minutes — structured card
        msg.className = 'message-bubble from-minutes';
        // Convert escaped newlines and format sections
        const formatted = escapeHtml(text)
            .replace(/\\n/g, '<br>')
            .replace(/【(.+?)】/g, '<span class="minutes-section">【$1】</span>');
        msg.innerHTML = `<span class="minutes-icon">📋</span>`
                      + `<span class="minutes-text">${formatted}</span>`
                      + `<span class="message-time">${timeStr}</span>`;
    } else {
        let className = 'message-bubble';
        if (type === 'me') className += ' from-me';
        else if (type === 'system') className += ' from-system';
        else className += ' from-server';
        msg.className = className;
        msg.innerHTML = `${escapeHtml(text)} <span class="message-time">${timeStr}</span>`;
    }

    messagesDiv.appendChild(msg);
    messagesDiv.scrollTop = messagesDiv.scrollHeight;

    // Hover animation
    msg.addEventListener('mouseenter', () => {
        msg.style.transform = 'scale(1.02) translateX(5px)';
    });
    msg.addEventListener('mouseleave', () => {
        msg.style.transform = '';
    });
}

// Basic XSS prevention
function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// ============================================
// Tab 切换
// ============================================
let weatherInterval = null;
let scheduleInterval = null;
let minutesInterval = null;

window.switchMainTab = function(tabId, navItem) {
    // 隐藏所有tab
    document.querySelectorAll('.main-tab').forEach(el => {
        el.classList.remove('active');
        el.style.opacity = '0';
    });

    // 显示目标tab
    const targetTab = document.getElementById(tabId);
    targetTab.classList.add('active');

    // 淡入动画
    setTimeout(() => {
        targetTab.style.opacity = '1';
    }, 50);

    // 更新导航项
    if (navItem) {
        document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
        navItem.classList.add('active');
    }

    // 天气自动刷新
    if (tabId === 'tab-weather') {
        fetchWeather();
        if (!weatherInterval) {
            weatherInterval = setInterval(fetchWeather, 600000);
        }
    } else {
        if (weatherInterval) {
            clearInterval(weatherInterval);
            weatherInterval = null;
        }
    }

    // 日程自动刷新
    if (tabId === 'tab-schedule') {
        loadSchedules();
        if (!scheduleInterval) {
            scheduleInterval = setInterval(loadSchedules, 30000);
        }
    } else {
        if (scheduleInterval) {
            clearInterval(scheduleInterval);
            scheduleInterval = null;
        }
    }

    // 知识图谱 — 每次打开都重新加载数据
    if (tabId === 'tab-graph') {
        setTimeout(() => {
            initGraphCanvas();
            if (graphCy) {
                graphCy.resize();
                graphCy.fit(undefined, 40);
            }
            loadGraphData();
        }, 200);
    } else {
        // Close detail panel when leaving graph tab
        closeDetailPanel();
    }

    // 会议纪要自动刷新
    if (tabId === 'tab-minutes') {
        loadMeetings();
        setTimeout(resizeWaveform, 100); // canvas visible after tab switch
        if (!minutesInterval) {
            minutesInterval = setInterval(loadMeetings, 10000);
        }
    } else {
        if (minutesInterval) {
            clearInterval(minutesInterval);
            minutesInterval = null;
        }
    }
};

// ============================================
// Weather 天气功能
// ============================================
async function fetchWeather() {
    try {
        const res = await fetch(buildApiUrl('/api/weather'));
        const rootData = await res.json();
        
        if (!rootData.now || !rootData.daily) throw new Error('Incomplete Data');
        
        const now = rootData.now;
        const daily = rootData.daily;
        const life = rootData.life || {};
        const location = rootData.location;

        // Hero Section
        if(location) {
            animateTextChange(document.getElementById('w-city'), location.name);
        }
        animateTextChange(document.getElementById('w-temp'), now.temperature);
        animateTextChange(document.getElementById('w-text'), now.text);
        
        if(daily.length > 0) {
            animateTextChange(document.getElementById('w-high'), daily[0].high);
            animateTextChange(document.getElementById('w-low'), daily[0].low);
        }

        // Forecast List
        const listContainer = document.getElementById('forecast-container');
        listContainer.innerHTML = '';
        
        daily.forEach((day, index) => {
            const dateObj = new Date(day.date);
            const dayName = index === 0 ? '今天' : dateObj.toLocaleDateString('zh-CN', { weekday: 'short' });
            const icon = getWeatherIcon(day.code_day);
            
            const item = document.createElement('div');
            item.className = 'forecast-item';
            item.style.animationDelay = `${index * 0.1}s`;
            item.innerHTML = `
                <span class="f-day">${dayName}</span>
                <span class="f-icon">${icon}</span>
                <div class="f-temp">
                    <span class="low">${day.low}°</span>
                    <div style="width: 40px; height: 4px; background: linear-gradient(90deg, #cbd5e1, var(--primary-blue)); border-radius:2px; align-self:center; opacity:0.5;"></div>
                    <span class="high">${day.high}°</span>
                </div>
            `;
            listContainer.appendChild(item);
        });

        // Grid Details
        const today = daily[0];
        animateTextChange(document.getElementById('w-hum'), today.humidity + '%');
        animateTextChange(document.getElementById('w-wind-dir'), today.wind_direction);
        animateTextChange(document.getElementById('w-wind-sc'), today.wind_scale);
        animateTextChange(document.getElementById('w-wind-spd'), today.wind_speed + ' km/h');
        animateTextChange(document.getElementById('w-precip'), today.rainfall);

        if (life.dressing) {
            animateTextChange(document.getElementById('w-life'), life.dressing.brief);
        }

    } catch (e) {
        console.error("Weather Error:", e);
        document.getElementById('w-text').textContent = "Weather Unavailable";
    }
}

function animateTextChange(element, newValue) {
    if (!element) return;
    element.style.opacity = '0';
    element.style.transform = 'translateY(10px)';
    setTimeout(() => {
        element.textContent = newValue;
        element.style.opacity = '1';
        element.style.transform = 'translateY(0)';
    }, 200);
}

function getWeatherIcon(code) {
    code = parseInt(code);
    if (code <= 3) return '☀️';
    if (code <= 9) return '☁️';
    if (code <= 19) return '🌧️';
    if (code <= 25) return '❄️';
    if (code <= 29) return '🌫️';
    return '🌫️';
}

// ============================================
// Device 设备控制
// ============================================
async function syncDeviceData() {
    try {
        if(!checkConnection()) return;
        
        const wTextEl = document.getElementById('w-text');
        const wTempEl = document.getElementById('w-temp');
        
        let wText = wTextEl ? String(wTextEl.textContent).trim() : 'Clear';
        let wTemp = wTempEl ? String(wTempEl.textContent).trim() : '25';

        wText = wText.replace(/[^\x00-\x7F]/g, "");
        
        if(wText === '--' || !wText) wText = 'Cloudy';
        if(wTemp === '--' || !wTemp) wTemp = '24';

        const wCity = document.getElementById('w-city') ? String(document.getElementById('w-city').textContent).trim() : 'City';
        const wHigh = document.getElementById('w-high') ? String(document.getElementById('w-high').textContent).trim() : '0';
        const wLow  = document.getElementById('w-low')  ? String(document.getElementById('w-low').textContent).trim()  : '0';
        const wHum  = document.getElementById('w-hum')  ? String(document.getElementById('w-hum').textContent).replace('%','').trim() : '0';

        const weatherStr = `${wCity}|${wText}|${wTemp}|${wHigh}|${wLow}|${wHum}`;
        const msg = `WEATHER:${weatherStr}\n`;
        
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(msg);
            
            const now = new Date();
            const pad = (n) => n.toString().padStart(2, '0');
            const timeStr = `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
            const timeMsg = `TIME:${timeStr}\n`;
            
            setTimeout(() => {
                 ws.send(timeMsg);
                 appendMessage(`Sent: ${timeMsg.trim()}`, 'me');
            }, 200);

            appendMessage(`Sent: ${msg.trim()}`, 'me');
            console.log("Device Sync Sent:", msg);
            
            showToast('同步成功！');
        } else {
             console.error("Device Sync Failed: WS not ready");
             appendMessage("Error: Disconnected", 'system');
        }
    } catch (e) {
        console.error("Sync JS Error:", e);
        appendMessage("Sync Error: " + e.message, 'system');
    }
}

function checkConnection() {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        showToast('设备未连接');
        return false;
    }
    return true;
}

function showToast(message) {
    const toast = document.createElement('div');
    toast.style.cssText = `
        position: fixed;
        top: 24px;
        left: 50%;
        transform: translateX(-50%) translateY(-100px);
        background: linear-gradient(135deg, var(--primary-blue) 0%, var(--primary-purple) 100%);
        color: white;
        padding: 14px 28px;
        border-radius: 50px;
        font-weight: 600;
        font-size: 14px;
        box-shadow: 0 8px 30px rgba(99, 102, 241, 0.3);
        z-index: 9999;
        transition: all 0.4s cubic-bezier(0.68, -0.55, 0.265, 1.55);
        backdrop-filter: blur(10px);
    `;
    toast.textContent = message;
    document.body.appendChild(toast);
    
    setTimeout(() => {
        toast.style.transform = 'translateX(-50%) translateY(0)';
    }, 100);
    
    setTimeout(() => {
        toast.style.transform = 'translateX(-50%) translateY(-100px)';
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 400);
    }, 2500);
}

// ============================================
// Schedule & Meeting Minutes 日程与会议纪要
// ============================================
async function loadSchedules() {
    try {
        const res = await fetch(buildApiUrl('/api/schedule'));
        const list = await res.json();
        const tbody = document.getElementById('schedList');
        if (!tbody) return;
        tbody.innerHTML = list.length ? '' : '<tr><td class="muted-text">暂无日程</td></tr>';
        list.forEach(s => {
            const tr = document.createElement('tr');
            tr.innerHTML = `<td>${s.date} ${s.time}</td><td>${s.text}</td><td></td>`;
            const btn = document.createElement('button');
            btn.className = 'btn-del';
            btn.textContent = '删除';
            btn.onclick = async () => {
                await fetch(buildApiUrl(`/api/schedule/${s.id}`), { method: 'DELETE' });
                loadSchedules();
            };
            tr.lastChild.appendChild(btn);
            tbody.appendChild(tr);
        });
    } catch (e) {
        console.error('Load schedules error:', e);
    }
}

const MEETINGS_PER_PAGE = 5;
let meetingsAll = [];
let meetingsPage = 0;

function renderMeetingPage() {
    const box = document.getElementById('meetingList');
    const pager = document.getElementById('meetingPager');
    if (!box || !pager) return;

    const total = meetingsAll.length;
    const totalPages = Math.max(1, Math.ceil(total / MEETINGS_PER_PAGE));
    if (meetingsPage >= totalPages) meetingsPage = totalPages - 1;
    if (meetingsPage < 0) meetingsPage = 0;

    const start = meetingsPage * MEETINGS_PER_PAGE;
    const page = meetingsAll.slice(start, start + MEETINGS_PER_PAGE);

    if (total === 0) {
        box.innerHTML = '暂无纪要';
        box.className = 'muted-text';
        pager.style.display = 'none';
        return;
    }

    box.className = '';
    box.innerHTML = '';
    page.forEach(m => {
        const div = document.createElement('div');
        div.className = 'meeting-item';
        div.style.position = 'relative';
        const hasAudio = !!m.audioFile;
        div.innerHTML =
            `<button class="meeting-del-btn" data-id="${m.id}" title="删除此纪要">✕</button>` +
            (hasAudio ? `<button class="meeting-play-btn" data-id="${m.id}" title="播放录音" style="position:absolute;top:10px;right:40px;width:24px;height:24px;border:none;border-radius:50%;background:rgba(99,102,241,0.1);color:#6366f1;font-size:11px;cursor:pointer;display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity 0.2s,background 0.2s;">▶</button>` : '') +
            `<div class="meeting-time">${m.time}</div>` +
            `<div class="meeting-summary">${m.summary}</div>` +
            `<div>${(m.keywords || []).map(k => `<span class="kw-tag">${k}</span>`).join('')}</div>` +
            `${(m.todos || []).map((t, i) => `<div class="todo-item">☐ ${i + 1}. ${t}</div>`).join('')}`;
        div.querySelector('.meeting-del-btn').onclick = async (e) => {
            e.stopPropagation();
            if (!confirm(`删除纪要 #${m.id}？\n"${m.summary.slice(0, 40)}"`)) return;
            await deleteMeeting(m.id);
        };
        if (hasAudio) {
            div.querySelector('.meeting-play-btn').onclick = (e) => {
                e.stopPropagation();
                playMeetingAudio(m.id);
            };
        }
        box.appendChild(div);
    });

    pager.style.display = 'flex';
    document.getElementById('pagerInfo').textContent =
        `${meetingsPage + 1} / ${totalPages}  (共 ${total} 条)`;
    document.getElementById('pagerPrev').disabled = meetingsPage <= 0;
    document.getElementById('pagerNext').disabled = meetingsPage >= totalPages - 1;
}

window.changePage = function(delta) {
    meetingsPage += delta;
    renderMeetingPage();
};

async function loadMeetings() {
    try {
        const res = await fetch(buildApiUrl('/api/meetings'));
        meetingsAll = await res.json();
        meetingsPage = 0;
        renderMeetingPage();
    } catch (e) {
        console.error('Load meetings error:', e);
    }
}

async function deleteMeeting(id) {
    try {
        const res = await fetch(buildApiUrl(`/api/meetings/${id}`), { method: 'DELETE' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        showToast(`纪要 #${id} 已删除`);
        loadMeetings();
        if (graphCy) loadGraphData();
    } catch (e) {
        console.error('Delete meeting error:', e);
        showToast(`删除失败: ${e.message}`);
    }
}

/* Play meeting audio recording */
const audioPlayer = document.getElementById('audioPlayer');
let audioPlayingId = null;

window.playMeetingAudio = function(id) {
    if (!audioPlayer) return;
    const url = buildApiUrl(`/api/meetings/${id}/audio`);

    if (audioPlayingId === id && !audioPlayer.paused) {
        audioPlayer.pause();
        audioPlayingId = null;
        updatePlayButtons();
        return;
    }

    audioPlayer.src = url;
    audioPlayer.play().then(() => {
        audioPlayingId = id;
        updatePlayButtons();
    }).catch((e) => {
        console.error('Audio play error:', e);
        showToast('播放失败: 该录音文件不存在');
        audioPlayingId = null;
        updatePlayButtons();
    });

    audioPlayer.onended = () => {
        audioPlayingId = null;
        updatePlayButtons();
    };

    audioPlayer.onerror = () => {
        audioPlayingId = null;
        updatePlayButtons();
        showToast('播放失败: 音频格式错误');
    };
};

function updatePlayButtons() {
    document.querySelectorAll('.meeting-play-btn').forEach(btn => {
        const mid = parseInt(btn.dataset.id);
        if (mid === audioPlayingId && audioPlayer && !audioPlayer.paused) {
            btn.textContent = '⏸';
            btn.style.background = 'rgba(99,102,241,0.3)';
        } else {
            btn.textContent = '▶';
            btn.style.background = '';
        }
    });
    // Also update detail panel button
    const detailBtn = document.getElementById('detailPlayBtn');
    if (detailBtn) {
        const mid = parseInt(detailBtn.dataset.id);
        if (mid === audioPlayingId && audioPlayer && !audioPlayer.paused) {
            detailBtn.textContent = '⏸ 暂停';
        } else {
            detailBtn.textContent = '▶ 播放录音';
        }
    }
}

function initScheduleForm() {
    const form = document.getElementById('schedForm');
    if (!form) return;
    form.onsubmit = async (e) => {
        e.preventDefault();
        const dateEl = document.getElementById('schedDate');
        const timeEl = document.getElementById('schedTime');
        const textEl = document.getElementById('schedText');
        if (!dateEl || !timeEl || !textEl) return;
        await fetch(buildApiUrl('/api/schedule'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                date: dateEl.value,
                time: timeEl.value,
                text: textEl.value,
            }),
        });
        textEl.value = '';
        loadSchedules();
        showToast('日程已添加并下发');
    };
}

// ============================================
// View 视图切换
// ============================================
let tempChart, humChart;
let chartsInitialized = false;
let chartModes = { 'temp': 'realtime', 'hum': 'realtime' };

window.switchView = function(viewId) {
    // 隐藏所有视图
    document.querySelectorAll('.content-view').forEach(el => {
        el.classList.remove('active');
        el.style.opacity = '0';
    });
    
    // 显示目标视图
    const targetView = document.getElementById(viewId);
    targetView.classList.add('active');
    setTimeout(() => {
        targetView.style.opacity = '1';
    }, 50);
    
    // 更新卡片状态
    document.querySelectorAll('.sensor-card').forEach(el => el.classList.remove('active'));
    
    let cardId;
    if (viewId === 'view-temp') cardId = 'card-temp';
    else if (viewId === 'view-hum') cardId = 'card-hum';
    else if (viewId === 'view-log') cardId = 'card-log';
    
    if (cardId) {
        const card = document.getElementById(cardId);
        card.classList.add('active');
        card.style.transform = 'scale(1.02)';
        setTimeout(() => card.style.transform = '', 200);
    }

    if (!chartsInitialized) {
        initCharts();
        chartsInitialized = true;
        fetchSensorHistory();
    }
};

async function fetchSensorHistory() {
    try {
        const res = await fetch(buildApiUrl('/api/sensor/history?limit=180'));
        if (!res.ok) throw new Error('Network response was not ok');
        const historyData = await res.json();
        
        historyData.forEach(row => {
            if (row.temp !== null) updateChart(tempChart, row.temp, row.time);
            if (row.hum !== null) updateChart(humChart, row.hum, row.time);
        });
        console.log("Sensor history loaded.");
    } catch (error) {
        console.error("Failed to load sensor history:", error);
    }
}

window.changeChartMode = async function(viewId, mode, btnElement) {
    // 切换按钮样式
    const controls = btnElement.parentElement.querySelectorAll('button');
    controls.forEach(btn => {
        btn.style.background = 'transparent';
        btn.style.color = '#475569';
    });
    btnElement.style.background = 'var(--primary-blue)';
    btnElement.style.color = 'white';

    // 确定对应的图标系
    const chartType = viewId.replace('view-', '');
    chartModes[chartType] = mode;
    
    const chartMap = {
        'temp': tempChart,
        'hum': humChart
    };
    const chart = chartMap[chartType];
    
    // 清空当前图表数据，增加平滑过渡动画体验
    const container = chart.canvas.parentElement;
    container.style.transition = 'opacity 0.3s ease';
    container.style.opacity = '0';
    
    setTimeout(async () => {
        chart.data.labels = [];
        chart.data.datasets[0].data = [];
        chart.update('none');

        if (mode === 'realtime') {
            // 请求最近记录
            try {
                const res = await fetch(buildApiUrl('/api/sensor/history?limit=180'));
                const historyData = await res.json();
                historyData.forEach(row => {
                    if (row[chartType] !== null) {
                        updateChart(chart, row[chartType], row.time);
                    }
                });
            } catch(e) { console.error(e); }
        } else {
            // 请求全天/昨天记录
            try {
                const res = await fetch(buildApiUrl(`/api/sensor/daily?day=${mode}`));
                const dailyData = await res.json();
                dailyData.forEach(row => {
                    if (row[chartType] !== null) {
                        // 对于历史趋势无需受180个限制，直接push进chart
                        chart.data.labels.push(row.time);
                        chart.data.datasets[0].data.push(row[chartType]);
                    }
                });
                // 重新计算Y轴范围
                if(chart.data.datasets[0].data.length > 0) {
                    const dataArr = chart.data.datasets[0].data;
                    const minVal = Math.min(...dataArr);
                    const maxVal = Math.max(...dataArr);

                    const padding = 5;
                    chart.options.scales.y.suggestedMin = Math.floor(minVal - padding);
                    chart.options.scales.y.suggestedMax = Math.ceil(maxVal + padding);
                }
                chart.update('none');
            } catch(e) { console.error(e); }
        }
        
        // 恢复透明度完成动画
        container.style.opacity = '1';
    }, 300);
};

function initCharts() {
    const commonOptions = {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
            legend: { display: false },
            tooltip: {
                backgroundColor: 'rgba(255, 255, 255, 0.95)',
                titleColor: '#1e293b',
                bodyColor: '#475569',
                borderColor: 'rgba(0,0,0,0.1)',
                borderWidth: 1,
                padding: 12,
                cornerRadius: 12,
                displayColors: false,
                callbacks: {
                    label: function(context) {
                        return context.parsed.y;
                    }
                }
            }
        },
        scales: {
            y: {
                grid: {
                    borderDash: [6, 6],
                    color: 'rgba(0,0,0,0.04)',
                    drawBorder: false
                },
                beginAtZero: false,
                grace: '10%',
                ticks: {
                    color: '#94a3b8',
                    font: { size: 11 },
                    stepSize: 1,
                    precision: 0
                }
            },
            x: {
                grid: { display: false },
                ticks: {
                    color: '#94a3b8',
                    font: { size: 11 },
                    maxRotation: 0
                }
            }
        },
        elements: {
            line: {
                tension: 0.5,
                borderWidth: 3,
                cubicInterpolationMode: 'default'
            },
            point: {radius: 0, hoverRadius: 6, hitRadius: 20 }
        },
        interaction: {
            intersect: false,
            mode: 'index'
        }
    };

    // 温度图表
    const ctxTemp = document.getElementById('tempChart').getContext('2d');
    const tempGradient = ctxTemp.createLinearGradient(0, 0, 0, 400);
    tempGradient.addColorStop(0, 'rgba(249, 115, 22, 0.2)');
    tempGradient.addColorStop(1, 'rgba(249, 115, 22, 0)');
    
    tempChart = new Chart(ctxTemp, {
        type: 'line',
        data: {
            labels: [],
            datasets: [{
                label: 'Temperature (°C)',
                data: [],
                borderColor: '#f97316',
                backgroundColor: tempGradient,
                fill: true,
                clip: false
            }]
        },
        options: commonOptions
    });

    // 湿度图表
    const ctxHum = document.getElementById('humChart').getContext('2d');
    const humGradient = ctxHum.createLinearGradient(0, 0, 0, 400);
    humGradient.addColorStop(0, 'rgba(6, 182, 212, 0.2)');
    humGradient.addColorStop(1, 'rgba(6, 182, 212, 0)');
    
    humChart = new Chart(ctxHum, {
        type: 'line',
        data: {
            labels: [],
            datasets: [{
                label: 'Humidity (%)',
                data: [],
                borderColor: '#06b6d4',
                backgroundColor: humGradient,
                fill: true,
                clip: false
            }]
        },
        options: commonOptions
    });

}

// ============================================
// Time Picker — removed (no buzzer hardware)
// ============================================
function initTimePicker() {
    // Alarm feature disabled: no buzzer on current hardware.
}

// ============================================
// 3D Tilt Effect 3D倾斜效果
// ============================================
function initTiltEffect() {
    // 针对移动端/触摸屏优化：禁用3D倾斜效果
    // 如果设备不支持鼠标悬停(hover: none)或屏幕宽度小于1024px(平板/手机)
    const isTouch = window.matchMedia("(hover: none)").matches;
    const isSmallScreen = window.innerWidth <= 1024;
    
    if (isTouch || isSmallScreen) return;

    const cards = document.querySelectorAll('.sensor-card, .glass-panel, .device-card');
    
    cards.forEach(card => {
        card.addEventListener('mousemove', handleTilt);
        card.addEventListener('mouseleave', resetTilt);
    });
}

function handleTilt(e) {
    const card = e.currentTarget;
    const rect = card.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const centerX = rect.width / 2;
    const centerY = rect.height / 2;

    // 根据卡片大小调整倾斜系数，大板块倾斜更小（进一步收敛大板块倾斜度）
    const isLargePanel = rect.width > 500 || rect.height > 400;
    const tiltDivisor = isLargePanel ? 250 : 25;
    const translateZ = isLargePanel ? 1 : 5;

    const rotateX = (y - centerY) / tiltDivisor;
    const rotateY = (centerX - x) / tiltDivisor;

    card.style.transform = `perspective(1000px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) translateZ(${translateZ}px)`;
    card.style.transition = 'transform 0.15s ease-out';
    
    // 添加光泽效果（大板块更淡）
    const shineOpacity = isLargePanel ? 0.15 : 0.25;
    const shine = `radial-gradient(circle at ${x}px ${y}px, rgba(255,255,255,${shineOpacity}) 0%, transparent 50%)`;
    card.style.backgroundImage = shine;
}

function resetTilt(e) {
    const card = e.currentTarget;
    card.style.transform = 'perspective(1000px) rotateX(0) rotateY(0) translateZ(0)';
    card.style.transition = 'transform 0.4s cubic-bezier(0.4, 0, 0.2, 1)';
    card.style.backgroundImage = '';
}

// ============================================
// Scroll Animations 滚动动画
// ============================================
function initScrollAnimations() {
    const observerOptions = {
        threshold: 0.1,
        rootMargin: '0px 0px -50px 0px'
    };
    
    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                entry.target.style.opacity = '1';
                entry.target.style.transform = 'translateY(0)';
            }
        });
    }, observerOptions);
    
    document.querySelectorAll('.glass-panel, .sensor-card').forEach(el => {
        el.style.opacity = '0';
        el.style.transform = 'translateY(20px)';
        el.style.transition = 'opacity 0.6s ease-out, transform 0.6s ease-out';
        observer.observe(el);
    });
}

// ============================================
// Magnetic Buttons 磁性按钮效果
// ============================================
function initMagneticButtons() {
    const buttons = document.querySelectorAll('.btn-primary, .btn-icon, .btn-sm');
    
    buttons.forEach(btn => {
        btn.addEventListener('mousemove', (e) => {
            const rect = btn.getBoundingClientRect();
            const x = e.clientX - rect.left - rect.width / 2;
            const y = e.clientY - rect.top - rect.height / 2;
            
            btn.style.transform = `translate(${x * 0.2}px, ${y * 0.2}px)`;
        });
        
        btn.addEventListener('mouseleave', () => {
            btn.style.transform = '';
        });
    });
}

// ============================================
// Particle Background 粒子背景
// ============================================
function initParticleBackground() {
    // 创建浮动粒子
    const particleCount = 20;
    
    for (let i = 0; i < particleCount; i++) {
        createParticle();
    }
}

function createParticle() {
    const particle = document.createElement('div');
    const size = Math.random() * 4 + 2;
    const colors = ['rgba(99, 102, 241, 0.2)', 'rgba(168, 85, 247, 0.15)', 'rgba(6, 182, 212, 0.15)'];
    const color = colors[Math.floor(Math.random() * colors.length)];
    
    particle.style.cssText = `
        position: fixed;
        width: ${size}px;
        height: ${size}px;
        background: ${color};
        border-radius: 50%;
        pointer-events: none;
        z-index: -1;
        left: ${Math.random() * 100}vw;
        top: ${Math.random() * 100}vh;
        animation: floatParticle ${Math.random() * 10 + 10}s linear infinite;
        animation-delay: ${Math.random() * 5}s;
    `;
    
    document.body.appendChild(particle);
}

// 添加粒子动画样式
const particleStyle = document.createElement('style');
particleStyle.textContent = `
    @keyframes floatParticle {
        0% {
            transform: translateY(100vh) rotate(0deg);
            opacity: 0;
        }
        10% {
            opacity: 1;
        }
        90% {
            opacity: 1;
        }
        100% {
            transform: translateY(-100vh) rotate(720deg);
            opacity: 0;
        }
    }
`;
document.head.appendChild(particleStyle);

// ============================================
// Audio Waveform 音频波形可视化
// ============================================
const WAVEFORM_MAX_POINTS = 400;
let waveformData = [];
let waveformRecording = false;
let waveformAnimId = null;
let waveformCanvas = null;
let waveformCtx = null;
let waveformDpr = 1;

function initWaveform() {
    waveformCanvas = document.getElementById('waveformCanvas');
    if (!waveformCanvas) return;
    waveformCtx = waveformCanvas.getContext('2d');
    resizeWaveform();
    window.addEventListener('resize', resizeWaveform);
    drawWaveform();
}

function resizeWaveform() {
    if (!waveformCanvas) return;
    waveformDpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = waveformCanvas.getBoundingClientRect();
    waveformCanvas.width = rect.width * waveformDpr;
    waveformCanvas.height = rect.height * waveformDpr;
    waveformCtx.setTransform(1, 0, 0, 1, 0, 0);
    waveformCtx.scale(waveformDpr, waveformDpr);
}

function pushWaveformLevel(peak) {
    if (waveformData.length >= WAVEFORM_MAX_POINTS) {
        waveformData.shift();
    }
    waveformData.push(Math.min(1, Math.max(0, peak)));
}

function clearWaveform() {
    waveformData = [];
    waveformRecording = true;
    updateRecordingIndicator(true);
    if (!waveformAnimId) {
        animateWaveform();
    }
}

function endWaveform() {
    waveformRecording = false;
    updateRecordingIndicator(false);
    // Keep the last waveform visible
}

function updateRecordingIndicator(active) {
    const indicator = document.getElementById('waveform-rec-indicator');
    if (indicator) {
        indicator.style.display = active ? 'flex' : 'none';
    }
}

function animateWaveform() {
    drawWaveform();
    if (waveformRecording || waveformData.length > 0) {
        waveformAnimId = requestAnimationFrame(animateWaveform);
    } else {
        waveformAnimId = null;
    }
}

function drawWaveform() {
    if (!waveformCanvas || !waveformCtx) return;
    const ctx = waveformCtx;
    const w = waveformCanvas.width / waveformDpr;
    const h = waveformCanvas.height / waveformDpr;

    ctx.clearRect(0, 0, w, h);

    // Background grid lines
    ctx.strokeStyle = 'rgba(99, 102, 241, 0.06)';
    ctx.lineWidth = 1;
    for (let y = 0; y < h; y += h / 8) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
    }

    // Center baseline
    ctx.strokeStyle = 'rgba(99, 102, 241, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (waveformData.length === 0) {
        // Idle placeholder
        ctx.fillStyle = 'rgba(148, 163, 184, 0.5)';
        ctx.font = '14px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText('等待录音...', w / 2, h / 2 + 5);
        return;
    }

    const barWidth = Math.max(2, w / waveformData.length);
    const barGap = Math.max(0, barWidth * 0.2);
    const drawWidth = barWidth - barGap;

    // Gradient: blue → purple
    const grad = ctx.createLinearGradient(0, h, 0, 0);
    grad.addColorStop(0, '#6366f1');
    grad.addColorStop(0.5, '#818cf8');
    grad.addColorStop(1, '#a855f7');

    ctx.fillStyle = grad;

    for (let i = 0; i < waveformData.length; i++) {
        const x = i * barWidth;
        const barH = waveformData[i] * h * 0.9;
        const y = (h - barH) / 2;

        // Rounded top
        ctx.beginPath();
        const r = Math.min(drawWidth / 2, 2);
        ctx.moveTo(x, y + r);
        ctx.arcTo(x, y, x + drawWidth, y, r);
        ctx.arcTo(x + drawWidth, y, x + drawWidth, y + barH, r);
        ctx.lineTo(x + drawWidth, y + barH);
        ctx.lineTo(x, y + barH);
        ctx.closePath();
        ctx.fill();
    }

    // Recording glow indicator
    if (waveformRecording) {
        ctx.fillStyle = 'rgba(239, 68, 68, 0.9)';
        ctx.beginPath();
        ctx.arc(w - 16, 16, 5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(239, 68, 68, 0.3)';
        ctx.beginPath();
        ctx.arc(w - 16, 16, 10, 0, Math.PI * 2);
        ctx.fill();
    }
}

// ============================================
// Knowledge Graph 知识图谱
// ============================================
let graphCy = null;

const GROUP_COLORS = {
    tech:     { fill: '#22d3ee', glow: '#06b6d4' },   // cyan
    resource: { fill: '#fb923c', glow: '#ea580c' },   // orange
    todo:     { fill: '#a855f7', glow: '#7c3aed' },   // purple
    other:    { fill: '#94a3b8', glow: '#64748b' },   // slate
};

/* Map temperature (Celsius) to halo hue — blue at 20°C, red at 30°C */
function tempToHaloColor(temp) {
    if (temp == null) return 'rgba(148,163,184,0.4)';
    const t = Math.max(18, Math.min(32, temp));
    const ratio = (t - 18) / 14; // 0=18°C→blue, 1=32°C→red
    const r = Math.round(99  + ratio * 140);
    const g = Math.round(132 + (1 - ratio) * 80 - ratio * 100);
    const b = Math.round(241 - ratio * 180);
    return `rgba(${r},${g},${b},0.7)`;
}

/* Build environmental narrative text */
function buildEnvNarrative(env) {
    if (!env || !env.end || env.end.temp == null) return '';

    const t = env.end.temp;
    const h = env.end.hum;
    const tStart = env.start ? env.start.temp : null;
    const hStart = env.start ? env.start.hum  : null;

    let parts = [];
    parts.push(`🌡️ 录制时 ${t}°C`);
    if (tStart != null) {
        const dt = (t - tStart).toFixed(1);
        if (dt > 0.3) parts.push(`↑${dt}°C`);
        else if (dt < -0.3) parts.push(`↓${Math.abs(dt)}°C`);
    }
    parts.push(`· 💧 ${h}%`);
    if (hStart != null) {
        const dh = h - hStart;
        if (dh > 3) parts.push(`↑${dh}%`);
        else if (dh < -3) parts.push(`↓${Math.abs(dh)}%`);
    }

    // Narrative
    if (t > 28) parts.push('· 偏热');
    else if (t < 20) parts.push('· 偏冷');
    if (h < 35) parts.push('· 干燥');
    else if (h > 70) parts.push('· 潮湿');

    return parts.join(' ');
}

/* One-time Cy instance creation (called first time graph tab is opened). */
function initGraphCanvas() {
    const container = document.getElementById('graphContainer');
    if (!container || graphCy) return;

    try {
        graphCy = cytoscape({
            container,
            elements: [],
            style: [
                {
                    selector: 'node',
                    style: {
                        'background-color': 'data(color)',
                        'width': 'data(size)',
                        'height': 'data(size)',
                        'label': 'data(label)',
                        'font-size': '10px',
                        'color': '#cbd5e1',
                        'text-valign': 'bottom',
                        'text-halign': 'center',
                        'text-margin-y': 6,
                        'text-wrap': 'ellipsis',
                        'text-max-width': '80px',
                        'border-width': function(ele) { return ele.data('env') ? 3 : 2; },
                        'border-color': function(ele) {
                            return ele.data('env') ? ele.data('haloColor') : ele.data('glow');
                        },
                        'border-opacity': function(ele) { return ele.data('env') ? 0.9 : 0.6; },
                        'background-opacity': function(ele) { return ele.data('env') ? 0.85 : 1; },
                        'transition-property': 'width,height,border-width,border-opacity,background-opacity',
                        'transition-duration': 200,
                    },
                },
                /* Keyword edges — thin silver threads */
                {
                    selector: 'edge[type="keyword"]',
                    style: {
                        'width': 'mapData(weight, 1, 5, 0.5, 2.5)',
                        'line-color': 'rgba(148,163,184,0.25)',
                        'curve-style': 'bezier',
                        'opacity': 0.5,
                        'transition-property': 'line-color,width,opacity',
                        'transition-duration': 300,
                    },
                },
                /* Semantic edges — dashed blue, cross-meeting insight */
                {
                    selector: 'edge[type="semantic"], edge[type="semantic_dashed"]',
                    style: {
                        'width': 'mapData(weight, 1, 5, 0.8, 2.8)',
                        'line-color': 'rgba(56,189,248,0.45)',
                        'line-style': 'dashed',
                        'line-dash-pattern': [8, 4],
                        'curve-style': 'bezier',
                        'opacity': 0.55,
                        'transition-property': 'line-color,width,opacity',
                        'transition-duration': 300,
                    },
                },
                /* Response edges — amber bold, demand→response link */
                {
                    selector: 'edge[type="response"]',
                    style: {
                        'width': 'mapData(weight, 1, 5, 1.5, 4)',
                        'line-color': 'rgba(251,191,36,0.6)',
                        'curve-style': 'bezier',
                        'opacity': 0.7,
                        'transition-property': 'line-color,width,opacity',
                        'transition-duration': 300,
                    },
                },
                /* Fallback for edges without type */
                {
                    selector: 'edge',
                    style: {
                        'width': 'mapData(weight, 1, 5, 0.5, 2.5)',
                        'line-color': 'rgba(148,163,184,0.25)',
                        'curve-style': 'bezier',
                        'opacity': 0.5,
                    },
                },
                { selector: 'node:selected', style: { 'border-width': 3, 'border-opacity': 1, 'border-color': '#fff' } },
                { selector: 'node.highlight', style: { 'border-width': 3, 'border-opacity': 1, 'border-color': '#fbbf24' } },
                { selector: 'node.dimmed', style: { 'opacity': 0.15 } },
                { selector: 'edge.highlight', style: { 'line-color': '#fbbf24', 'width': 3, 'opacity': 0.9 } },
                { selector: 'edge.dimmed', style: { 'opacity': 0.05 } },
            ],
        });

        // Hover → tooltip
        const tooltip = document.getElementById('graphTooltip');
        graphCy.on('mouseover', 'node', (evt) => {
            const node = evt.target;
            const g = GROUP_COLORS[node.data('group')] || GROUP_COLORS.other;
            const envNarr = buildEnvNarrative(node.data('env'));
            tooltip.innerHTML =
                `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">`
              + `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${g.fill};box-shadow:0 0 8px ${g.glow};"></span>`
              + `<strong>${escapeHtml(node.data('label'))}</strong></div>`
              + `<div style="font-size:11px;color:#94a3b8;">🕐 ${node.data('time')}</div>`
              + `<div style="font-size:11px;color:#94a3b8;">📊 信息密度: ${node.data('density').toFixed(2)}</div>`
              + (envNarr ? `<div style="font-size:11px;color:#fbbf24;margin-top:2px;">${escapeHtml(envNarr)}</div>` : '')
              + `<div style="font-size:11px;color:#94a3b8;">🏷️ ${escapeHtml(node.data('keywords'))}</div>`
              + `<div style="font-size:11px;color:#cbd5e1;margin-top:4px;line-height:1.4;">${escapeHtml(node.data('summary').slice(0, 80))}…</div>`;
            tooltip.style.display = 'block';
        });
        graphCy.on('mousemove', 'node', (evt) => {
            tooltip.style.left = (evt.originalEvent.offsetX + 20) + 'px';
            tooltip.style.top  = (evt.originalEvent.offsetY - 20) + 'px';
        });
        graphCy.on('mouseout', 'node', () => { tooltip.style.display = 'none'; });

        // Click node → show detail panel
        graphCy.on('tap', 'node', (evt) => {
            const node = evt.target;
            graphCy.elements().removeClass('highlight dimmed');
            showNodeDetail(node);
            // Highlight connected
            const connected = node.closedNeighborhood();
            graphCy.elements().difference(connected).addClass('dimmed');
            connected.nodes().addClass('highlight');
            connected.edges().addClass('highlight');
        });

        // Click edge → select for potential deletion
        graphCy.on('tap', 'edge', (evt) => {
            const edge = evt.target;
            graphCy.elements().removeClass('highlight dimmed');
            edge.addClass('highlight');
            edge.connectedNodes().addClass('highlight');
            graphCy.elements().difference(edge.connectedNodes().union(edge)).addClass('dimmed');
            // Show edge actions
            showEdgeActions(edge);
        });

        // Click background → deselect all
        graphCy.on('tap', (evt) => {
            if (evt.target === graphCy) {
                graphCy.elements().removeClass('highlight dimmed');
                closeDetailPanel();
                hideEdgeActions();
            }
        });

        // Right-click node → quick delete
        graphCy.on('cxttap', 'node', (evt) => {
            const node = evt.target;
            const label = (node.data('label') || '').slice(0, 30);
            if (confirm(`删除节点 "${label}"？\n此操作不可撤销。`)) {
                deleteMeetingGraph(node);
            }
        });

        // Right-click edge → quick delete
        graphCy.on('cxttap', 'edge', (evt) => {
            const edge = evt.target;
            const srcLabel = (edge.source().data('label') || '').slice(0, 20);
            const tgtLabel = (edge.target().data('label') || '').slice(0, 20);
            if (confirm(`删除连线？\n"${srcLabel}" ↔ "${tgtLabel}"\n可在图谱页面底部"重置连线"恢复。`)) {
                deleteEdge(edge);
            }
        });

        window.addEventListener('resize', () => { if (graphCy) graphCy.resize(); });
    } catch (e) {
        console.error('Graph init error:', e);
        document.getElementById('graphStats').textContent = '加载失败';
    }
}

/* Load or reload graph data — called every time the tab is opened. */
async function loadGraphData() {
    if (!graphCy) return;

    try {
        const res = await fetch(buildApiUrl('/api/graph'));
        const data = await res.json();

        if (!data.nodes || data.nodes.length === 0) {
            document.getElementById('graphStats').textContent = '暂无数据';
            graphCy.elements().remove();
            return;
        }

        document.getElementById('graphStats').textContent =
            `${data.nodes.length} 节点 · ${data.edges.length} 连线`;

        const elements = [];
        data.nodes.forEach((n) => {
            const c = GROUP_COLORS[n.group] || GROUP_COLORS.other;
            const size = 18 + n.density * 42;
            const envTemp = (n.env && n.env.end) ? n.env.end.temp : null;
            elements.push({ data: {
                id: n.id, label: n.label, group: n.group, density: n.density,
                time: n.time, summary: n.summary, keywords: n.keywords.join(', '),
                size, color: c.fill, glow: c.glow,
                env: n.env || null, haloColor: tempToHaloColor(envTemp),
            }});
        });
        data.edges.forEach((e) => {
            elements.push({ data: {
                id: `${e.source}-${e.target}`, source: e.source,
                target: e.target, weight: e.weight, type: e.type || 'keyword',
            }});
        });

        graphCy.elements().remove();
        graphCy.add(elements);
        graphCy.layout({
            name: 'cose', animate: true, animationDuration: 600,
            gravity: 0.4, nodeRepulsion: 6000, idealEdgeLength: 150,
            edgeElasticity: 0.3, numIter: 1500,
        }).run();
        graphCy.fit(undefined, 40);
    } catch (e) {
        console.error('Graph load error:', e);
        document.getElementById('graphStats').textContent = '加载失败';
    }
}

function searchGraphNode() {
    if (!graphCy) return;
    const q = document.getElementById('graphSearch').value.trim().toLowerCase();
    if (!q) { resetGraphView(); return; }

    graphCy.elements().removeClass('highlight dimmed');
    const matched = graphCy.nodes().filter((n) => {
        const text = (n.data('label') + ' ' + n.data('keywords') + ' ' + n.data('summary')).toLowerCase();
        return text.includes(q);
    });

    if (matched.length === 0) {
        showToast('未找到匹配节点');
        return;
    }

    graphCy.elements().difference(matched).addClass('dimmed');
    matched.addClass('highlight');
    matched.connectedEdges().addClass('highlight');
    document.getElementById('graphStats').textContent =
        `搜索 "${q}" — ${matched.length} 个匹配节点`;
}

function resetGraphView() {
    if (!graphCy) return;
    graphCy.elements().removeClass('highlight dimmed');
    graphCy.fit(undefined, 60);
    document.getElementById('graphSearch').value = '';
    closeDetailPanel();
}

async function deleteMeetingGraph(node) {
    const id = node.id();
    const label = (node.data('label') || '').slice(0, 40);
    if (!confirm(`删除纪要 #${id}？\n"${label}"\n图谱中此节点及关联连线将被移除。`)) return;

    try {
        const res = await fetch(buildApiUrl(`/api/meetings/${id}`), { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        showToast(`纪要 #${id} 已删除`);
        closeDetailPanel();
        // Remove from graph immediately
        node.remove();
        if (graphCy) graphCy.elements().removeClass('highlight dimmed');
        const delBtn = document.getElementById('graphDelBtn');
        if (delBtn) delBtn.style.display = 'none';
        document.getElementById('graphStats').textContent =
            `${graphCy.nodes().length} 节点 · ${graphCy.edges().length} 连线`;
        // Refresh meeting list in background
        loadMeetings();
    } catch (e) {
        console.error('Delete error:', e);
        showToast('删除失败');
    }
}

/* ---- Node Detail Panel ---- */
function showNodeDetail(node) {
    const panel = document.getElementById('graphDetailPanel');
    const body  = document.getElementById('detailBody');
    const title = document.getElementById('detailTitle');
    if (!panel || !body) return;

    const d = node.data();
    const g = GROUP_COLORS[d.group] || GROUP_COLORS.other;
    const envNarr = buildEnvNarrative(d.env);

    title.textContent = (d.label || '节点').slice(0, 40);
    body.innerHTML =
        `<div style="display:flex;align-items:center;gap:8px;">
            <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:${g.fill};box-shadow:0 0 8px ${g.glow};"></span>
            <span style="color:#94a3b8;font-size:12px;">${d.group === 'tech' ? '🔧 技术' : d.group === 'resource' ? '📦 资源' : d.group === 'todo' ? '✅ 待办' : '📌 其他'}</span>
        </div>
        <div style="font-size:12px;color:#64748b;">🕐 ${d.time}</div>
        <div style="font-size:12px;color:#64748b;">📊 信息密度: ${d.density.toFixed(2)}</div>
        ${envNarr ? `<div style="font-size:12px;color:#fbbf24;background:rgba(251,191,36,0.08);padding:8px 12px;border-radius:8px;">🌡️ ${escapeHtml(envNarr)}</div>` : ''}
        <div style="background:rgba(255,255,255,0.04);padding:12px;border-radius:8px;line-height:1.6;color:#cbd5e1;">${escapeHtml(d.summary)}</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;">${(d.keywords || '').split(', ').filter(Boolean).map(k => `<span class="kw-tag">${escapeHtml(k)}</span>`).join('')}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button id="detailPlayBtn" data-id="${d.id}" onclick="playMeetingAudio(${d.id})"
                style="padding:8px 16px;border:1px solid rgba(99,102,241,0.4);border-radius:8px;
                background:rgba(99,102,241,0.1);color:#a5b4fc;cursor:pointer;font-size:13px;transition:all 0.2s;">
                ▶ 播放录音
            </button>
            <button onclick="focusGraphNode('${d.id}')"
                style="padding:8px 16px;border:1px solid rgba(251,191,36,0.4);border-radius:8px;
                background:rgba(251,191,36,0.1);color:#fbbf24;cursor:pointer;font-size:13px;transition:all 0.2s;">
                🔍 聚焦
            </button>
            <button onclick="deleteDetailNode('${d.id}')"
                style="padding:8px 16px;border:1px solid rgba(239,68,68,0.4);border-radius:8px;
                background:rgba(239,68,68,0.1);color:#fca5a5;cursor:pointer;font-size:13px;transition:all 0.2s;">
                🗑 删除
            </button>
        </div>`;

    panel.style.display = 'flex';
    updatePlayButtons();

    // Resize graph to accommodate panel
    setTimeout(() => { if (graphCy) graphCy.resize(); }, 350);
}

function closeDetailPanel() {
    const panel = document.getElementById('graphDetailPanel');
    if (panel) panel.style.display = 'none';
    hideEdgeActions();
    setTimeout(() => { if (graphCy) graphCy.resize(); }, 350);
}

window.focusGraphNode = function(nodeId) {
    if (!graphCy) return;
    const node = graphCy.getElementById(nodeId);
    if (!node || node.length === 0) return;
    graphCy.elements().removeClass('highlight dimmed');
    graphCy.animate({ fit: { eles: node, padding: 100 }, center: { eles: node }, zoom: 1.5 });
    node.addClass('highlight');
    node.connectedEdges().addClass('highlight');
    node.connectedEdges().connectedNodes().addClass('highlight');
};

window.deleteDetailNode = function(nodeId) {
    if (!graphCy) return;
    const node = graphCy.getElementById(nodeId);
    if (!node || node.length === 0) return;
    deleteMeetingGraph(node);
};

/* ---- Edge Actions ---- */
let selectedEdgeId = null;

function showEdgeActions(edge) {
    selectedEdgeId = edge.id();
    const delBtn = document.getElementById('graphDelBtn');
    if (delBtn) {
        delBtn.textContent = '删除连线';
        delBtn.style.display = '';
        delBtn.style.background = 'var(--warning-yellow)';
        delBtn.dataset.edgeId = edge.id();
    }
}

function hideEdgeActions() {
    selectedEdgeId = null;
    const delBtn = document.getElementById('graphDelBtn');
    if (delBtn) {
        delBtn.textContent = '删除节点';
        delBtn.style.display = 'none';
        delBtn.style.background = 'var(--error-red)';
        delete delBtn.dataset.edgeId;
    }
}

async function deleteEdge(edge) {
    const sourceId = edge.source().id();
    const targetId = edge.target().id();
    try {
        const res = await fetch(buildApiUrl(`/api/graph/edges/${sourceId}/${targetId}`), { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        edge.remove();
        hideEdgeActions();
        showToast('连线已删除（可点击"重置连线"恢复）');
        document.getElementById('graphStats').textContent =
            `${graphCy.nodes().length} 节点 · ${graphCy.edges().length} 连线`;
    } catch (e) {
        console.error('Edge delete error:', e);
        showToast('删除连线失败');
    }
}

window.resetAllEdges = async function() {
    if (!confirm('恢复所有已删除的连线？图谱将重新计算所有连线。')) return;
    try {
        const res = await fetch(buildApiUrl('/api/graph/edges/reset'), { method: 'POST' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        showToast('连线已重置');
        loadGraphData();
    } catch (e) {
        console.error('Reset edges error:', e);
        showToast('重置失败');
    }
};

/* Update delete button click handler to handle edge deletion */
window.deleteSelectedNode = function() {
    if (!graphCy) return;
    const delBtn = document.getElementById('graphDelBtn');
    const edgeId = delBtn ? delBtn.dataset.edgeId : null;

    if (edgeId) {
        const edge = graphCy.getElementById(edgeId);
        if (edge && edge.length > 0) {
            deleteEdge(edge);
        }
        return;
    }

    const nodeId = delBtn ? delBtn.dataset.nodeId : null;
    if (!nodeId) return;
    const node = graphCy.getElementById(nodeId);
    if (!node || node.length === 0) return;
    deleteMeetingGraph(node);
};

// ============================================
// 输入框焦点效果
// ============================================
document.querySelectorAll('input[type="text"]').forEach(input => {
    input.addEventListener('focus', () => {
        input.parentElement.style.transform = 'scale(1.02)';
    });
    
    input.addEventListener('blur', () => {
        input.parentElement.style.transform = '';
    });
});

// ============================================
// 导航项点击波纹效果
// ============================================
document.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', function(e) {
        const ripple = document.createElement('span');
        const rect = this.getBoundingClientRect();
        const size = Math.max(rect.width, rect.height);
        const x = e.clientX - rect.left - size / 2;
        const y = e.clientY - rect.top - size / 2;
        
        ripple.style.cssText = `
            position: absolute;
            width: ${size}px;
            height: ${size}px;
            left: ${x}px;
            top: ${y}px;
            background: rgba(99, 102, 241, 0.2);
            border-radius: 50%;
            transform: scale(0);
            animation: rippleEffect 0.6s ease-out;
            pointer-events: none;
        `;
        
        this.style.position = 'relative';
        this.style.overflow = 'hidden';
        this.appendChild(ripple);
        
        setTimeout(() => ripple.remove(), 600);
    });
});

// 添加波纹动画
const rippleAnimation = document.createElement('style');
rippleAnimation.textContent = `
    @keyframes rippleEffect {
        to {
            transform: scale(2);
            opacity: 0;
        }
    }
`;
document.head.appendChild(rippleAnimation);
