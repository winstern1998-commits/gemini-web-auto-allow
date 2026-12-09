# VPS 实时分发与自动更新部署指南

参考 `gemini-web-mutiagent` 的同机反代架构，本仓库提供零依赖的 `server/serve_userscript.py` 分发服务。部署后只需在浏览器打开一次 VPS 链接安装，后续在 VPS 上执行 `git pull`（或配置定时同步）即可让 Tampermonkey 自动检测并更新，无需手动复制粘贴 JS 代码。

## 端口分配建议
- `127.0.0.1:8765`：`http_only-sandbox-bridge`（保持不变）
- `127.0.0.1:8766`：`gemini-web-mutiagent`（`/swarm*`、`/board*`，保持不变）
- `127.0.0.1:8767`：`gemini-web-auto-allow`（`/autoallow*`）

## 1. 在 VPS 克隆仓库

```bash
git clone https://github.com/winstern1998-commits/gemini-web-auto-allow.git /opt/gemini-web-auto-allow
```

## 2. 配置 Caddy 反代（`/etc/caddy/Caddyfile`）

在现有站点块中新增 `handle /autoallow*` 分支：

```caddy
bridge.example.com:2087 {
    tls /etc/caddy/caddy.crt /etc/caddy/caddy.key

    handle /autoallow* {
        reverse_proxy 127.0.0.1:8767
    }

    handle /swarm* {
        reverse_proxy 127.0.0.1:8766 {
            flush_interval -1
        }
    }

    handle /board* {
        reverse_proxy 127.0.0.1:8766 {
            flush_interval -1
        }
    }

    handle {
        reverse_proxy 127.0.0.1:8765 {
            flush_interval -1
        }
    }
}
```

校验并重载 Caddy：
```bash
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
```

## 3. 配置 Systemd 常驻服务（`/etc/systemd/system/gemini-autoallow.service`）

```ini
[Unit]
Description=gemini-web-auto-allow Userscript Distribution Server
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/gemini-web-auto-allow
ExecStart=/usr/bin/python3 /opt/gemini-web-auto-allow/server/serve_userscript.py   --host 127.0.0.1   --port 8767   --public-url https://bridge.example.com:2087
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

启用并启动服务：
```bash
systemctl daemon-reload
systemctl enable --now gemini-autoallow
systemctl status gemini-autoallow --no-pager
```

## 4. 开启 VPS 自动拉取（可选，实现全自动热更新）

`serve_userscript.py` 每次请求都会实时读取磁盘文件并下发 `Cache-Control: no-store`，因此 `git pull` 后**无需重启服务**。可添加一条 cron 每 5 分钟自动拉取最新代码：

```bash
(crontab -l 2>/dev/null; echo "*/5 * * * * cd /opt/gemini-web-auto-allow && git pull --ff-only >/dev/null 2>&1") | crontab -
```

## 5. 浏览器一键安装与自动更新

1. 浏览器直接访问：`https://<YOUR_DOMAIN>/autoallow/userscript.user.js`
2. Tampermonkey 会自动弹出安装界面，点击**安装 / 覆盖**即可。
3. 服务端会自动将脚本头部的 `@updateURL` 改写为 `/autoallow/userscript.meta.js`、将 `@downloadURL` 改写为 `/autoallow/userscript.user.js`。
4. 之后每次仓库发布新 `@version` 且 VPS 完成 `git pull`，在 Tampermonkey 面板点一下「检查脚本更新」（或等待自动周期检查）即可无痛更新。

## 快速验证（`curl`）

```bash
BASE="https://bridge.example.com:2087"
curl -sS "$BASE/autoallow/health"
curl -sS "$BASE/autoallow/userscript.meta.js"
```
