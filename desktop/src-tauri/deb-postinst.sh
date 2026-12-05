#!/bin/sh
#
# Ripple 桌面端的 deb 安装后脚本（1.4.6）。
#
# 为什么要它：deb 把一个 .desktop 文件和三个尺寸的图标装进
# /usr/share/applications 与 /usr/share/icons/hicolor/，但**这两个目录都带缓存**
# （desktop-file 的 mimeinfo 缓存、hicolor 的图标缓存）。不刷新的话，
# 装完在应用菜单里可能看不到图标、或者仍显示旧的：
#
#   · dpkg -i 不会自动跑这两个命令（那是 apt 的事，且 apt 也只在依赖触发时跑）
#   · 用户直接下 .deb 双击安装（gnome-software / gdebi）走的正是 dpkg 路径
#
# 两个命令都做了「有没有装」的判断：极小化的容器/服务器环境里可能没有
# desktop-file-utils 或 gtk-update-icon-cache，那不是错误，静默跳过即可 ——
# 绝不因为刷新缓存失败就让安装过程返回非 0（那会让 dpkg 把包标记成
# half-configured，比图标不刷新严重得多）。
#   set -e 因此不在这里用，命令全部用 `|| true` 兜底。

set -u

if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q /usr/share/applications >/dev/null 2>&1 || true
fi

if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    # -q 静默、-t 只在缓存过期时重建、-f 忽略缓存里的时间戳校验
    gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi

exit 0
