# SPDX-License-Identifier: GPL-3.0-only
#
# Copyright (C) 2024 asvow (upstream luci-app-tailscale)
# Tailscale main package: official static amd64 binaries repackaged as OpenWrt apk/ipk.
#
# OpenWrt 上游源里 tailscale 主包最高只到 1.104.x，够不到 1.106.x。
# 本包取 Tailscale 官方最新稳定版(当前 $(PKG_VERSION)) 的 x86_64 静态 Go 二进制
# （无动态依赖，OpenWrt amd64 直接可跑），封装成 apk/ipk，让路由器 tailscale 主包
# 能跟 iPhone 做 Hybrid WireGuard Handshake。
#
# 二进制随仓库一起存放（binary/ 目录）；auto_repo.yml 每天自动拉取官方最新稳定版
# 更新 binary/ + PKG_VERSION + SHA1，因此每次固件编译用的就是最新主包，无需运行时联网。
# CI 构建离线可用，binary/SHA1 校验保证完整性。

include $(TOPDIR)/rules.mk

PKG_NAME:=tailscale
PKG_VERSION:=1.106.4
PKG_RELEASE:=4

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Tailscale client (official $(PKG_VERSION) static amd64 binaries)
  URL:=https://tailscale.com/
  MAINTAINER:=zuoxm
  DEPENDS:=+kmod-tun
  ARCH:=x86_64
  # 注意: 不写 CONFLICTS:=tailscale(包名==conflicts 名=自冲突),
  # 否则 OpenWrt install_list 生成器把主包判为"自冲突"而不装入 rootfs.
  # 靠 PROVIDES:=tailscale + 高版本(PKG_VERSION)即可在 apk 里替换官方 feed
  # 的旧版 tailscale(同 provides 名按版本择高), 无需显式 conflict.
  PROVIDES:=tailscale
endef

define Package/$(PKG_NAME)/description
Tailscale $(PKG_VERSION) official static amd64 binaries (tailscale + tailscaled),
repackaged as an OpenWrt apk/ipk. No dynamic dependencies; runs directly on
x86_64 OpenWrt/iStore/ImmortalWrt.

This package provides the new tailscaled/tailscale CLI so the device can
complete Hybrid WireGuard Handshake with newer peers (e.g. iPhone 1.106.x).
It intentionally conflicts with and provides the "tailscale" package name so
that luci-app-tailscale's dependency on "+tailscale" is satisfied by this
newer build rather than the old 1.104.x one from the OpenWrt feeds.

The version is auto-updated daily by auto_repo.yml to the latest Tailscale
official stable release.
endef

# 完整性校验：binary/ 里的两个二进制必须与 binary/*.sha1 匹配。
# 防止仓库里的二进制被篡改/损坏（auto_repo 每天更新时也会重算 SHA1）。
define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	@echo "Verifying tailscale binary SHA1 against binary/*.sha1 ..."
	( cd $(CURDIR)/binary && sha1sum -c tailscale.sha1 tailscaled.sha1 )
	cp -f $(CURDIR)/binary/tailscale $(PKG_BUILD_DIR)/tailscale
	cp -f $(CURDIR)/binary/tailscaled $(PKG_BUILD_DIR)/tailscaled
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
# 首次安装：把 tailscaled 的 state 目录建好（与上游 luci-app-tailscale 的
# init 脚本 CONFIG_PATH=/var/lib/tailscale 保持一致）。
mkdir -p /var/lib/tailscale
mkdir -p /etc/tailscale
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
# 卸载前：停掉 tailscaled，保留 state（密钥）给用户决定。
/etc/init.d/tailscale stop 2>/dev/null
exit 0
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/tailscaled $(1)/usr/sbin/tailscaled
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/tailscale $(1)/usr/sbin/tailscale
	# CLI 软链到 /usr/bin，兼容脚本里写 /usr/bin/tailscale 的调用
	ln -sf /usr/sbin/tailscale $(1)/usr/bin/tailscale
	# 注意: tailscaled 是实体二进制(守护进程), 不要软链覆盖它.
	# 旧版误写 ln -sf /usr/sbin/tailscaled .../usr/sbin/tailscaled(指向自己),
	# 会把刚装好的实体 tailscaled 替换成坏 self-symlink, 导致守护进程起不来.
	# init 脚本不在本包里: /etc/init.d/tailscale 由 luci-app-tailscale 提供
	# (完整版服务脚本, 带 firewall worker / UCI / MSCC)。
	# 两个包同时安装同一路径会被 apk 拒绝:
	# "trying to overwrite etc/init.d/tailscale owned by luci-app-tailscale"
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
