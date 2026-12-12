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

echo "── Java · 整包编译（android.jar: ${ANDROID_JAR}）"

# ---------------------------------------------------------------------------
# R.java 必须**现生成**，不能复用 android/build-manual/gen 里的那份。
#
# 这是 1.5.4 发版时 CI 红掉的根因（本脚本第一版就栽在这里）：
#   android/build-manual/ 是**本地构建产物目录**，不在 git 里。
#   本机跑的时候它恰好存在，所以本地全绿；CI 是全新 checkout，
#   R.java 根本不存在 → PlaybackService / HttpBridge 里 3 处
#   `R.drawable.*` 直接报 "package R does not exist" → Java 段红 → 整个 build 红。
#
# 这个坑的教训值得写下来：**「本地能跑」不等于「CI 能跑」**，
# 判据一旦依赖未入库的构建产物，就必须显式检查它的存在性并且能自己生成。
# 现在的做法是用 aapt2 link 现场生成 —— 与 build.yml 第 11 步同一套路，
# 也是 Android 构建的标准流程，不依赖任何本地残留物。
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# 找 aapt2 时**必须验证它真的能跑**，不能只看文件存在。
#
# 本机是 aarch64 proot 环境，SDK 里 build-tools/36.0.0 与 37.0.0 的 aapt2
# 是 x86-64 二进制（靠 qemu 包装），在这里直接 `exec: qemu-x86_64: not found`。
# 第一版只判断 `-x`，于是选中了 37.0.0，把 Java 段判成失败 —— 而产品代码
# 一行问题都没有，纯粹是选错二进制。
#
# 所以：**逐个试用**，能跑 `aapt2 version` 的那个才算数。
# 这一条同时让脚本在 CI（x86 机器，哪个版本都能跑）和本机（只有 34.0.0 能跑）
# 都选到正确的工具，不需要按平台写死版本号。
# ---------------------------------------------------------------------------
find_aapt2() {
  local cands=()
  # 1) PATH 里现成的
  if command -v aapt2 >/dev/null 2>&1; then
    cands+=("$(dirname "$(command -v aapt2)")")
  fi
  # 2) SDK 里各版本 build-tools —— 从新到旧试
  for base in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" /root/android-sdk "$HOME/Android/Sdk" \
              /usr/local/lib/android/sdk; do
    [ -z "$base" ] && continue
    for d in $(ls -d "$base"/build-tools/*/ 2>/dev/null | sort -Vr); do
      cands+=("${d%/}")
    done
  done
  for d in "${cands[@]}"; do
    [ -x "$d/aapt2" ] || continue
    # 真跑一次：跑不起来（架构不对 / 缺 qemu）就跳过
    if "$d/aapt2" version >/dev/null 2>&1; then
      echo "$d"
      return 0
    fi
  done
  return 1
}

BT="$(find_aapt2 || true)"

MANIFEST="$ROOT/android/app/src/main/AndroidManifest.xml"
RESDIR="$ROOT/android/app/src/main/res"
if [ -z "$BT" ] || [ ! -x "$BT/aapt2" ]; then
  warn "跳过「Java 整包编译」验证：找不到 aapt2（设 ANDROID_HOME 或 ANDROID_JAR 旁的 build-tools）"
  exit 0
fi
if [ ! -f "$MANIFEST" ] || [ ! -d "$RESDIR" ]; then
  warn "跳过「Java 整包编译」验证：找不到 AndroidManifest.xml 或 res/ 目录"
  exit 0
fi

echo "   → aapt2 compile + link 生成 R.java（${BT}）"
mkdir -p "$OUT/gen" "$OUT/res"
if ! "$BT/aapt2" compile --dir "$RESDIR" -o "$OUT/res/compiled.zip" 2>"$OUT/aapt2.log"; then
  echo "✖ aapt2 compile 失败："
  sed -n '1,30p' "$OUT/aapt2.log"
  exit 1
fi
# ---------------------------------------------------------------------------
# 源码 manifest 按 AGP 8 的写法**不带 package**（build-apk.sh 用
# --rename-manifest-package 注入），但 aapt2 link 自身要求必须有。
# 所以先在临时副本里补上，源码一行不动 —— 与 build.yml 第 11 步同一做法。
# ---------------------------------------------------------------------------
python3 - "$MANIFEST" "$OUT/AndroidManifest.xml" <<'PYEOF'
import re, sys
src = open(sys.argv[1], encoding='utf-8').read()
def inject(m):
    tag = m.group(0)
    return tag if 'package=' in tag else tag.replace('<manifest', '<manifest package="com.ripple.app"', 1)
out, n = re.subn(r'<manifest[ ][^>]*>', inject, src, count=1)
if n != 1:
    sys.exit('找不到 <manifest> 开标签，manifest 格式异常')
open(sys.argv[2], 'w', encoding='utf-8').write(out)
PYEOF
if [ ! -f "$OUT/AndroidManifest.xml" ]; then
  echo "✖ 注入 package 属性失败"
  exit 1
fi

if ! "$BT/aapt2" link -o "$OUT/gen/base.apk" -I "$ANDROID_JAR" \
    --manifest "$OUT/AndroidManifest.xml" --java "$OUT/gen" \
    --min-sdk-version 24 --target-sdk-version 34 \
    --version-code 1 --version-name 0.0.0 \
    "$OUT/res/compiled.zip" 2>>"$OUT/aapt2.log"; then
  echo "✖ aapt2 link 失败："
  sed -n '1,30p' "$OUT/aapt2.log"
  exit 1
fi
R_JAVA="$OUT/gen/com/ripple/app/R.java"
if [ ! -f "$R_JAVA" ]; then
  echo "✖ aapt2 link 之后没有生成 R.java（期望 ${R_JAVA}）"
  exit 1
fi

# shellcheck disable=SC2046
if ! javac -encoding UTF-8 -nowarn -source 17 -target 17 -classpath "$ANDROID_JAR" -d "$OUT/all" \
    $(find "$SRC" "$OUT/gen" -name '*.java') 2>"$OUT/javac2.log"; then
  echo "✖ Java 整包编译失败："
  sed -n '1,30p' "$OUT/javac2.log"
  exit 1
fi
echo "✔ 整包编译通过（$(find "$OUT/all" -name '*.class' | wc -l) 个 class，R.java 现生成）"
