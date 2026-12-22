# 香伴这一年 V2.0

[打开照片征集页](https://choosemiracle.github.io/xiangban/) · 召集人后台：部署后的 Worker `/admin`

香伴觉知空间年度集体记忆平台：微信内免登录投稿、召集人私有管理、全屏展映、PPTX / ZIP / 1080P MP4 / 可打印 PDF 纪念册导出。

## 架构

| 层 | 位置 | 职责 |
|---|---|---|
| 公开征集页 | GitHub Pages `docs/` | 静态页面，直接向 Worker `/upload/:id` 提交 |
| 后端与后台 | Cloudflare Worker `dist/server/index.js` | 上传鉴权、私有 R2 读写、管理 API、`/admin` 后台与全屏轮播 |
| 原图与元数据 | Cloudflare R2 `BUCKET` | `photos/<32hex>.<ext>` 保留原图字节；`meta/index.json` 存管理字段 |
| 离线成片工具 | `tools/export/export.py` | 用 Pillow + FFmpeg 生成 1080P MP4 与 A4 PDF 纪念册 |

**与 V1 数据完全兼容**：旧版 `photos/<32hex>.<ext>` + `customMetadata.data`（base64 JSON `{name,note}`）由后台自动纳入索引，历史照片默认「已通过」，无需迁移。旧 `/export.csv` 接口继续保留。

## 功能

- **投稿**：微信内直接打开；多图批量选择/拖拽、预览、移除、每张独立一句话、匿名提交；读取 EXIF 拍摄时间并保留原图字节；真实上传进度、失败重试、断点续传（已成功照片跳过）；SHA-256 查重。
- **后台**：密码登录（签名 HttpOnly Cookie）或原 Sites 网关邮箱鉴权；审核/编辑/删除/精选；按拍摄时间、提交时间、提交人、状态、精选筛选；拖拽排序、批量操作、重复照片识别与一键去重。
- **全屏轮播**：照片/留言/署名同步、`object-fit: contain` 不裁切横竖照片、淡入淡出与缓慢推拉、背景音乐、播放/暂停/上下翻页/循环/间隔可调、键盘与投影仪全屏控制。
- **导出**：浏览器端 PptxGenJS 生成可编辑 PPTX、JSZip 打包原图与 CSV/JSON 清单、A4 自动排版打印为 PDF；离线 FFmpeg 工具生成 16:9 / 9:16 的 1080P MP4 与 PDF 纪念册。

## 本地开发与验证

需要 Node.js 22+；导出影片另需 Python 3.9+（Pillow）与 FFmpeg。

```sh
npm ci
npm test          # 上传、EXIF、鉴权、审核、排序、查重、历史数据兼容
npm run build     # 生成 dist/server/index.js、worker/index.js 与 docs/
npm run validate  # 校验 Worker ESM 产物
npm run dev       # wrangler 本地开发（需本地 R2 绑定）
```

注意：仓库不包含任何参与者照片、留言或生产密钥；测试使用内存模拟 R2。

## 部署

### 1. GitHub Pages（提交即生效）

`main` 分支的 `docs/` 由 GitHub Pages 直接发布。修改上传页或后端地址后执行：

```sh
npm run build -- --backend=https://你的-worker域名
git add docs && git commit && git push
```

### 2. Cloudflare Worker + 现有 R2 存储

1. 在 Cloudflare 启用 R2，并将**现有存放 `photos/` 的私有桶**绑定到 `wrangler.toml` 的 `BUCKET`（`bucket_name`）。若跨账号，需先把原桶对象复制到新桶（`photos/` 与原有 `customMetadata` 一并保留）。
2. 设置密钥（不要写入仓库）：
   ```sh
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put SESSION_SECRET
   # 若沿用原 Sites 网关鉴权，另设 OWNER_EMAIL
   ```
3. 发布：
   ```sh
   npm run deploy:worker
   ```
4. 打开 `https://<worker>/admin` 登录；先审核少量照片并在全屏轮播中确认效果，再开放征集页。

可选环境变量：`MODERATION=off` 新照片直接通过（默认 `true` 需审核）；`SITE_TITLE` 自定义标题；`GITHUB_ORIGIN` 自定义允许的 Pages 来源（默认 `https://choosemiracle.github.io`）；若部署在受信任的 Sites 网关之后，需设 `TRUST_GATEWAY_HEADER=true` 才启用 `oai-authenticated-user-email` 鉴权（独立部署默认关闭，防止请求头伪造）。

### 3. 生成 MP4 与 PDF

在后台「回忆展映与导出」点击「下载视频工程包」，解压后执行：

```sh
pip install -r tools/export/requirements.txt
python3 tools/export/export.py --dir . --aspect 16:9 --interval 5 --bgm music.mp3 --out 香伴这一年.mp4 --pdf 香伴这一年纪念册.pdf
```

竖屏把 `--aspect` 改为 `9:16`；也可直接用 `--api https://<worker> --password ...` 从私有 R2 拉取已通过照片生成。

## 隐私说明

- `/photos/*` 原图接口始终要求管理员身份，公开页面无法读取照片。
- 原图字节不重编码，可能保留 EXIF 定位信息，请勿公开发布未脱敏的归档包。
- 投稿页面声明照片用途与保存范围；活动结束后按约定清理或归档。
