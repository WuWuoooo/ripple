#!/usr/bin/env bash
# ------------------------------------------------------------------
# Ripple · Java 层回归测试（1.5.4 新增）
#
# 为什么需要这个脚本（审查 1.5.3 第 10 节的结论）：
#   D-1~D-7 整条下载链路是当时唯一「高风险但零自动化护栏」的一组。
#   1.5.2 的 D-1「看门狗只置标志位、从不 abort」假修，就是因为
#   Java 层没有任何能跑红的测试，只能靠人读 800 行带大段注释的源码 ——
#   而那种写法**读起来非常像已经修好了**。
#
#   1.5.4 把判据抽成零 Android 依赖的 DownloadLogic，于是可以在纯 JVM 上
#   真跑。测的是产品线上执行的那份代码，不是复制品、不是桩子。
#
# 依赖：
#   · JDK 17+（javac / java 在 PATH 里）
#   · android.jar —— 只为了编译 UpdateChecker 做「整包能编译」验证，
#     DownloadLogic 与它的测试本身不需要 Android
#
# 找不到依赖时的行为：**skip 并明确打印警告**，退出码 0。
#   为什么不是失败：CI 的 node 段不依赖 Java；把 Java 缺环境做成硬失败，
#   会让「只想跑 JS 测试」的人也过不去。但必须打印警告 ——
#   静默 skip 是「看着有护栏、实际零」的另一种形态。
#
# 用法：
#   bash tests/java/run-java-tests.sh            # 默认
#   ANDROID_JAR=/path/to/android.jar bash tests/java/run-java-tests.sh
# ------------------------------------------------------------------
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT

warn() { echo "::warning::$*" 2>/dev/null || echo "⚠️ $*"; }

# ---------- 1. 找 JDK ----------
if ! command -v javac >/dev/null 2>&1 || ! command -v java >/dev/null 2>&1; then
  warn "跳过 Java 测试：找不到 javac/java（装 JDK 17+ 后可跑）"
  echo "ℹ java tests 0"
  echo "ℹ java skipped=1"
  exit 0
fi

# ---------- 2. 找 android.jar ----------
# UpdateChecker 依赖 android.*，没有 android.jar 就编不了整包。
# 但 DownloadLogic 与它的测试**不需要** Android —— 所以分两步：
# 有 jar 就跑完整验证（含整包编译），没有就只跑纯逻辑测试。
ANDROID_JAR="${ANDROID_JAR:-}"
if [ -z "$ANDROID_JAR" ]; then
  for p in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" /root/android-sdk "$HOME/Android/Sdk"; do
    [ -z "$p" ] && continue
    cand="$(ls -d "$p"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -1)"
    if [ -n "$cand" ]; then ANDROID_JAR="$cand"; break; fi
  done
fi

SRC="$ROOT/android/app/src/main/java/com/ripple/app"

# ---------- 3. 纯逻辑测试（不依赖 Android，永远能跑）----------
echo "── Java · DownloadLogic 行为测试"
if ! javac -nowarn -d "$OUT/logic" "$SRC/DownloadLogic.java" "$HERE/DownloadLogicTest.java" 2>"$OUT/javac1.log"; then
  echo "✖ Java 测试编译失败："
  sed -n '1,30p' "$OUT/javac1.log"
  exit 1
fi
# -Dripple.src 把 UpdateChecker.java 的路径传给测试 —— 那条「看门狗真 disconnect」
# 的护栏要读源码（判据在 Android 类里，纯 JVM 造不出实例，只能做去注释的源码级检查）。
if ! java -Dripple.src="$SRC/UpdateChecker.java" -cp "$OUT/logic" com.ripple.app.DownloadLogicTest; then
  echo "✖ Java 行为测试失败"
  exit 1
fi

# ---------- 4. 整包编译验证（需要 android.jar）----------
if [ -z "$ANDROID_JAR" ] || [ ! -f "$ANDROID_JAR" ]; then
  warn "跳过「Java 整包编译」验证：找不到 android.jar（设 ANDROID_JAR 可指定）"
  exit 0
fi

echo "── Java · 整包编译（android.jar: $ANDROID_JAR）"
R_JAVA="$ROOT/android/build-manual/gen/com/ripple/app/R.java"
EXTRA=""
[ -f "$R_JAVA" ] && EXTRA="$R_JAVA"
# shellcheck disable=SC2086
if ! javac -nowarn -source 17 -target 17 -cp "$ANDROID_JAR" -d "$OUT/all" \
    $(find "$SRC" -name '*.java') $EXTRA 2>"$OUT/javac2.log"; then
  echo "✖ Java 整包编译失败："
  sed -n '1,30p' "$OUT/javac2.log"
  exit 1
fi
echo "✔ 整包编译通过（$(find "$OUT/all" -name '*.class' | wc -l) 个 class）"
