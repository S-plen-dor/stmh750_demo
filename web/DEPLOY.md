# 云服务器部署（真 4G 上云）

DTU 直连云服务器公网 IP，不再经过免费 frp。以下以 Ubuntu 云服务器为例。

## 1. 买服务器
- 阿里云/腾讯云学生机，1核2G 足够，~10 元/月
- 系统选 **Ubuntu 22.04**
- 记下**公网 IP**
- **安全组放行入站端口**：`3000`(TCP，网页) 和 `3100`(TCP，设备) —— 这一步最容易忘，忘了 DTU 连不上

## 2. 装 Node.js（服务器上执行）
```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
node -v          # 确认 v20.x
```

## 3. 传代码
把 `web` 传上去，但**必须排除 node_modules**——sqlite3 是原生编译模块，Windows 编的二进制在 Linux 会崩，服务器上重装。
本地（git-bash / WSL）打包排除后再传：
```bash
tar czf web.tar.gz --exclude=node_modules web
scp web.tar.gz root@你的公网IP:/root/
# 然后到服务器上解压：
ssh root@你的公网IP "mkdir -p /root/meeting-web && tar xzf /root/web.tar.gz -C /root/meeting-web --strip-components=1"
```

## 4. 装依赖并放行防火墙（服务器上）
```bash
cd /root/meeting-web/backend
npm install
# Ubuntu 自带 ufw 防火墙时：
sudo ufw allow 3000/tcp
sudo ufw allow 3100/tcp
```

## 5. 填密钥并用 pm2 守护运行（关掉 SSH 也不停）
密钥不再写在 config.js 里，改由 `start.sh` 注入（该文件已被 .gitignore 忽略，不会进代码库）。
先确认 `backend/start.sh` 里的 `ASR_API_KEY` / `LLM_API_KEY` 是你自己的有效 key，然后：
```bash
chmod +x start.sh
sudo npm install -g pm2
pm2 start ./start.sh --name meeting   # 必须跑 start.sh，直接 pm2 start server.js 会导致 key 为空
pm2 save
pm2 logs meeting          # 看实时日志，等价于本地黑窗口
```

## 6. 改 DTU（合宙 DTU 平台 → 网络通道参数）
- 服务器地址：**你的公网 IP**（纯 IP，不带 http://）
- 端口：**3100**
- 类型 TCP、心跳包关、其余不变 → 保存 → 模块断电重启

## 7. 验证
- `pm2 logs meeting` 出现 `Device connected` + `[device] HELLO:H750`
- 屏幕时间自动校准
- 录音 → 出 `Saved / ASR result / Minutes`，这次持续音频流不会再被断
- 网页：`http://你的公网IP:3000` 和 `.../schedule.html`

## 备注
- Lolia 的 HTTP 隧道(#1259)不再需要，网页直接用公网 IP 访问；想保留域名可把 www.splendor.asia 的 DNS A 记录指向公网 IP
- 密钥已从 config.js 剥离，改由 `backend/start.sh`（本地为 `start.bat`）用环境变量注入，两者均被 .gitignore 忽略，不会入库/外传
- ⚠️ 早期版本把 key 明文写在 config.js 里，可能已泄露：请到硅基流动 / DeepSeek 后台**作废旧 key、重新生成**，再填进 start.sh
