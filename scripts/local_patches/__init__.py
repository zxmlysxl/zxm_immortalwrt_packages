"""本地补丁集合 (local patches)。

背景
----
feed 仓库 (zxm_immortalwrt_packages) 每天由 auto_repo.yml 用
`rsync -av --delete` 从各上游仓库同步, 任何本地改动都会被 --delete 冲掉。
所以"打过补丁的插件"必须把补丁写成**幂等的脚本**, 在每次同步之后重新应用。

本目录里的每个模块实现两个函数:
    apply(repo_root) -> (changed: bool, notes: [str])
    detect_upstream_fixed(repo_root) -> bool
后者用于"上游自己修好了就不要再打我们的补丁"。
"""
