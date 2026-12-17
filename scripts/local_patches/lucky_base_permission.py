"""lucky: 放宽 base 配置的权限检查。

问题
----
上游 luci-app-lucky 在 2026-12-12 (commit 6a45642e "support first-time setup
and preserve local admin access") 换了新的 base 配置读取逻辑, 要求配置文件
"root 拥有且组/其他不可读"(实际就是 0600):

    local function root_managed(st)
     return st and st.uid == 0 and st.modestr:sub(5, 5) == "-" and st.modestr:sub(8, 8) == "-"
    end

但 Lucky 核心 3.5.0 固定把配置写成 0666(实测: umask 077 下依然 0666),
于是新 UI 永远读不到 base 配置, 页面直接报:

    Cannot safely read base configuration; check its size and permissions, then refresh

上游改了代码却没升 PKG_RELEASE, 所以版本号看着和旧版一样, 行为却完全不同。

修法
----
把 root_managed 放宽成"root 拥有 + 单硬链接", 不再强制 0600。
目录的检查(仍要求组/其他不可读)保持不变, admin.toml 的 0600 检查也不动。

幂等: 带标记, 已打过则跳过; 匹配不到锚点只告警不报错。
"""
import os
import re

MARKER = "-- lucky-base-permission-patch"

# 打过补丁后包版本至少要是这个值(上游没升过就抬到它; 上游自己升得更高就跟随上游)
PKG_RELEASE_MIN = 32

LUA_REL = "luci-app-lucky/root/usr/lib/lua/luci/lucky_core.lua"
MK_REL = "luci-app-lucky/Makefile"

OLD = (
    'local function root_managed(st)\n'
    ' return st and st.uid == 0 and st.modestr:sub(5, 5) == "-" '
    'and st.modestr:sub(8, 8) == "-"\n'
    'end'
)
NEW = (
    'local function root_managed(st, lax)\n'
    ' -- ' + MARKER + '\n'
    ' -- Lucky 3.5.0 核心固定把配置写成 0666(实测 umask 077 下也是 0666),\n'
    ' -- 上游 2026-12-12 的新 UI 却要求组/其他不可读(0600)才肯读 base 配置,\n'
    ' -- 结果是"永远读不到 base 配置"。这里放宽成"root 拥有 + 单硬链接"。\n'
    ' if not st or st.uid ~= 0 then return false end\n'
    ' if lax then return st.nlink == 1 end\n'
    ' return st.modestr:sub(5, 5) == "-" and st.modestr:sub(8, 8) == "-"\n'
    'end'
)


def _read(path):
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        return fh.read()


def _write(path, text):
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def detect_upstream_fixed(dest_dir):
    """上游是否已经自己放宽了权限检查。"""
    path = os.path.join(dest_dir, LUA_REL)
    if not os.path.isfile(path):
        return False
    text = _read(path)
    if MARKER in text:
        return True
    if "modestr:sub(5, 5)" not in text:
        return True      # 严格检查已经没了 = 上游已放宽
    return False


def apply(dest_dir):
    changed = False
    notes = []
    path = os.path.join(dest_dir, LUA_REL)
    mk_path = os.path.join(dest_dir, MK_REL)

    if not os.path.isfile(path):
        notes.append("%s 不存在, 跳过" % path)
        return changed, notes

    text = _read(path)
    if MARKER in text:
        notes.append("lucky_core.lua 已打过补丁")
    else:
        if OLD not in text:
            notes.append("lucky_core.lua: root_managed 锚点未命中(上游又改了?), 跳过")
        else:
            text = text.replace(OLD, NEW, 1)
            if "not root_managed(file)" not in text:
                notes.append("lucky_core.lua: 找不到 root_managed(file) 调用点, 跳过")
            else:
                text = text.replace("not root_managed(file)",
                                    "not root_managed(file, true)", 1)
                _write(path, text)
                changed = True
                notes.append("lucky_core.lua: base 配置权限检查已放宽")

    if os.path.isfile(mk_path):
        mk = _read(mk_path)
        mm = re.search(r"^PKG_RELEASE:=(.*)$", mk, re.M)
        if mm:
            cur = mm.group(1).strip()
            try:
                nxt = cur if (cur.isdigit() and int(cur) >= PKG_RELEASE_MIN) else str(PKG_RELEASE_MIN)
            except ValueError:
                nxt = str(PKG_RELEASE_MIN)
            if nxt != cur:
                mk = mk[:mm.start(1)] + nxt + mk[mm.end(1):]
                _write(mk_path, mk)
                changed = True
                notes.append("luci-app-lucky: PKG_RELEASE %r -> %s" % (cur, nxt))
        else:
            notes.append("luci-app-lucky: Makefile 没有 PKG_RELEASE, 跳过")
    else:
        notes.append("luci-app-lucky: Makefile 不存在, 跳过")

    return changed, notes
