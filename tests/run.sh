#!/usr/bin/env bash
#
# 跑 tests/ 下的全部单元测试，并对「被静默 skip 的用例数」立一道闸。
#
# 为什么不让 CI 直接写 `node --test tests/`：
#   多数 Node 版本支持把目录传给 --test，但实测本机的 Node 24.22.1（arm64 构建）
#   会把目录当成模块去 import，报 ERR_UNSUPPORTED_DIR_IMPORT / MODULE_NOT_FOUND。
#   这里显式展开成文件列表再交给 --test，任何 Node 18+ 都能跑，CI 与本机行为一致。
#
# 跑法：
#   bash tests/run.sh
#   RIPPLE_MAX_SKIP=2 bash tests/run.sh       # 允许多少条 skip（默认 0）
#   RIPPLE_JSDOM=<dir>/node_modules/jsdom bash tests/run.sh   # 补上 i18n 那 8 条
#
# ---------------------------------------------------------------------------
# 为什么这个脚本不再用 `exec node --test`，而是「先捕获输出再断言」（N-8）
#
# 上一版是 `exec node --test "${files[@]}"` —— exec 让 node 直接接管进程，
# 退出码自然透传，很干净。但它也意味着**脚本拿不到任何输出**，于是
# 「有几条被 skipped」这件事永远没人看。
#
# 后果有多严重（1.4.0 审查 N-8 实测）：CI 不装 jsdom →
# tests/i18n.test.js 里 8 条回调层用例全部 `{ skip: NO_JSDOM }`，
# 其中 3 条还是**元测试**（它们才是证明「判据真的会红」的东西）。
# CI 报出来的是 `pass 270 / fail 0 / skipped 8` —— 读起来和全绿一模一样，
# 但那条防线在 CI 上**根本不存在**。这个坑上一版（M-10）已经记过一次，
# 当时完全没修，这次必须由机器守住。
#
# 所以现在改成：把 node 的输出同时灌进终端和日志文件，跑完再从日志里
# 解析 `ℹ skipped N`，然后**把两者各自的失败都算进最终退出码**。
#
# 三个容易写错、这里特意处理掉的点：
#
#   ① **不能丢失 node 自己的退出码**。以前 exec 天然透传；现在中间插了一层
#      管道，`$?` 拿到的是 tee 的退出码，永远是 0。所以用 PIPESTATUS[0]
#      取管道里第一个命令（node）的状态，并显式 set +e 让脚本活到断言之后。
#      这条是本脚本唯一真正的正确性要求 —— 它坏了就等于「测试失败也报绿」。
#
#   ② skip 的判据必须按「解析出来的总数」而不是「文件里出现 skip 字样」。
#      node --test 的汇总行是 `ℹ skipped N`（前面有 ℹ，不是 ASCII），
#      grep 时不能指望 `^skipped`。同时也要容忍没有 skip 行（skipped=0 时
#      老版本 Node 不打印这一行）——那种情况按 0 处理，不能当成「解析失败」。
#
#   ③ 解析不到「总用例数」要**明确报错**，不能静默当成 0 通过。
#      否则 node 换了输出格式（比如未来改成 TAP）时，这道闸会安静失效 ——
#      那正是它要防的那种失败模式。
# ---------------------------------------------------------------------------
#
set -uo pipefail

cd "$(dirname "$0")/.."

files=()
# 需要独占资源（headless Chrome）的文件单独收集，稍后串行跑。
# 为什么拆出来：这些用例要拉起真浏览器加载整个前端（约 4~9s/条），
# 与其余 23 个纯 Node/JS 文件并行时会抢 CPU，导致页面没加载完就断言 ——
# 实测并发跑 UI 用例偶发读到 rail='(unset)'（页面根本没起来）。
# 把它们串行、其余保持并行，既能拿回速度，又不会互相干扰。
heavy=()
while IFS= read -r f; do
  case "$f" in
    # 1.5.1：accordion-collapse-height.test.js 也进独占组。
    #
    # 它和 desktop-ui-700 是同一类测试：起 headless Chrome、加载真实页面、
    # 点开设置页手风琴、按帧量 getBoundingClientRect。并行跑时会和别的
    # Chrome 抢 CPU/内存，表现为「点击还没生效就去量」——
    # 量到的仍是展开态高度（实测 76px），两条断言一起红。
    #
    # 症状辨识度很高：**单独跑必绿、全量跑偶发红**，而且红出来的数值
    # 正好等于展开态高度。1.5.0 发版时我把它当成「偶发噪声」放过去了，
    # 这次查清楚根因是并发资源竞争，不是产品问题，但也不能再留着重跑。
    # 1.6.0 第三轮：release-1.5.5.test.js 也进独占组。
    #
    # 它第 ⑤ 条要逐帧采「分组折叠收起」的中间帧（要求 ≥2 帧落在高度还在
    # 收缩的区间）。rAF 在 headless Chrome 里会被节流，**机器负载越高帧越少**；
    # 而它一直跑在并行段，与其它起 Chrome 的文件抢 CPU。
    #
    # 实测（2026-12-12）：单独跑 2/2 绿；全量跑连续 3 次都红，
    # 失败信息是「没采到「高度正在收缩」的中间帧（0 帧）」——
    # 也就是过渡还没推进就采完了，不是产品行为变了。
    #
    # 这与上面 accordion-collapse-height 记的是同一个根因（第 3 次复发），
    # 所以按同一套办法处理：归进 heavy 组，串行独占跑。
    #
    # ⚠️ 1.6.0 代码审查 D-3 的复核结论：**归进 heavy 组并没有根治它**。
    # heavy 组解决的是「跨文件抢 CPU」，而单文件内的 rAF 节流不受它影响 ——
    # 审查实测在同一台机器上连续跑 3 次仍有 2 次红（基线 HEAD 上同样红，
    # 所以不是 1.6.0 回归，但会让 1.6.0 的 CI 随机变红）。
    #
    # 真正的修法在那条用例内部（已改）：采样改成 rAF + setInterval 双通道，
    # 判据从「帧数 >= 10」改成「首末帧时间跨度 >= 400ms」，采样不足时重试
    # 最多 2 次。heavy 组保留 —— 两个手段各治一半，不互相替代。
    */desktop-ui-700.test.js|*/accordion-collapse-height.test.js|*/release-1.5.5.test.js|*/real-browser-token.test.js) heavy+=("$f") ;;
    *) files+=("$f") ;;
  esac
done < <(find tests -type f -name '*.test.js' | sort)

if [ ${#files[@]} -eq 0 ]; then
  echo "tests/ 下没有找到 *.test.js" >&2
  exit 1
fi

echo "运行 ${#files[@]} 个测试文件："
printf '  %s\n' "${files[@]}"
echo

log="$(mktemp "${TMPDIR:-/tmp}/ripple-tests.XXXXXX.log")"
# 无论怎么退出都清掉临时日志；日志本身只为本次断言服务
trap 'rm -f "$log"' EXIT

# 用 tee 同时喂终端和日志：给人看的输出一条都不少。
# set +e 是必须的 —— 后面还要读 PIPESTATUS 并跑断言，不能让 set -e 提前退出。
set +e
# ---------------------------------------------------------------------------
# 并发度：默认 node --test 按 CPU 数并行跑各文件，但桌面 UI 那 3 条要独占
# 一个 headless Chrome（拉页面、改视口、量几何），并行时会互相抢 CPU 与内存，
# 表现为「页面还没加载完就断言」→ 偶发红。
#
# 实测：单独跑 desktop-ui-700.test.js 3/3 绿；和其余 23 个文件并发跑时
# 偶发 `rail` 读到 `(unset)`（页面根本没起来）。这不是产品问题，是测试
# 之间的资源竞争。
#
# 用 --test-concurrency=2 把并发降下来：既保留并行收益（48s 全量里大部分
# 是 IO 与子进程等待），又给 Chrome 留出足够资源。设为 1 会让全量从约 50s
# 涨到 90s+，没必要。
# ---------------------------------------------------------------------------
# 第一段：其余文件并行跑（保持原来的速度）
node --test "${files[@]}" 2>&1 | tee "$log"
node_status=${PIPESTATUS[0]}

# 第二段：需要独占 Chrome 的文件**逐个**跑，结果追加到同一份日志里，
# 这样下面的汇总断言仍然只看一个文件、只数一份总数。
# ---------------------------------------------------------------------------
# 1.5.2 审查 T-7：上一版这里是
#     node --test "${heavy[@]}" 2>&1 | tee -a "$log"
# 注释写着「串行跑」，但**没有传 --test-concurrency** —— node --test 的默认
# 并发度是 CPU 核数，所以这两个文件其实还是**并行**的，只是「与普通段错开」。
# 而 `--test-concurrency=2` 只写在上面普通段那条命令上，对这一行完全无效。
#
# 后果（1.5.1 起的偶发红）：组长在 5 个进程并行读文件时跑全量 → exit=1，
# 唯一失败是 accordion-collapse-height「收拢过程没采到帧（rAF 没跑？）」，
# 而单跑 2/2 全绿。根因是 headless Chrome 的 rAF 在机器负载高时被节流，
# 1200ms 里采不到 ≥6 帧。1.5.1 commit 71d6409 声称「把该文件进 heavy 组
# 根治了并发红」，实际上只做到了「与普通段错开」。
#
# 现在改成显式 for 循环、一次只起一个 node 进程 —— 不再依赖
# --test-concurrency 的默认值（那个默认值会随 CI 机器核数变，等于把
# 测试稳定性交给机器配置）。代价是全量时长 +40s 左右，换来可重复的结果。
# ---------------------------------------------------------------------------
for f in "${heavy[@]}"; do
  node --test "$f" 2>&1 | tee -a "$log"
  st=${PIPESTATUS[0]}
  [ "$st" -ne 0 ] && node_status=$st
done
set -e

# ---------------------------------------------------------------------------
# 解析汇总。node --test 的 spec reporter 会为每个文件打印一段汇总，
# 最后再打印一次全局汇总；`grep ... | tail -1` 取的是最后那次全局汇总。
# ---------------------------------------------------------------------------
count_of() {
  # $1 = 汇总行的键名（tests / pass / fail / skipped）
  #
  # 为什么用 awk 而不是 grep -oP / sed：
  #   · grep -oP 依赖 PCRE 编译选项，macOS 自带 grep 没有 -P（本仓库要照顾
  #     macOS 的 bash 3.2，见 checker 的 H-14），不能引；
  #   · `ℹ` 是多字节 UTF-8，sed 的字符类对它不可靠。
  #
  # 为什么按**字段**比对而不是按正则切分数字：
  #   第一版写的是 `split($0, a, /[^A-Za-z]+/)` 然后找 key 的下一段 ——
  #   实测直接解析失败，因为 `[^A-Za-z]` **也匹配数字**，`tests 278` 被切成
  #   `["", "tests", ""] `，数字当场丢失（本机 mawk 1.3.4 复现）。
  #   这正好是「判据看起来对、其实永远解析不到」那一类静默失效 ——
  #   幸好下面有「解析不到就报错」的兜底把它挡了出来。
  #
  # 现在的判据：汇总行形如 `ℹ tests 278` / `ℹ skipped 0`，
  # 按默认空白切分后**恰好 3 个字段**：符号、键名、数字。
  # 不依赖符号具体是哪个字符（ASCII 的 `#` 或 `ℹ` 都行），也不受前导缩进影响。
  # 累加而不是取最后一个：run.sh 现在是**两段式**（并行段 + 串行段），
  # 每段各打一次全局汇总。只取最后一次会把并行段的 24 个文件整个漏掉 ——
  # 那种失败比「数字不对」更糟：它会让 skip 阈值闸看着绿、实则只覆盖了 3 条用例。
  #
  # `last != ""` 的兜底保留：一段汇总都没有时（输出格式变了）返回空，
  # 由调用方报错，而不是静默给 0。
  awk -v key="$1" '
    NF == 3 && $2 == key && $3 ~ /^[0-9]+$/ { seen = 1; sum += $3 }
    END { if (seen) print sum }
  ' "$log"
}

total="$(count_of tests)"
skipped="$(count_of skipped)"

# 没解析到总用例数 = 输出格式变了，这道闸已经失效 —— 必须当场报错而不是放过
if [ -z "$total" ]; then
  echo "" >&2
  echo "❌ 解析不到测试总数（node --test 的输出格式可能变了）" >&2
  echo "   N-8 的 skip 阈值断言依赖 'ℹ tests N' / 'ℹ skipped N' 这两个汇总行；" >&2
  echo "   解析不到就等于这道闸失效，所以这里选择失败而不是放过。" >&2
  # 日志：$log
  #
  # 【M-12 / 1.4.5】上面那行 echo 改成「先留一份再退出」。
  #
  # 原来的写法有个 100% 复现的自相矛盾：这里 echo 出「日志：${log}」，
  # 紧接着 `exit 1` 触发第 69 行的 `trap 'rm -f "$log"' EXIT`，
  # 那个文件**当场被删掉**。于是提示的路径永远 100% 无效 ——
  # 而「解析不到总数」恰恰是最难排查的场景（node 输出格式变了），
  # 最需要日志的时候偏偏没有。
  #
  # 现在先拷一份到固定名（覆盖不累积，不会撑爆 /tmp）再退出。
  keep="${TMPDIR:-/tmp}/ripple-tests-last.log"
  if cp "$log" "$keep" 2>/dev/null; then
    echo "   日志：${keep}（本次失败的完整输出，固定名便于反复查看）" >&2
  else
    echo "   日志：${log}（拷贝失败，trap 退出时可能已被删除）" >&2
  fi
  exit 1
fi

# skipped=0 时部分 Node 版本不打印这一行，按 0 处理（不是解析失败）
skipped="${skipped:-0}"

# ---------------------------------------------------------------------------
# Java 段（1.5.4 新增）
#
# 为什么放在 node 段之后单独跑：Java 层测的是下载链路（D-1~D-7），
# 与 node 段没有任何共享资源。分开跑有两个好处：
#   · 缺 JDK 时只 skip 这一段，不影响 node 全量；
#   · 整包编译要十几秒，放在最后，node 的失败能先报出来。
#
# 为什么必须是**真跑**而不是「检查有没有测试文件」：
# 审查 1.5.3 第 10 节把 D-1~D-7 判为「弱」，根因就是 Java 层零自动化护栏。
# 加一个「有 tests/java 目录就算过」的检查，等于把同一个错误换个形式再犯一次。
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
JAVA_SCRIPT="$SCRIPT_DIR/java/run-java-tests.sh"
java_status=0
if [ -f "$JAVA_SCRIPT" ]; then
  echo ""
  echo "── Java 段"
  bash "$JAVA_SCRIPT" || java_status=$?
  if [ "$java_status" -ne 0 ]; then
    echo "❌ Java 段失败（exit=${java_status}）" >&2
  fi
fi

echo ""
echo "汇总：tests=$total skipped=$skipped"

# ---------------------------------------------------------------------------
# skip 闸（1.4.0 审查 N-8 立，1.4.2 审查 M-4 收紧）
#
# N-8 当时的毛病是「有 skip 就红」，方向对；但豁免写成了
# `RIPPLE_ALLOW_SKIP=1` 这个**全局布尔开关** —— 一开就把全部 8 条放行，
# 包括 jsdom 缺失导致的 3 条元测试。而 CI 注释自称是「条件豁免」：
# 只有「chromium 装不上」这一种环境受限才开，jsdom 那 8 条必须照旧判红。
# 实测（审查报告 M-4）：不加开关 exit 1，加开关 exit 0，8 条全过 ——
# 与注释直接矛盾，等于给 N-8 的防线留了一个能一次全开的旁路。
#
# 现在的规矩：
#   · 默认上限 0 —— 一条都不许 skip；
#   · CI 在「chromium 装不上」时只放行 **浏览器用例**（RIPPLE_MAX_SKIP），
#     不可能顺带放过 jsdom 那 8 条；
#
# 1.4.5 把上限从 2 提到 3：新增了 tests/real-browser-token.test.js（3 条，
# 其中 1 条是元测试），它们是 B-1 的唯一防线（浏览器/PWA 模式的在线功能
# 全废，存活 5 版无人发现）。同一条链路上的三道断言必须一起跑，
# 缺一条就等于没有 —— 所以这里按「用例数」而不是「文件数」放宽。
# **注意别顺手放宽 jsdom 那 8 条**：那正是 1.4.1 报告 M-4 的教训。
#   · 超阈值照样红，并把两类依赖分开提示，排障时不用自己数日志。
# ---------------------------------------------------------------------------
max_skip="${RIPPLE_MAX_SKIP:-0}"

if [ "$skipped" -gt 0 ]; then
  # 按文件段统计 skip，区分「缺 jsdom」与「缺 Chrome」两类环境问题。
  # 解析不到就当作 0（这两个数字只用于提示，不参与放行判定）——
  # 真正的判据是上面的总 skipped 与阈值，不会被这里的解析失败带偏。
  # node --test 的 spec reporter 给每条被 skip 的用例打一行，行首是 `﹣`，
  # 后面跟着用例名与 skip 原因。jsdom 那 8 条的 reason 统一含「jsdom 不可用」，
  # 按这个串数最直接 —— 不依赖每个文件的汇总行（实测那种汇总行并不打印）。
  jsdom_skip="$(awk '/^﹣ / && /jsdom/ { n++ } END { print n + 0 }' "$log")"
  jsdom_skip="${jsdom_skip:-0}"

  if [ "$skipped" -le "$max_skip" ]; then
    echo ""
    echo "⚠️  有 $skipped 条测试被 skip —— 未超过上限 ${max_skip}（RIPPLE_MAX_SKIP）" >&2
    echo "   注意：放行只让本次不红，被 skip 的断言**依旧没有执行**。" >&2
    if [ "$jsdom_skip" -gt 0 ]; then
      echo "   其中 i18n 段 $jsdom_skip 条（缺 jsdom，请检查 RIPPLE_JSDOM）" >&2
    fi
  else
    echo "" >&2
    echo "❌ 有 $skipped 条测试被跳过，超过上限 ${max_skip}（1.4.0 审查 N-8 / 1.4.2 审查 M-4）" >&2
    if [ "$jsdom_skip" -gt 0 ]; then
      echo "   · i18n 段 $jsdom_skip 条：缺 jsdom，把它装到任意目录并用" >&2
      echo "     RIPPLE_JSDOM=<dir>/node_modules/jsdom 指过去（这 $jsdom_skip 条含元测试，不能豁免）" >&2
    fi
    echo "   · 其余多为缺 Chrome：卡拉OK填充 / 封面取色两条真浏览器用例。" >&2
    echo "   两类环境依赖必须分开看，所以不要用一个全局开关一起放行 ——" >&2
    echo "   确需放宽时给**具体数字**：RIPPLE_MAX_SKIP=<允许条数> bash tests/run.sh" >&2
    # 即便 node 自己全绿，skip 超过上限就红 —— 这正是本条要立的规矩
    exit 1
  fi
fi

# Java 段失败必须让整体红 —— 它测的是下载链路，是最要紧的一组。
if [ "${java_status:-0}" -ne 0 ]; then
  exit "$java_status"
fi

# 最后一步：把 node 自己的退出码原样透传。
# 顺序很重要 —— skip 断言在**前**，因为它代表「防线缺失」，比单条失败更严重；
# 但如果 node 本身失败了，两者都要如实反映（先报 skip 也不能掩盖失败的测试）。
exit "$node_status"
