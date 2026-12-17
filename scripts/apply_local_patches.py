#!/usr/bin/env python3
"""在每次上游同步之后, 重新应用本地补丁并做全仓变更检测。

为什么需要
----------
feed 仓库 (zxm_immortalwrt_packages) 的 auto_repo.yml 用
rsync -av --delete 从各上游仓库同步目录, 任何本地改动都会被 --delete 冲掉。
本脚本在同步之后运行, 做两件事:

1. 重新应用 registry 里登记的本地补丁(幂等, 带标记);
   - 若检测到"上游自己已经修好了", 就放弃本地补丁, 听上游的
     (即"除非上游有更好的修复方案");
   - 若补丁锚点在上游改版后失效, 只告警, 绝不阻断同步。
2. 对所有被同步的插件目录做逐文件 sha256 快照对比, 把上游这轮改了哪些文件
   写进报告 —— 其它插件即使暂时没有本地补丁, 上游一有改动也能立刻看到,
   方便决定要不要给它们也加保护。

用法
----
    python3 scripts/apply_local_patches.py [repo_root]

退出码恒为 0(不阻断同步)。
"""
import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REGISTRY = os.path.join(HERE, "local_patches", "registry.json")
STATE = os.path.join(HERE, "local_patches", "state.json")
REPORT = os.path.join(HERE, "local_patches", "last-report.md")

SKIP_DIRS = {".git", ".github", "__pycache__"}
SKIP_FILES = {"state.json", "last-report.md"}


def log(msg):
    print(msg, flush=True)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_registry():
    with open(REGISTRY, "r", encoding="utf-8") as fh:
        return json.load(fh)


def load_module(dotted, repo_root):
    """按路径加载 scripts.local_patches.<name> 模块。"""
    rel = dotted.replace(".", os.sep)
    path = os.path.join(repo_root, rel + ".py")
    if not os.path.isfile(path):
        return None
    spec = importlib.util.spec_from_file_location(dotted, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def synced_dests(repo_root):
    """从 auto_repo.yml 的 REPOS 列表里解析所有被同步的目录。"""
    dests = []
    wf = os.path.join(repo_root, ".github", "workflows", "auto_repo.yml")
    if os.path.isfile(wf):
        text = open(wf, "r", encoding="utf-8", errors="replace").read()
        m = re.search(r"REPOS='(\[.*?\])'", text, re.S)
        if m:
            try:
                for item in json.loads(m.group(1)):
                    d = item.get("dest")
                    if d:
                        dests.append(d)
            except Exception as exc:
                log("::warning::解析 REPOS 列表失败: %s" % exc)
    return dests


def snapshot(dests):
    """给所有被同步目录做逐文件 sha256 快照。"""
    snap = {}
    for dest in dests:
        if not os.path.isdir(dest):
            continue
        for root, dirs, files in os.walk(dest):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
            for name in files:
                if name in SKIP_FILES:
                    continue
                full = os.path.join(root, name)
                if os.path.islink(full) or not os.path.isfile(full):
                    continue
                snap[os.path.relpath(full, ".")] = sha256(full)
    return snap


def detector_says_fixed(detector, dest_dir):
    if not detector:
        return False
    path = os.path.join(dest_dir, detector.get("file", ""))
    if not os.path.isfile(path):
        return False
    text = open(path, "r", encoding="utf-8", errors="replace").read()
    for needle in detector.get("fixed_if_contains", []):
        if needle in text:
            return True
    for needle in detector.get("fixed_if_absent", []):
        if needle not in text:
            return True
    return False


def run_patch(entry, repo_root):
    """返回 (状态, 说明列表)。状态: applied / upstream-fixed / skipped / failed"""
    notes = []
    dest = entry.get("dest", "")
    if dest and not os.path.isdir(os.path.join(repo_root, dest)):
        return "skipped", ["%s 目录不存在, 跳过" % dest]

    dest_dir = os.path.join(repo_root, dest) if dest else repo_root
    if detector_says_fixed(entry.get("detector"), dest_dir):
        note = entry.get("detector", {}).get("note", "上游已自行修复")
        return "upstream-fixed", ["%s: %s -> 放弃本地补丁, 跟随上游" % (entry["id"], note)]

    kind = entry.get("kind", "module")
    if kind == "module":
        mod = load_module(entry["module"], repo_root)
        if mod is None:
            return "failed", ["%s: 找不到模块 %s" % (entry["id"], entry["module"])]
        changed, notes = mod.apply(dest_dir)
        return ("applied" if changed else "skipped"), notes

    if kind == "external":
        script = os.path.join(repo_root, entry["script"])
        if not os.path.isfile(script):
            return "failed", ["%s: 找不到脚本 %s" % (entry["id"], entry["script"])]
        proc = subprocess.run([sys.executable, script, repo_root],
                              capture_output=True, text=True)
        out = (proc.stdout or "") + (proc.stderr or "")
        for line in out.strip().splitlines():
            notes.append("    " + line)
        if proc.returncode != 0:
            return "failed", notes
        return "applied", notes

    return "failed", ["%s: 未知 kind %r" % (entry["id"], kind)]


def main():
    repo_root = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
    os.chdir(repo_root)

    registry = load_registry()
    log("=== 应用本地补丁 (local overrides) ===")

    results = []
    for entry in registry.get("patches", []):
        status, notes = run_patch(entry, repo_root)
        log("[%s] %s" % (status, entry.get("id", "?")))
        for n in notes:
            log("   " + n)
        results.append((entry, status, notes))

    dests = sorted(set(synced_dests(repo_root) +
                       [e.get("dest", "") for e in registry.get("patches", [])]))
    dests = [d for d in dests if d]
    new_snap = snapshot(dests)
    old_snap = {}
    if os.path.isfile(STATE):
        try:
            old_snap = json.load(open(STATE, "r", encoding="utf-8")).get("files", {})
        except Exception:
            old_snap = {}

    changed = sorted(k for k in new_snap if k in old_snap and new_snap[k] != old_snap[k])
    added = sorted(k for k in new_snap if k not in old_snap)
    removed = sorted(k for k in old_snap if k not in new_snap)

    log("=== 上游变更检测: 覆盖 %d 个插件目录 ===" % len(dests))
    log("    改动 %d / 新增 %d / 删除 %d" % (len(changed), len(added), len(removed)))

    with open(STATE, "w", encoding="utf-8") as fh:
        json.dump({"dests": dests, "files": new_snap}, fh, indent=0,
                  sort_keys=True)

    lines = ["# 本地补丁应用报告", "", "生成于自动同步流程内。", "", "## 补丁状态", ""]
    for entry, status, notes in results:
        lines.append("- **%s** (%s) -> `%s`" % (entry.get("id"), entry.get("dest"), status))
        lines.append("  - 原因: %s" % entry.get("reason", ""))
        for n in notes:
            lines.append("  - %s" % n)
    lines += ["", "## 上游变更检测", "",
              "被同步的插件目录 %d 个; 本轮改动 %d / 新增 %d / 删除 %d 个文件。" %
              (len(dests), len(changed), len(added), len(removed)), ""]
    for title, items in (("改动", changed), ("新增", added), ("删除", removed)):
        if not items:
            continue
        lines.append("### %s (%d)" % (title, len(items)))
        for i in items[:80]:
            lines.append("- %s" % i)
        if len(items) > 80:
            lines.append("- ... 其余 %d 个见 state.json" % (len(items) - 80))
        lines.append("")
    with open(REPORT, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")

    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        try:
            with open(summary, "a", encoding="utf-8") as fh:
                fh.write("\n".join(lines) + "\n")
        except Exception:
            pass

    log("=== 报告: %s ===" % REPORT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
