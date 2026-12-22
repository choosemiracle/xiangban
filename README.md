# 香伴这一年 V2.0

[照片征集页](https://memory.inwardlight.space/) · 召集人后台：`https://memory.inwardlight.space/admin`

香伴觉知空间年度集体记忆平台：微信内免登录投稿、召集人私有管理、全屏展映、PPTX / ZIP / 1080P MP4 / 可打印 PDF 纪念册导出。**全部部署在自有 VPS，照片与隐私数据不依赖任何第三方网站或对象存储。**

## 架构（完全自托管）

| 层 | 位置 | 职责 |
|---|---|---|
| 公开征集页 + 管理后台 | `src/web/` → Node 服务同源提供 | 无需 GitHub Pages、无需跨域、无需外部 CDN |
| 后端 API | `server/index.mjs` + `src/worker/` | 上传、EXIF、鉴权、审核排序、全屏轮播、服务端导出任务 |
| 原图与元数据 | VPS `data/`（文件系统） | `data/photos/<32hex>.<ext>` 保留原图字节；`data/meta/index.json` 与 `objects.json` 存管理字段 |
| 入口 | Nginx + Let's Encrypt | `memory.inwardlight.space` → `127.0.0.1:8787` |
| 离线成片 | `tools/export/export.py` | Pillow + FFmpeg 生成 1080P MP4 与 A4 PDF；后台可一键触发 |

同时也保留 `src/worker/kv-adapter.js`（Workers KV 应急）与 `wrangler.toml`、`docs/` 生成链路，便于临时迁移或恢复 Cloudflare 部署；**生产环境不使用它们**。

## 功能

- **投稿**：微信内直接打开；最多选 3 张照片，多图批量/拖拽、预览、移除、每张独立一句话、匿名提交、姓名下方「你对香伴的寄语」多行文本；读取 EXIF 拍摄时间并保留原图字节；真实上传进度、失败重试、已成功照片自动跳过；SHA-256 查重。
- **后台**：密码登录（HMAC 签名 HttpOnly Cookie）；审核/编辑/删除/精选，寄语可在卡片查看并在编辑弹窗修改、可按寄语搜索；按拍摄时间、提交时间、提交人、状态、精选筛选；拖拽排序、批量操作、重复照片识别与一键去重。
- **全屏轮播**：照片/留言/署名同步、`object-fit: contain` 不裁切横竖照片、淡入淡出与缓慢推拉、背景音乐、播放/暂停/上下翻页/循环/间隔可调、键盘与投影仪全屏控制。
- **导出**：浏览器端 PptxGenJS 生成可编辑 PPTX、JSZip 打包原图与含寄语列的 CSV/JSON 清单、A4 排版打印为 PDF；服务器端一键生成 16:9 / 9:16 的 1080P MP4 与 PDF 纪念册（亦可下载视频工程包本机生成）。封面与片头统一使用「一炷香、一幅字、一杯茶、一顿饭、一次围坐、一个欢笑的瞬间」。

## 本地开发与验证

需要 Node.js 22+；导出影片另需 Python 3.9+（Pillow）与 FFmpeg。

```sh
npm ci
npm test          # 上传、EXIF、鉴权、审核、排序、查重、KV 适配、自托管服务端全链路
npm run build     # 生成 Worker 产物与 docs/（备用部署）
npm run validate
```

在本地启动自托管服务：

```sh
export PORT=8787 HOST=127.0.0.1 XIANGBAN_DATA=./data
export ADMIN_PASSWORD='你的密码' SESSION_SECRET='随机长字符串'
node server/index.mjs
# 打开 http://127.0.0.1:8787/ 与 /admin
```

## VPS 部署（memory.inwardlight.space）

当前 VPS（`/home/phone-access/xiangban`）已完成：Node 服务以 `phone-access` 用户级 systemd 常驻（`xiangban.service` 已 enable，`Restart=always`），监听 `127.0.0.1:8787`；Pillow 13 与静态 FFmpeg/FFprobe 已离线安装在 `~/.local/`，服务端 MP4 / PDF 导出可直接使用，不依赖外网。

已完整上线：**https://memory.inwardlight.space/**（后台 `/admin`）。所有前后端、照片原图、留言与导出成片都在这台 VPS 上，不依赖 GitHub Pages / Cloudflare / ChatGPT Sites 或任何外部存储。

部署状态：

1. 阿里云云解析已添加 A 记录 `memory.inwardlight.space → 8.153.160.61`（ECS 实例 `i-uf6bbe57e23561gyvbpa`，华东2上海）。
2. 已以 root 执行 `deploy/install.sh`：签发 Let's Encrypt 证书（`/etc/letsencrypt/live/memory.inwardlight.space/`）、写入 `/etc/nginx/conf.d/memory.inwardlight.space.conf`（80 跳转 HTTPS、443 反代 `127.0.0.1:8787`）、复用已运行的用户级服务并重载 Nginx；VPS 上已有的 `dyadzen-certbot-renew.timer` 每天执行 `certbot renew` 并 reload nginx，会自动续期本证书。
3. Node 服务以 `phone-access` 用户级 systemd 常驻（`xiangban.service` 已 enable + `Linger=yes` + `Restart=always`，重启 VPS 后自动恢复）；Pillow 13 与静态 FFmpeg/FFprobe 离线装在 `~/.local/`，服务端 MP4 / PDF 导出不依赖外网。
4. VPS 内网 DNS（`100.100.2.136/138`）曾不可用，已通过 NetworkManager 将 `cloud-init eth0` 的 DNS 固定为 `223.5.5.5, 114.114.114.114`，证书申请与云助手通道恢复正常。

重新安装 / 换域名时，以 root 运行即可（幂等，不会重复启动第二个服务实例）：

```sh
bash /home/phone-access/xiangban/deploy/install.sh
```

服务管理（无需 root）：

```sh
export XDG_RUNTIME_DIR=/run/user/1002 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1002/bus
systemctl --user status xiangban
systemctl --user restart xiangban
journalctl --user -u xiangban -f
```

管理员密码与会话密钥写在 `/home/phone-access/xiangban/.env`（权限 600，不入库）。照片、留言、导出成片全部存放在 `data/`；备份只需打包该目录。背景音乐放到 `data/bgm/`，管理后台可直接选择。

## 隐私说明

- `/photos/*` 原图接口始终要求管理员身份，公开页面无法读取照片。
- 原图字节不重编码，可能保留 EXIF 定位信息，请勿公开发布未脱敏的归档包。
- 投稿页面声明照片用途与保存范围；活动结束后按约定清理或归档。
