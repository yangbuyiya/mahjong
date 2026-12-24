# Proposal

## Why

Linux DO 邮箱在部分网络中按域名连接超时。手动填写地址能发信，但邮件服务换地址后需要人工排查和更新。

## What Changes

- 给 Linux DO 的 `SMTP_CONNECT_IP` 增加 `auto`，按需查询加密 DNS，在连接阶段切换地址。保留默认和手动地址行为。
- 复用未过期的查询结果，解析暂时不可用时尝试最近验证成功的地址。全程校验发信域名，确保同一次请求不重复提交邮件。
- 测试真实注册和找回，交付 1.9.1 离线安装包与升级说明。

## Capabilities

### New Capabilities

- `smtp-address-selection`：注册、重置与巡检共用的 SMTP 地址解析、选择及安全回退。

### Modified Capabilities

无。沿用尚未归档的账号变更中的验证与防重发要求。

## Impact

涉及发信服务、私有数据目录、部署配置说明、版本文件和测试。自动模式访问 Google 与 Cloudflare 的 HTTPS 解析接口。沿用现有 SMTP 库和单容器，不改变 HTTP 协议或牌局行为。
