# 本地补丁应用报告

生成于自动同步流程内。

## 补丁状态

- **openclash-unicode-filename** (luci-app-openclash) -> `applied`
  - 原因: OpenClash 后端 is_safe_filename 只认 ASCII 名字, 前端却允许中文, 中文配置名在'添加配置文件'被拒而'重命名'能过; 顺带堵住 file_path 路径穿越。
  -     - 移除上游 ASCII 白名单版 is_safe_filename
  -       - 插入 UTF-8 友好的 is_safe_filename + is_allowed_openclash_dir
  -       - create_file 接入统一校验
  -       - rename_file 接入统一校验并限定目录
  -     OpenClash 补丁: 已写入 ./luci-app-openclash/luasrc/controller/openclash.lua
  -       - 设置 PKG_RELEASE:=2
  -     OpenClash 补丁: 已写入 ./luci-app-openclash/Makefile
  -     /home/runner/work/zxm_immortalwrt_packages/zxm_immortalwrt_packages/./scripts/patch_openclash_unicode_filename.py:20: SyntaxWarning: "\-" is an invalid escape sequence. Such sequences will not work in the future. Did you mean "\\-"? A raw string is also an option.
  -       /^[a-zA-Z0-9_\-\s\u4e00-\u9fa5\.]+$/, 明确允许中文, 后端这一侧才是
- **wechatpush-pro-hosts-shim** (luci-app-wechatpush-pro) -> `applied`
  - 原因: 上游 luci-base 26.322 -> 26.349 把 hosts 从普通对象换成 Hosts 实例(network.js 里 getMACHints/getIPHints 成了实例方法), 新版 tools/firewall.js 直接调 hosts.getMACHints(); 插件却把 luci-rpc getHostHints 的普通对象喂给它 -> 页面报 hosts.getMACHints is not a function。垫片给 hosts 补一层非枚举的兼容方法, 新旧 luci 都能用。
  - htdocs/luci-static/resources/view/wechatpush-pro/config.js: hosts 兼容垫片已注入
  - htdocs/luci-static/resources/view/wechatpush-pro/config.js: PKG_RELEASE '1' -> 3
- **lucky-base-permission** (lucky) -> `applied`
  - 原因: 上游 luci-app-lucky 2026-12-12 的新 base 读取逻辑要求配置 root 拥有且组/其他不可读(0600), 但 Lucky 核心 3.5.0 固定把配置写成 0666(实测 umask 077 下依然 0666) -> 页面报 Cannot safely read base configuration。放宽 root_managed 为'root 拥有 + 单硬链接', 目录检查与 admin.toml 的 0600 检查保持不变。上游改了代码却没升 PKG_RELEASE, 所以版本号一样行为却不同。
  - lucky_core.lua: base 配置权限检查已放宽
  - luci-app-lucky: PKG_RELEASE '31' -> 32
- **openclash-sub-info-exclude** (luci-app-openclash) -> `skipped`
  - 原因: 机场订阅的'信息行'(剩余流量/距离下次重置/套餐到期等)会被 include-all 组当成真节点吸走: url-test 选出'剩余流量：936.41 GB'当当前节点, 真实流量(raw.githubusercontent.com)走假节点卡死, 表现为 GitHub 下载 10KB/s (2026-12-17 实机排查)。修法: 在官方 custom/openclash_custom_overwrite.sh 机制里插入自定义段, 给 proxy-provider 的 exclude-filter 追加信息行正则, 配置白名单 一分机场/佐罗优选/佐罗订阅。
  - 找不到 luci-app-openclash/root/etc/openclash/custom/openclash_custom_overwrite.sh

## 上游变更检测

被同步的插件目录 26 个; 本轮改动 21 / 新增 3 / 删除 0 个文件。

### 改动 (21)
- luci-app-netwizard/Makefile
- luci-app-netwizard/htdocs/luci-static/resources/view/netwizard/netwizard.js
- luci-app-netwizard/po/zh_Hans/netwizard.po
- luci-app-netwizard/root/etc/init.d/netwizard
- luci-app-netwizard/root/etc/uci-defaults/40-luci-netwizard
- luci-app-netwizard/root/usr/share/luci/menu.d/luci-app-netwizard.json
- luci-app-timecontrol/Makefile
- luci-app-timecontrol/htdocs/luci-static/resources/view/timecontrol/basic.js
- luci-app-timecontrol/po/zh_Hans/timecontrol.po
- luci-app-timecontrol/root/etc/init.d/timecontrol
- luci-app-timecontrol/root/usr/bin/timecontrol
- luci-app-timecontrol/root/usr/bin/timecontrolctrl
- luci-app-timecontrol/root/usr/share/luci/menu.d/luci-app-timecontrol.json
- luci-theme-kucat/Makefile
- luci-theme-kucat/htdocs/luci-static/kucat/img/bg1.jpg
- luci-theme-kucat/htdocs/luci-static/resources/menu-kucat.js
- luci-theme-kucat/root/etc/uci-defaults/30_luci-kucat
- luci-theme-kucat/root/usr/share/rpcd/acl.d/luci-theme-kucat.json
- openwrt-passwall-packages/sing-box/Makefile
- openwrt-passwall-packages/smartdns/Makefile
- openwrt-passwall-packages/xray-core/Makefile

### 新增 (3)
- luci-app-netwizard/README.md
- luci-app-timecontrol/po/zh-cn/timecontrol.po
- luci-theme-kucat/root/etc/kucat-wan-acct.sh

