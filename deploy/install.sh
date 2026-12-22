#!/usr/bin/env bash
# 在 VPS 上以 root 执行：sudo bash deploy/install.sh
# 只需 DNS 已把 memory.inwardlight.space 解析到本机，脚本会完成证书、Nginx 与服务保活。
set -euo pipefail

APP_DIR=/home/phone-access/xiangban
DOMAIN=memory.inwardlight.space
EMAIL=${CERT_EMAIL:-iamawei@qq.com}
RUN_USER=phone-access

echo "==> 1/5 检查导出依赖（FFmpeg / Pillow）"
# 离线部署时静态 ffmpeg 已放在 ~/.local/bin，Pillow 已用 wheel 装到 ~/.local
export PATH="/home/$RUN_USER/.local/bin:$PATH"
if ! command -v ffmpeg >/dev/null; then
  dnf install -y -q ffmpeg python3-pillow 2>/dev/null || echo "dnf 不可用，请手动放置 ffmpeg 到 /home/$RUN_USER/.local/bin"
fi
if ! python3 -c 'import PIL' 2>/dev/null; then
  python3 -m pip install -q --user Pillow 2>/dev/null || echo "Pillow 安装失败，请离线安装 wheel"
fi
command -v ffmpeg && ffmpeg -version | head -1
python3 -c 'import PIL; print("Pillow", PIL.__version__)'

echo "==> 2/5 配置 .env（如已存在则保留）"
if [ ! -f "$APP_DIR/.env" ]; then
  umask 077
  cat > "$APP_DIR/.env" <<EOF
PORT=8787
HOST=127.0.0.1
XIANGBAN_DATA=$APP_DIR/data
ADMIN_PASSWORD=$(openssl rand -hex 12)
SESSION_SECRET=$(openssl rand -hex 32)
MODERATION=true
SITE_TITLE=香伴这一年
GITHUB_ORIGIN=https://$DOMAIN
EOF
  chown "$RUN_USER:$RUN_USER" "$APP_DIR/.env"
  echo "管理员密码已写入 $APP_DIR/.env（ADMIN_PASSWORD）"
fi

echo "==> 3/5 申请 HTTPS 证书"
mkdir -p /var/www/certbot "$APP_DIR/data" "$APP_DIR/data/photos" "$APP_DIR/data/exports" "$APP_DIR/data/bgm"
chown -R "$RUN_USER:$RUN_USER" "$APP_DIR/data"
if [ ! -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
  cat > /etc/nginx/conf.d/memory.inwardlight.space.init.conf <<EOF
server {
    listen 80;
    server_name $DOMAIN;
    location ^~ /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 404; }
}
EOF
  nginx -t && systemctl reload nginx
  certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" --agree-tos --non-interactive -m "$EMAIL"
  rm -f /etc/nginx/conf.d/memory.inwardlight.space.init.conf
fi

echo "==> 4/5 安装 Nginx 配置与服务保活"
cp "$APP_DIR/deploy/memory.inwardlight.space.conf" /etc/nginx/conf.d/memory.inwardlight.space.conf
# 优先使用用户级 systemd（无需 root 常驻权限），已经运行时不要重复启动第二个实例
USER_SVC_ACTIVE=$(
  runuser -u "$RUN_USER" -- env XDG_RUNTIME_DIR=/run/user/1002 \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1002/bus \
    systemctl --user is-active xiangban.service 2>/dev/null || echo inactive
)
if [ "$USER_SVC_ACTIVE" = "active" ]; then
  echo "用户级 xiangban.service 已在运行，跳过系统级服务安装"
else
  install -d -m 0755 "/home/$RUN_USER/.config/systemd/user"
  cp "$APP_DIR/deploy/xiangban-user.service" "/home/$RUN_USER/.config/systemd/user/xiangban.service"
  chown -R "$RUN_USER:$RUN_USER" "/home/$RUN_USER/.config/systemd/user"
  runuser -u "$RUN_USER" -- env XDG_RUNTIME_DIR=/run/user/1002 \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1002/bus \
    systemctl --user daemon-reload
  runuser -u "$RUN_USER" -- env XDG_RUNTIME_DIR=/run/user/1002 \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1002/bus \
    systemctl --user enable --now xiangban.service
fi
nginx -t
systemctl reload nginx

echo "==> 5/5 检查状态"
curl -fsS -o /dev/null -w "本机 HTTP %{http_code}\n" http://127.0.0.1:8787/
echo "完成：https://$DOMAIN"
