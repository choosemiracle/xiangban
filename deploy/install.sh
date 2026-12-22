#!/usr/bin/env bash
# 在 VPS 上以 root 执行：sudo bash deploy/install.sh
set -euo pipefail

APP_DIR=/home/phone-access/xiangban
DOMAIN=memory.inwardlight.space
EMAIL=${CERT_EMAIL:-iamawei@qq.com}

echo "==> 1/5 安装导出依赖（FFmpeg / Pillow）"
dnf install -y -q ffmpeg python3-pillow 2>/dev/null || {
  echo "dnf 未提供 ffmpeg，尝试静态二进制"
  if ! command -v ffmpeg >/dev/null; then
    curl -fsSL -o /tmp/ffmpeg.tar.xz https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz
    tar -xJf /tmp/ffmpeg.tar.xz -C /tmp
    cp /tmp/ffmpeg-*-amd64-static/ffmpeg /tmp/ffmpeg-*-amd64-static/ffprobe /usr/local/bin/
    rm -rf /tmp/ffmpeg.tar.xz /tmp/ffmpeg-*-amd64-static
  fi
}
python3 -m pip install -q Pillow 2>/dev/null || true
ffmpeg -version | head -1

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
  echo "管理员密码已写入 $APP_DIR/.env（ADMIN_PASSWORD）"
fi

echo "==> 3/5 申请 HTTPS 证书"
mkdir -p /var/www/certbot "$APP_DIR/data" "$APP_DIR/data/photos" "$APP_DIR/data/exports" "$APP_DIR/data/bgm"
chown -R phone-access:phone-access "$APP_DIR/data"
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

echo "==> 4/5 安装 Nginx 与 systemd 服务"
cp "$APP_DIR/deploy/memory.inwardlight.space.conf" /etc/nginx/conf.d/memory.inwardlight.space.conf
cp "$APP_DIR/deploy/xiangban.service" /etc/systemd/system/xiangban.service
nginx -t
systemctl daemon-reload
systemctl enable --now xiangban
systemctl reload nginx

echo "==> 5/5 检查状态"
systemctl --no-pager status xiangban | head -12
curl -fsS -o /dev/null -w "本机 HTTP %{http_code}\n" http://127.0.0.1:8787/
echo "完成：https://$DOMAIN"
