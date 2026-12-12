#!/usr/bin/env bash
#
# 组装前端的「跨平台入口」—— 只做一件事：找到真正的 build-frontend.sh 并执行它。
#
# ===== 为什么需要这一层 =====
#
# tauri.conf.json 的 beforeBuildCommand 会在**三种不同的工作目录**下执行，
# 而且执行它的 shell 在 Linux 和 Windows 上还不一样。这两个差异叠在一起，
# 直接写一条命令必然在某一端挂掉：
#
#   ① cwd 不固定（实测）：
#        · 本地手工 `cargo tauri build`        → desktop/src-tauri/
#        · CI 的 bundle job（Linux）           → desktop/     ← 实测日志
#        · CI 的 bundle job（Windows）         → desktop/     ← 实测日志
#      早期版本只写了 `bash ../build-frontend.sh`：本地能跑，
#      CI 上因为 cwd 是 desktop/ 而解析成仓库根的上层 → 127 找不到文件。
#
#   ② 执行 shell 不跨平台：
#        · Linux  → sh -c '<命令>'
#        · Windows→ cmd /S /C '<命令>'
#      Windows 那条会把带单引号、`$(...)` 命令替换的复合命令解析坏 ——
#      实测报 `syntax error near unexpected token '('`。
#      所以**不能**把探测逻辑写在 beforeBuildCommand 里。
#
# 现在 beforeBuildCommand 只写 `bash run-before-build.sh`（一个词），
# 所有分支判断都回到 bash 里做 —— bash 在两端都可用
# （Windows runner 上是 Git for Windows 的 bash.EXE）。
#
# ===== 按顺序尝试的候选路径 =====
#
#   build-frontend.sh          ← cwd 是 desktop/（CI）
#   ../build-frontend.sh       ← cwd 是 desktop/src-tauri/（本地手工）
#   desktop/build-frontend.sh  ← cwd 是仓库根
#
# 都不在就报错并打印 cwd —— 让人一眼看出是哪个环境的目录不对，
# 而不是拿到一个「找不到文件」但不知道从哪儿找的空错误。

set -uo pipefail

for f in build-frontend.sh ../build-frontend.sh desktop/build-frontend.sh; do
  if [ -f "$f" ]; then
    echo "[before-build] 找到 ${f}（cwd=$(pwd)）"
    exec bash "$f"
  fi
done

echo "[before-build] ❌ 找不到 build-frontend.sh" >&2
echo "[before-build]    cwd = $(pwd)" >&2
echo "[before-build]    试过：build-frontend.sh / ../build-frontend.sh / desktop/build-frontend.sh" >&2
echo "[before-build]    正常情况这三个里必有一个命中；全不中说明目录结构变了，" >&2
echo "[before-build]    请同步更新本脚本的候选列表与 tauri.conf.json 的 beforeBuildCommand。" >&2
exit 1
