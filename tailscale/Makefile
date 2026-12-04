# SPDX-License-Identifier: GPL-3.0-only
#
# Copyright (C) 2024 asvow (upstream luci-app-tailscale)
# Tailscale main package: official static amd64 binaries repackaged as OpenWrt apk/ipk.
#
# OpenWrt 上游源里 tailscale 主包最高只到 1.104.x，够不到 1.106.x。
# 本包直接取 Tailscale 官方 1.106.3 的 x86_64 静态 Go 二进制（无动态依赖，
# OpenWrt amd64 直接可跑），封装成 apk/ipk，让路由器 tailscale 主包能跟
# iPhone(1.106.3) 做 Hybrid WireGuard Handshake。
#
# 二进制随仓库一起存放（binary/ 目录），CI 构建时离线可用，无需联网下载。

include $(TOPDIR)/rules.mk

PKG_NAME:=tailscale
PKG_VERSION:=1.106.3
PKG_RELEASE:=1

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Tailscale client (official 1.106.3 static amd64 binaries)
  URL:=https://tailscale.com/
  MAINTAINER:=zuoxm
  DEPENDS:=+kmod-tun
  ARCH:=x86_64
  CONFLICTS:=tailscale
  PROVIDES:=tailscale
endef

define Package/$(PKG_NAME)/description
Tailscale 1.106.3 official static amd64 binaries (tailscale + tailscaled),
repackaged as an OpenWrt apk/ipk. No dynamic dependencies; runs directly on
x86_64 OpenWrt/iStore/ImmortalWrt.

This package provides the new tailscaled/tailscale CLI so the device can
complete Hybrid WireGuard Handshake with newer peers (e.g. iPhone 1.106.x).
It intentionally conflicts with and provides the "tailscale" package name so
that luci-app-tailscale's dependency on "+tailscale" is satisfied by this
newer build rather than the old 1.104.x one from the OpenWrt feeds.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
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
	ln -sf /usr/sbin/tailscaled $(1)/usr/sbin/tailscaled
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
