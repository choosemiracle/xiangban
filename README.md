# 香伴这一年
 
[打开照片征集页](https://choosemiracle.github.io/xiangban/) · [召集人后台](https://xiangban-memories-2026.workspace-384571.chatgpt.site/admin)

GitHub Pages 发布 main 的 /docs。修改上传界面后运行 `node scripts/pages.mjs` 并提交 docs。Worker 需独立发布。后台可导出带照片文件名的 CSV。

香伴觉知空间年度照片征集页。伙伴可以一次选多张照片，为每张照片写一句话，也可以匿名提交。召集人在 `/admin` 查看留言、署名并下载照片。

## 本地验证

使用 Node.js 22 或更新版本和 Bash，无需安装项目依赖。

```sh
npm test
npm run build
npm run validate
```

测试使用内存模拟对象存储，覆盖匿名和署名上传、重复提交、文件格式、留言转义、管理权限和下载内容。测试不会访问线上照片。构建在没有站点配置时采用示例清单，仅供本地验证。

## 部署环境

本仓库保存已部署版本的 Worker 源码，包括内嵌的页面和茶聚横幅。GitHub Pages 无法运行上传接口。向本仓库提交代码不会自动更新线上站点。

1. 在 Sites 中准备支持 Worker 的项目，将 `hosting.example.json` 复制到 `.openai/hosting.json` 并填入实际项目 ID。请勿提交该文件。
2. 绑定私有 R2 存储桶 `BUCKET`，在托管环境中把 `OWNER_EMAIL` 设置为召集人的登录邮箱，使用密钥配置。
3. 在有实际配置的项目中构建和验证，通过 Sites 发布。先以私人模式验证上传与收件权限，再决定开放范围。

后台依赖 Sites 网关注入的 `oai-authenticated-user-email`。迁移到其他平台时，必须先接入可信身份验证，禁止直接信任浏览器提供的同名请求头。没有配置邮箱时，后台拒绝访问。

## 照片存储

每张照片单独提交，单张上限 25 MiB。支持 JPEG、PNG、WebP、HEIC/HEIF（部分手机无法预览）。照片按随机标识存入桶内的 `photos/`，署名和留言存在对象元数据中。保留上传文件的原始字节，可能包含拍摄位置。上传中断时保留当前页面，重试会跳过已确认成功的照片。

公开征集前请设置访问范围和上传限额，并约定照片用途及保存期限。仓库不包含参与者的照片、留言或生产密钥。
