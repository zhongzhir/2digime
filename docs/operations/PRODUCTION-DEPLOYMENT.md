# 2digime.com 正式站自动发布

## 结论

2026-12-07 当前正式站服务器为 `60.205.12.140`，Nginx root 为 `/var/www/2digime.com`。GitHub production 使用专用无密码用户 `deploy2digime`，通过固定 ED25519 主机密钥和既有发布公钥连接；该用户只在官网目录上获得读写执行 ACL 与默认 ACL，目录所有者仍为 `www-data`。正式发布采用 GitHub Actions 通过受限 SSH 身份同步该目录，GitHub Pages 仅保留为灾备预览。

历史 `47.94.210.18` 与 `/www/wwwroot/2digime.com` 是 2026-09-27 基线，不再是生产目标。2026-12-07 迁移后曾因 GitHub environment 仍指向旧主机形成一次假成功；工作流现要求公网下载页与本次 `main` 文件完全一致，不能只凭 HTTP 200 判定部署完成。

## GitHub production environment

建立 GitHub production environment，并在仓库级设置发布开关。

Repository variable：

- PRODUCTION_DEPLOY_ENABLED：全部验证完成后设为 true；启用前保持 false

Production environment variables：

Variables：

- PROD_SSH_HOST：60.205.12.140
- PROD_SSH_PORT：22
- PROD_SSH_USER：`deploy2digime`，专用部署用户，不使用日常管理员账号
- PROD_SITE_PATH：`/var/www/2digime.com`

Secrets：

- PROD_SSH_PRIVATE_KEY：专用部署用户的 Ed25519 私钥
- PROD_SSH_KNOWN_HOSTS：经独立核验的服务器 host key 行；工作流不会在运行时盲信 ssh-keyscan

私钥不得进入仓库、Issue、聊天或 Grok 载荷。部署用户只需要写入官网目录的权限，不需要读取业务数据。

## 服务端条件

- 部署目标被硬限制为 `/var/www/2digime.com`；任何其他路径都会被工作流拒绝。
- 服务器需要 tar、rsync。
- 不修改其它站点的目录、Nginx vhost、进程或证书。
- Nginx 应同时接收 2digime.com 与 www.2digime.com，建议将 www 301 跳转到 https://2digime.com$request_uri。
- 正式 canonical、Open Graph、RSS 与 sitemap 统一使用 https://2digime.com。

2026-12-07 现场核验：Nginx root 为 `/var/www/2digime.com`；tar、rsync、realpath 均已安装；`deploy2digime` 写入测试通过。为最小化权限，仅额外安装 `acl` 并对官网目录设置用户 ACL，没有修改 Nginx、DNS、证书或其它站点。

## 发布链

1. 普通站点变更进入 main。
2. pages.yml 构建并校验站点，部署 GitHub Pages 灾备副本。
3. production 开关开启后，调用 deploy-production.yml。
4. 正式部署重新构建并检查不得残留旧 GitHub Pages canonical。
5. 站点压缩包通过固定 host key 的 SSH 上传。
6. 服务端确认目标路径、创建暂存与回滚副本，再用 rsync --delete 同步。
7. 自动访问首页、个人版、机构版、下载、资讯与 RSS；除全部为 200 外，公网下载页还必须与本次从 `main` 部署的文件完全一致，才能通过。
8. Grok 的 publish_news 工作流使用同一个正式站发布流程。
9. GitHub 发布任一新 Release 后，`sync-latest-release.yml` 自动选取最新已发布版本的 Windows 安装包与 ZIP，同步下载链接、版本号和 SHA256并提交到 `main`；随后显式从 `main` 调用 `pages.yml` 发布 Pages 与正式站，避免 release tag 被 `github-pages` 环境保护规则拒绝。资产命名可以随版本变化。

首次启用前必须先确认 Nginx root、建立专用部署用户并配置 GitHub environment；仓库级 PRODUCTION_DEPLOY_ENABLED 未设置为 true 时，正式部署任务会安全跳过。
