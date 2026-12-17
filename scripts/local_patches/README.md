# feed 仓库本地补丁保护机制

## 为什么有这套东西

feed 仓库 (zxm_immortalwrt_packages) 的 `.github/workflows/auto_repo.yml` 每天用
`rsync -av --delete` 从 20 多个上游仓库同步目录。**rsync --delete 会删掉目标目录里
任何上游没有的文件, 也会用上游版本覆盖同名文件**, 所以本地改过的插件代码在每次同步后
都会被冲掉。

以前只有 OpenClash 一个补丁脚本被单独调用, 其余插件的本地修复没有任何保护。

## 组成

| 文件 | 作用 |
|---|---|
| `scripts/local_patches/registry.json` | 补丁登记表: 每个补丁的 id / 目标目录 / 修复原因 / detector |
| `scripts/apply_local_patches.py` | 通用运行器: 同步之后重新应用补丁 + 全仓变更检测 + 出报告 |
| `scripts/local_patches/<name>.py` | 单个补丁的实现, 幂等(带标记), 提供 apply() 与 detect_upstream_fixed() |

工作流里 `Apply local patches` 步骤在同步之后调用 `scripts/apply_local_patches.py`,
报告同时写进 GITHUB_STEP_SUMMARY 和 `scripts/local_patches/last-report.md`。

## 规则

1. **幂等**: 带标记注释, 已打过则跳过, 不会重复叠加。
2. **上游更好就跟随上游**: 每个补丁带 detector, 检测到上游自己已经修好(比如
   wechatpush 上游开始用 `hosts.getMACHints()`)就放弃本地补丁, 改用上游的。
3. **绝不阻断同步**: 锚点因为上游改版失效时只告警, 同步照常完成。
4. **版本号**: 补丁同时维护 PKG_RELEASE 下限(wechatpush-pro >= 2, luci-app-lucky >= 32),
   上游自己升得更高就跟随上游, 不会每次同步无脑 +1。
5. **全仓变更检测**: 对所有被同步的插件目录做逐文件 sha256 快照, 与上次基线
   (`scripts/local_patches/state.json`)对比, 把"上游这轮改了哪些文件"写进报告 ——
   哪个插件需要加保护, 一眼就能看到。

## 已登记的补丁

- `openclash-unicode-filename`: OpenClash 后端文件名白名单只认 ASCII, 前端却允许中文;
  顺带堵住 file_path 路径穿越。
- `wechatpush-pro-hosts-shim`: 新 luci-base(26.349+)把 hosts 换成 Hosts 实例, 插件把
  luci-rpc 的普通对象喂给 tools/firewall.js -> "hosts.getMACHints is not a function"。
  垫片给 hosts 补一层**非枚举**的 getMACHints/getIPHints, 新旧 luci 都能用。
- `lucky-base-permission`: 上游 luci-app-lucky(2026-12-12)要求配置 0600, 但 Lucky 核心
  3.5.0 固定写 0666(实测 umask 077 下依然 0666) -> "Cannot safely read base configuration"。

## 新增一个补丁

1. 在 `scripts/local_patches/` 加一个模块, 实现 `apply(dest_dir)` 与
   `detect_upstream_fixed(dest_dir)`, 幂等 + 带标记;
2. 在 `registry.json` 里登记: id / dest / kind=module / module / targets / reason /
   detector(file 用**相对 dest 目录**的路径);
3. 跑 `python3 scripts/apply_local_patches.py .` 验证, 连续跑两次确认幂等;
4. 提交, 下次同步会自动重新应用。
