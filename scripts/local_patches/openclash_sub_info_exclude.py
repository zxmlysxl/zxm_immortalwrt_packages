"""本地补丁: openclash-sub-info-exclude

在 luci-app-openclash 的自定义覆写脚本
(luci-app-openclash/root/etc/openclash/custom/openclash_custom_overwrite.sh)
里插入"排除机场订阅信息行"的自定义段。

背景
----
机场订阅(一分机场/佐罗优选/佐罗订阅等)会把"信息行"当成节点输出:
  剩余流量: xxx GB / 距离下次重置剩余: N 天 / 套餐到期: YYYY-MM-DD ...
这些假节点会被 include-all 组(🌐 全部节点 / ♻️ 自动选择)吸走:
  - url-test 组会选出"剩余流量: 936.41 GB"当当前节点
  - 真实流量(raw.githubusercontent.com, 即 clash 规则集的下载源)走假节点
    卡死, 表现为 GitHub 下载 10KB/s 甚至不动 (2026-12-17 实机排查确认)

修法
----
OpenClash 官方机制: 每次配置重建时都会执行
root/etc/openclash/custom/openclash_custom_overwrite.sh。
本补丁在该脚本里插入一段(带 BEGIN/END 标记, 幂等):
  1) 配置白名单: 一分机场.yaml|佐罗优选.yaml|佐罗订阅.yaml
  2) 给所有 proxy-provider 追加 exclude-filter, 正则同时排除
     韩国节点 + 订阅信息行(组名清理仍只匹配韩国, 避免误删正常组)
  3) 删除韩国组并从引用组中清掉引用(原有逻辑保留)

上游若在自己的 custom 脚本里实现了相同排除(文件含
"剩余流量" 且含 "exclude-filter"), 则放弃本补丁跟随上游。
"""
import re

TARGET = "luci-app-openclash/root/etc/openclash/custom/openclash_custom_overwrite.sh"

BEGIN_MARK = "# BEGIN openclash-sub-info-exclude (local patch, do not delete)"
END_MARK = "# END openclash-sub-info-exclude"

# 插入锚点: 仓库版脚本里 "LOG_TIP \"Start Running Custom Overwrite Scripts...\""
# 之后、文档注释之前。找不到锚点时退化为在 shebang 之后插入。
ANCHOR = 'LOG_TIP "Start Running Custom Overwrite Scripts..."'

BLOCK = '''\
{BEGIN_MARK}
# ==========================================================
# 【屏蔽韩国节点 + 排除订阅信息行】作用域: 一分机场.yaml
#
# 机场订阅自带三个韩国组:
#   🇰🇷 韩国节点(select) / 🔯 韩国故转(fallback) / ♻️ 韩国自动(url-test)
# 节点来自 proxy-provider(include-all + filter 正则), 机场日后新增韩国节点
# 就会被 🌐 全部节点 / ♻️ 自动选择 这两个 include-all 组吸走。
#
# 另: 部分机场订阅会把"信息行"当成节点输出(剩余流量 / 距离下次重置 /
# 套餐到期 ...), 它们同样会被 include-all 组当成真节点吸走:
#   - url-test 会选出"剩余流量：936.41 GB"当当前节点;
#   - 实测有真实流量(raw.githubusercontent.com, 即 clash 规则集的下载源)
#     走了假节点"距离下次重置剩余：16 天", 挂着不动 -> GitHub 下载
#     只有 10KB/s 甚至卡死。
#
# 处理三件事:
#   1) 给 proxy-provider 加 exclude-filter —— 从源头不加载韩国节点与信息行
#   2) 删掉韩国组
#   3) 从所有引用了它们的组里移除这些引用
#      (不清引用会让 mihomo 找不到组而启动失败)
#
# 本段在每次配置重建时执行, 订阅更新后依然生效。
# ==========================================================

case "$(basename "$CONFIG_FILE")" in
    一分机场.yaml|佐罗优选.yaml|佐罗订阅.yaml) ;;
    *) exit 0 ;;
esac

ruby -ryaml -rYAML -I "/usr/share/openclash" -E UTF-8 -e 'begin
  Value = YAML.load_file(ARGV[0]);
rescue Exception => e
  YAML.LOG_ERROR("Load File Failed,【" + e.message + "】");
end;

if Value.nil? || Value == false
  YAML.LOG_ERROR("config empty, abort overwrite");
else
  kr_pat = "(?i)(?:韩国|韓國|韓|首尔|首爾|🇰🇷|korea|(?:^|[^a-z])kr(?:[^a-z]|$))";
  kr_re = Regexp.new(kr_pat);
  # 信息行也要从 provider 源头排除; 组名清理仍只匹配韩国,
  # 避免把正常组名误删。
  node_pat = "(?i)(?:韩国|韓國|韓|首尔|首爾|🇰🇷|korea|(?:^|[^a-z])kr(?:[^a-z]|$)|剩余流量|流量剩余|距离下次重置|重置剩余|套餐到期|到期时间|到期日|官网|防失联|续费提醒|过期时间)";

  if Value["proxy-providers"].is_a?(Hash)
    Value["proxy-providers"].each do |pk, pv|
      next unless pv.is_a?(Hash)
      pv["exclude-filter"] = node_pat;
    end
  end

  kr_names = [];
  if Value["proxy-groups"].is_a?(Array)
    Value["proxy-groups"].each do |g|
      next unless g.is_a?(Hash)
      kr_names << g["name"].to_s if kr_re.match?(g["name"].to_s)
    end
    unless kr_names.empty?
      Value["proxy-groups"].reject! { |g| g.is_a?(Hash) && kr_names.include?(g["name"].to_s) };
      Value["proxy-groups"].each do |g|
        next unless g.is_a?(Hash) && g["proxies"].is_a?(Array)
        g["proxies"].reject! { |p| kr_names.include?(p.to_s) };
      end
      YAML.LOG_TIP("屏蔽韩国节点: 已移除组 " + kr_names.join(" | "));
    end
  end

  begin
    YAML.dump(Value, ARGV[0]);
  rescue Exception => e
    YAML.LOG_ERROR("Write file failed:【" + e.message + "】");
  end
end
' "$CONFIG_FILE" 2>>"$LOG_FILE"
{END_MARK}

'''


def read_text(repo_root):
    path = repo_root + "/" + TARGET
    try:
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    except FileNotFoundError:
        return None


def write_text(repo_root, content):
    with open(repo_root + "/" + TARGET, "w", encoding="utf-8") as fh:
        fh.write(content)


def apply(repo_root):
    """幂等: 已有标记则跳过; 没有则插入。返回 (ok, msgs)。"""
    text = read_text(repo_root)
    if text is None:
        return False, ["找不到 %s" % TARGET]
    if BEGIN_MARK in text:
        # 已打过: 检查内容是否是最新的(白名单/正则齐全), 不齐则原地替换
        if "剩余流量" not in text or "佐罗优选.yaml|佐罗订阅.yaml" not in text:
            new_block = BLOCK.replace("{BEGIN_MARK}", BEGIN_MARK).replace("{END_MARK}", END_MARK)
            pattern = re.escape(BEGIN_MARK) + r".*?" + re.escape(END_MARK)
            new_text, n = re.subn(pattern, new_block.rstrip("\n"), text, flags=re.S)
            if n == 1:
                write_text(repo_root, new_text)
                return True, ["刷新了已存在的本地段(旧版缺少信息行排除)"]
            return False, ["已存在的本地段无法原地替换(n=%d)" % n]
        return True, ["已打(跳过)"]
    block = BLOCK.replace("{BEGIN_MARK}", BEGIN_MARK).replace("{END_MARK}", END_MARK)
    if ANCHOR in text:
        text = text.replace(ANCHOR, ANCHOR + "\n\n" + block, 1)
    else:
        # 退路: 在 shebang 行之后插入
        m = re.search(r"^#!.*\n", text, flags=re.M)
        text = text[: m.end()] + "\n" + block + text[m.end():]
    write_text(repo_root, text)
    return True, ["已插入本地段(openclash-sub-info-exclude)"]


def detect_upstream_fixed(repo_root):
    """上游若自己在 custom 脚本里实现了信息行排除, 就跟随上游。"""
    text = read_text(repo_root)
    if text is None:
        return False, []
    if "剩余流量" in text and "exclude-filter" in text and BEGIN_MARK not in text:
        return True, ["上游 custom 脚本已自行排除信息行(含'剩余流量'+exclude-filter), 放弃本地补丁"]
    return False, []
