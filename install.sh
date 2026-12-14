#!/bin/bash
# 兵牌战役 · 在线联机服务器 一键安装（Ubuntu / Debian / Alibaba Cloud Linux）
# 用法：bash 安装服务.sh [端口]    默认端口 8737
set -e
DIR=$(cd "$(dirname "$0")" && pwd)
PORT=${1:-8737}
if ! command -v node >/dev/null 2>&1; then
  echo "正在安装 Node.js…"
  if command -v apt-get >/dev/null 2>&1; then sudo apt-get update -y && sudo apt-get install -y nodejs
  elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y nodejs
  elif command -v yum >/dev/null 2>&1; then sudo yum install -y nodejs
  fi
fi
NODE=$(command -v node || true)
if [ -z "$NODE" ]; then echo "没装上 Node.js，请手动安装 Node 18 以上版本后再运行本脚本"; exit 1; fi
V=$($NODE -p "process.versions.node.split('.')[0]")
if [ "$V" -lt 18 ]; then echo "Node.js 版本是 $($NODE -v)，太旧了，需要 18 以上（建议系统镜像选 Ubuntu 24.04）"; exit 1; fi
sudo tee /etc/systemd/system/bingpai.service >/dev/null <<EOF
[Unit]
Description=Bingpai online server
After=network.target
[Service]
ExecStart=$NODE $DIR/server.js --public $PORT
WorkingDirectory=$DIR
Environment=BP_GAME=$DIR/index.html
Restart=always
RestartSec=3
User=$(whoami)
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable bingpai >/dev/null 2>&1
sudo systemctl restart bingpai
sleep 1
sudo systemctl --no-pager status bingpai | head -5 || true
IP=$(curl -s --max-time 3 ifconfig.me || echo "服务器公网IP")
echo ""
echo "装好了！服务器开机会自动启动，程序崩了也会自动重启。"
echo "大家用浏览器打开：http://$IP:$PORT"
echo "别忘了在阿里云控制台「防火墙」里放行 TCP $PORT"
