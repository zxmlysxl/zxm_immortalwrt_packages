#!/bin/sh
. /usr/share/openclash/ruby.sh
. /usr/share/openclash/log.sh
. /lib/functions.sh

# This script is called by /etc/init.d/openclash
# Add your custom overwrite scripts here, they will take effect after the OpenClash own scripts

LOG_TIP "Start Running Custom Overwrite Scripts..."
LOGTIME=$(echo $(date "+%Y-%m-%d %H:%M:%S"))
LOG_FILE="/tmp/openclash.log"
#Config Path
CONFIG_FILE="$1"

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
# 本脚本在每次配置重建时执行, 订阅更新后依然生效。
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
  # 2026-12-17: 信息行也要从 provider 源头排除; 组名清理仍只匹配韩国,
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

    #Arguments are parsed literally, \ ; and $( ) need no escaping; code arguments must pass the
    #AST whitelist (system/send/File./ENV, backticks and %x are rejected), quoted data and
    #plain values are not affected; use a single quoted argument for a literal dollar sign
    #Simple Demo:
    #Key Overwrite Demo
    #1--config path
    #2--key name
    #3--value
    #ruby_edit "$CONFIG_FILE" "['redir-port']" "7892"
    #ruby_edit "$CONFIG_FILE" "['secret']" "'123456'"
    #ruby_edit "$CONFIG_FILE" "['dns']['enable']" "true"
    #ruby_edit "$CONFIG_FILE" "['dns']['proxy-server-nameserver']" "['https://doh.pub/dns-query','https://223.5.5.5:443/dns-query']"

    #Hash Overwrite Demo
    #1--config path
    #2--key name
    #3--hash type value
    #ruby_edit "$CONFIG_FILE" "['dns']['nameserver-policy']" "{'+.msftconnecttest.com'=>'114.114.114.114', '+.msftncsi.com'=>'114.114.114.114', 'geosite:gfw'=>['https://dns.cloudflare.com/dns-query', 'https://dns.google/dns-query#ecs=1.1.1.1/24&ecs-override=true'], 'geosite:cn'=>['114.114.114.114'], 'geosite:geolocation-!cn'=>['https://dns.cloudflare.com/dns-query', 'https://dns.google/dns-query#ecs=1.1.1.1/24&ecs-override=true']}"
    #ruby_edit "$CONFIG_FILE" "['sniffer']" "{'enable'=>true, 'parse-pure-ip'=>true, 'force-domain'=>['+.netflix.com', '+.nflxvideo.net', '+.amazonaws.com', '+.media.dssott.com'], 'skip-domain'=>['+.apple.com', 'Mijia Cloud', 'dlg.io.mi.com', '+.oray.com', '+.sunlogin.net'], 'sniff'=>{'TLS'=>nil, 'HTTP'=>{'ports'=>[80, '8080-8880'], 'override-destination'=>false}}}"

    #Map Edit Demo
    #1--config path
    #2--map name
    #3--key name
    #4--sub key name
    #5--value
    #ruby_map_edit "$CONFIG_FILE" "['proxy-providers']" "HK" "['url']" "http://test.com"

    #Hash Merge Demo
    #1--config path
    #2--key name
    #3--hash
    #ruby_merge_hash "$CONFIG_FILE" "['proxy-providers']" "'TW'=>{'type'=>'http', 'path'=>'./proxy_provider/TW.yaml', 'url'=>'https://gist.githubusercontent.com/raw/tw_clash', 'interval'=>3600, 'health-check'=>{'enable'=>true, 'url'=>'http://cp.cloudflare.com/generate_204', 'interval'=>300}}"
    #ruby_merge_hash "$CONFIG_FILE" "['rule-providers']" "'Reject'=>{'type'=>'http', 'behavior'=>'classical', 'url'=>'https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/refs/heads/master/Clash/Apple.list', 'path'=>'./rule_provider/Apple.list', 'interval'=>86400}"

    #Array Edit Demo
    #1--config path
    #2--key name
    #3--match key name
    #4--match key value
    #5--target key name
    #6--target key value
    #ruby_arr_edit "$CONFIG_FILE" "['proxy-groups']" "['name']" "Proxy" "['type']" "smart"
    #ruby_arr_edit "$CONFIG_FILE" "['dns']['nameserver']" "" "114.114.114.114" "" "119.29.29.29"

    #Array Insert Value Demo:
    #1--config path
    #2--key name
    #3--position(start from 0, end with -1)
    #4--value
    #ruby_arr_insert "$CONFIG_FILE" "['dns']['nameserver']" "0" "114.114.114.114"

    #Array Insert Hash Demo:
    #1--config path
    #2--key name
    #3--position(start from 0, end with -1)
    #4--hash
    #ruby_arr_insert_hash "$CONFIG_FILE" "['proxy-groups']" "0" "{'name'=>'Disney', 'type'=>'select', 'disable-udp'=>false, 'use'=>['TW', 'SG', 'HK']}"
    #ruby_arr_insert_hash "$CONFIG_FILE" "['proxies']" "0" "{'name'=>'HKG 01', 'type'=>'ss', 'server'=>'cc.hd.abc', 'port'=>'12345', 'cipher'=>'aes-128-gcm', 'password'=>'123456', 'udp'=>true, 'plugin'=>'obfs', 'plugin-opts'=>{'mode'=>'http', 'host'=>'microsoft.com'}}"
    #ruby_arr_insert_hash "$CONFIG_FILE" "['listeners']" "0" "{'name'=>'name', 'type'=>'shadowsocks', 'port'=>'12345', 'listen'=>'0.0.0.0', 'rule'=>'sub-rule-1', 'proxy'=>'proxy'}"

    #Array Insert Other Array Demo:
    #1--config path
    #2--key name
    #3--position(start from 0, end with -1)
    #4--array
    #ruby_arr_insert_arr "$CONFIG_FILE" "['dns']['proxy-server-nameserver']" "0" "['https://doh.pub/dns-query','https://223.5.5.5:443/dns-query']"

    #Array Insert From Yaml File Demo:
    #1--config path
    #2--key name
    #3--position(start from 0, end with -1)
    #4--value file path
    #5--value key name in #4 file
    #ruby_arr_add_file "$CONFIG_FILE" "['dns']['fallback-filter']['ipcidr']" "0" "/etc/openclash/custom/openclash_custom_fallback_filter.yaml" "['fallback-filter']['ipcidr']"

    #Delete Array Value Demo:
    #1--config path
    #2--key name
    #3--value
    #ruby_delete "$CONFIG_FILE" "['dns']['nameserver']" "114.114.114.114"

    #Array Head Insert From Yaml File Demo:
    #1--config path
    #2--key name
    #3--value file path
    #4--value path in #3 file
    #ruby_arr_head_add_file "$CONFIG_FILE" "['rules']" "/etc/openclash/custom/openclash_custom_rules.list" "['rules']"

    #Cover Value From Yaml File Demo(the key is removed when #3 file is missing):
    #1--config path
    #2--key name
    #3--value file path
    #4--value key name in #3 file
    #ruby_cover "$CONFIG_FILE" "['dns']['nameserver']" "/etc/openclash/custom/openclash_custom_dns.yaml" "nameserver"

    #Hash Merge From Yaml File Demo:
    #1--config path
    #2--key name
    #3--value file path
    #4--hash path in #3 file
    #ruby_merge "$CONFIG_FILE" "['dns']" "/etc/openclash/custom/openclash_custom_dns.yaml" "['dns']"

    #Array Unique Demo:
    #1--config path
    #2--key name
    #ruby_uniq "$CONFIG_FILE" "['dns']['nameserver']"

    #Unicode Demo(Chinese and emoji are supported in key names and values):
    #ruby_edit "$CONFIG_FILE" "['secret']" "'中文😀密钥'"
    #ruby_edit "$CONFIG_FILE" "['hosts']['例子.local']" "'1.2.3.4'"

    #Delete Key Demo:
    #1--config path
    #2--key name(empty means the top level)
    #3--key name
    #ruby_delete "$CONFIG_FILE" "['dns']" "nameserver"
    #ruby_delete "$CONFIG_FILE" "" "dns"

    #Ruby Script Demo:
    #ruby -ryaml -rYAML -I "/usr/share/openclash" -E UTF-8 -e "
    #   begin
    #      Value = YAML.load_file('$CONFIG_FILE');
    #   rescue Exception => e
    #      puts '${LOGTIME} [error] Load File Failed,【' + e.message + '】';
    #   end;

        #General
    #   begin
    #   Thread.new{
    #      Value['redir-port']=7892;
    #      Value['tproxy-port']=7895;
    #      Value['port']=7890;
    #      Value['socks-port']=7891;
    #      Value['mixed-port']=7893;
    #   }.join;

    #   rescue Exception => e
    #      puts '${LOGTIME} [error] Set General Failed,【' + e.message + '】';
    #   ensure
    #      YAML.dump(Value, '$CONFIG_FILE');
    #   end" 2>/dev/null >> $LOG_FILE

exit 0