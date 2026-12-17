# 本地补丁应用报告

生成于自动同步流程内。

## 补丁状态

- **openclash-unicode-filename** (luci-app-openclash) -> `applied`
  - 原因: OpenClash 后端 is_safe_filename 只认 ASCII 名字, 前端却允许中文, 中文配置名在'添加配置文件'被拒而'重命名'能过; 顺带堵住 file_path 路径穿越。
  -     - 已打过补丁, 跳过
  -       - Makefile 版本标记已是最新
  -     OpenClash 补丁: 无需变更
- **wechatpush-pro-hosts-shim** (luci-app-wechatpush-pro) -> `skipped`
  - 原因: 上游 luci-base 26.322 -> 26.349 把 hosts 从普通对象换成 Hosts 实例(network.js 里 getMACHints/getIPHints 成了实例方法), 新版 tools/firewall.js 直接调 hosts.getMACHints(); 插件却把 luci-rpc getHostHints 的普通对象喂给它 -> 页面报 hosts.getMACHints is not a function。垫片给 hosts 补一层非枚举的兼容方法, 新旧 luci 都能用。
  - htdocs/luci-static/resources/view/wechatpush-pro/config.js 已打过垫片
- **lucky-base-permission** (lucky) -> `skipped`
  - 原因: 上游 luci-app-lucky 2026-12-12 的新 base 读取逻辑要求配置 root 拥有且组/其他不可读(0600), 但 Lucky 核心 3.5.0 固定把配置写成 0666(实测 umask 077 下依然 0666) -> 页面报 Cannot safely read base configuration。放宽 root_managed 为'root 拥有 + 单硬链接', 目录检查与 admin.toml 的 0600 检查保持不变。上游改了代码却没升 PKG_RELEASE, 所以版本号一样行为却不同。
  - lucky_core.lua 已打过补丁

## 上游变更检测

被同步的插件目录 26 个; 本轮改动 0 / 新增 0 / 删除 0 个文件。

