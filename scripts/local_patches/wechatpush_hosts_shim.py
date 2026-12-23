"""wechatpush(-pro): hosts 兼容垫片。

问题
----
上游 luci-base 从 26.322 升到 26.349, 把 hosts 从"普通对象"换成了 Hosts 实例
(network.js 里 getMACHints / getIPHints 成了实例方法), 新版 tools/firewall.js
直接调用 `hosts.getMACHints()` / `hosts.getIPHints()`。

而插件仍然把 `luci-rpc getHostHints` 返回的**普通对象**直接喂给
`fwtool.addMACOption(...)`, 于是页面一进去就报:

    hosts.getMACHints is not a function

(luci-app-wechatpush 与 luci-app-wechatpush-pro 两份代码是同一个模式, 都要修。)

修法
----
给 hosts 对象补一层**非枚举**的 getMACHints / getIPHints 兼容方法:
- 非枚举 => 老 LuCI 的 `for (let mac in hosts)` 遍历不会把方法当成 MAC;
- 普通字段原样保留 => 新老 LuCI 都能用。

幂等: 带标记, 已打过则跳过; 匹配不到锚点只告警不报错。
"""
import os
import re

MARKER = "wechatpush-hosts-shim"

# 打过补丁后包版本至少要是这个值(上游没升过就抬到它; 上游自己升得更高就跟随上游)
PKG_RELEASE_MIN = 3

# 相对于各自 dest 目录的路径(pro 包和普通包各一个, 谁存在就处理谁)
JS_RELPATHS = [
    "htdocs/luci-static/resources/view/wechatpush-pro/config.js",
    "htdocs/luci-static/resources/view/wechatpush/config.js",
]

SHIM = (
    "/* " + MARKER + " */"
    "function __wcpHostHints(raw){"
    "if(!raw||typeof raw!=='object'||typeof raw.getMACHints==='function')return raw;"
    "var macs=Object.keys(raw);"
    "function firstAddr(e){if(!e)return '';if(e.name)return e.name;"
    "var ks=['ipaddrs','ipv4','ip6addrs','ipv6'];"
    "for(var i=0;i<ks.length;i++){var v=e[ks[i]];if(v){"
    "if(Array.isArray(v)){if(v.length)return v[0];}else return v;}}return '';}"
    "function def(n,f){try{Object.defineProperty(raw,n,"
    "{value:f,enumerable:false,configurable:true,writable:true});}catch(e){}}"
    "def('getMACHints',function(){return macs.map(function(m){"
    "return [m,firstAddr(raw[m])];})"
    ".sort(function(a,b){return a[0]<b[0]?-1:(a[0]>b[0]?1:0);});});"
    "def('getIPHints',function(family){var rv=[];"
    "[['ipv4',['ipaddrs','ipv4']],['ipv6',['ip6addrs','ipv6']]]"
    ".forEach(function(p){if(family&&family!=p[0])return;var hints={};"
    "macs.forEach(function(m){var e=raw[m]||{};p[1].forEach(function(k){"
    "var v=e[k];if(!v)return;if(!Array.isArray(v))v=[v];"
    "v.forEach(function(ip){hints[ip]=e.name||m;});});});"
    "Object.keys(hints).sort().forEach(function(ip){rv.push([ip,hints[ip]]);});});"
    "return rv;});"
    "return raw;}"
)


def _read(path):
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        return fh.read()


def _write(path, text):
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def _relocate_shim(text):
    """把已存在的 shim(可能在 'use strict'; 同行等错误位置)重插到 require 段之后. 幂等."""
    lines = text.split('\n')
    # 移除含 MARKER 的行或片段
    clean = []
    for l in lines:
        if MARKER in l:
            pre, post = l.split('/* ' + MARKER + ' */', 1)
            tail = post.split('});return raw;}', 1)
            # shim 是一整段 function __wcpHostHints...};return raw;}
            # 直接从该行剔除 (pre 通常是 "'use strict';", 保留)
            if pre.strip():
                clean.append(pre.rstrip())
        else:
            clean.append(l)
    # 压缩可能产生的连续空行
    out = []
    prev_blank = False
    for l in clean:
        if l.strip() == '':
            if prev_blank:
                continue
            prev_blank = True
        else:
            prev_blank = False
        out.append(l)
    text = '\n'.join(out)
    # 重新插入 shim 到 require 段之后
    lines = text.split('\n')
    req_end = None
    for i, l in enumerate(lines):
        if l.startswith("'require ") or l.startswith("'tools."):
            req_end = i
    if req_end is not None:
        lines.insert(req_end + 1, SHIM)
    elif "'use strict';" in text:
        i = text.split('\n').index("'use strict';")
        lines.insert(i + 1, SHIM)
    else:
        lines.insert(0, SHIM)
    return '\n'.join(lines)


def detect_upstream_fixed(dest_dir):
    """上游是否已经自己适配了 Hosts 实例 API。"""
    for rel in JS_RELPATHS:
        path = os.path.join(dest_dir, rel)
        if not os.path.isfile(path):
            continue
        text = _read(path)
        if MARKER in text:
            # 我们自己打过. 但要确认 shim 位置正确(在 require 段之后):
            # 旧逻辑可能把它插到 'use strict'; 同行, 导致 require 扫描器提前 break.
            lines = text.split('\n')
            shim_i = next((i for i, l in enumerate(lines) if MARKER in l), None)
            req_i = next((i for i, l in enumerate(lines)
                          if l.startswith("'require ") or l.startswith("'tools.")), None)
            last_req_i = max((i for i, l in enumerate(lines)
                              if l.startswith("'require ") or l.startswith("'tools.")), default=None)
            if shim_i is not None and last_req_i is not None and shim_i <= last_req_i:
                return False     # shim 位置不对(在 require 段之前或同行), 需要重打
            return True
        if "getMACHints" in text or "getIPHints" in text:
            return True          # 上游已自行适配
    return False


def apply(dest_dir):
    changed = False
    notes = []
    for rel in JS_RELPATHS:
        path = os.path.join(dest_dir, rel)
        mk_path = os.path.join(dest_dir, "Makefile")
        if not os.path.isfile(path):
            continue
        text = _read(path)
        # 已打过垫片: 但要校验 shim 位置正确(必须在 require 段之后).
        # 旧版补丁脚本曾把 shim 插到 'use strict'; 同行(行 1), 导致 LuCI require
        # 扫描器提前 break, rpc/fs 等模块未加载 ("ReferenceError: rpc is not defined").
        # 位置不对就重打: 移除旧 shim, 重插到正确位置。
        lines_chk = text.split('\n')
        shim_i = next((i for i, l in enumerate(lines_chk) if MARKER in l), None)
        last_req_i = max((i for i, l in enumerate(lines_chk)
                          if l.startswith("'require ") or l.startswith("'tools.")),
                         default=None)
        if MARKER in text:
            if shim_i is not None and last_req_i is not None and shim_i <= last_req_i:
                notes.append("%s: 垫片位置不对(行 %d, require 段末行 %d), 重打" % (rel, shim_i + 1, last_req_i + 1))
                text = _relocate_shim(text)
                _write(path, text)
                changed = True
            else:
                notes.append("%s 已打过垫片(位置正确)" % rel)
        else:
            m = re.search(r"var hosts(\s*)=(\s*)data\[0\]", text)
            if not m:
                notes.append("%s: 找不到 'var hosts = data[0]' 锚点, 跳过" % rel)
            else:
                # 先替换 hosts 引用(用原始偏移), 再插入垫片, 否则插入会挪动偏移量
                text = (text[:m.start()] + "var hosts" + m.group(1) + "="
                        + m.group(2) + "__wcpHostHints(data[0])"
                        + text[m.end():])
                # 把 shim 插到 require 段(最后一个 'require xxx' / 'tools.xxx' 行)之后:
                # 插到 'use strict'; 同行会让 LuCI 的 require 扫描器提前 break,
                # 导致 rpc/fs 等模块未加载 (即 "ReferenceError: rpc is not defined").
                lines = text.split('\n')
                req_end = None
                for i, l in enumerate(lines):
                    if l.startswith("'require ") or l.startswith("'tools."):
                        req_end = i
                if req_end is not None:
                    lines.insert(req_end + 1, SHIM)
                    text = '\n'.join(lines)
                else:
                    anchor = "'use strict';"
                    if anchor in text:
                        text = text.replace(anchor, anchor + "\n" + SHIM, 1)
                    else:
                        alt = "return view.extend("
                        if alt not in text:
                            notes.append("%s: 找不到 require 段 / 'use strict;' 锚点, 跳过" % rel)
                            continue
                        text = text.replace(alt, SHIM + alt, 1)
                _write(path, text)
                changed = True
                notes.append("%s: hosts 兼容垫片已注入" % rel)

        # PKG_RELEASE 同样位于被 rsync --delete 覆盖的目录内, 必须由补丁维护,
        # 否则上游同步一次版本号就被冲回去, 包管理器也看不出打过补丁。
        if os.path.isfile(mk_path):
            mk = _read(mk_path)
            mm = re.search(r"^PKG_RELEASE:=(.*)$", mk, re.M)
            if mm:
                cur = mm.group(1).strip()
                try:
                    # 版本号只保证"不低于"目标值: 上游哪天自己升到更高版本就跟着它,
                    # 不会每次同步都无脑 +1 造成版本号乱涨。
                    nxt = cur if (cur.isdigit() and int(cur) >= PKG_RELEASE_MIN) else str(PKG_RELEASE_MIN)
                except ValueError:
                    nxt = str(PKG_RELEASE_MIN)
                if nxt != cur:
                    mk = mk[:mm.start(1)] + nxt + mk[mm.end(1):]
                    _write(mk_path, mk)
                    changed = True
                    notes.append("%s: PKG_RELEASE %r -> %s" % (rel, cur, nxt))
            else:
                notes.append("%s: Makefile 没有 PKG_RELEASE, 跳过" % rel)
    return changed, notes
