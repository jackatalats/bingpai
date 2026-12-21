#!/bin/bash
# 兵牌战役 · 联机服务器更新游戏网页（分块下载，避开国内下载大文件被掐断）
# 用法：bash update.sh <版本提交号>     提交号由 Claude 在每次发布时给出
# 换好后写 cdn.txt：服务器据此让浏览器直接从 CDN 下网页，自己只发几 KB 的小壳
set -e
C=${1:-main}
cd "$(dirname "$0")"
N=$(curl -sfL --max-time 30 https://fastly.jsdelivr.net/gh/jackatalats/bingpai@$C/parts/count.txt)
SUM=$(curl -sfL --max-time 30 https://fastly.jsdelivr.net/gh/jackatalats/bingpai@$C/parts/sha256.txt)
rm -f p?? 
for i in $(seq -w 0 $((N-1))); do p=$(printf "%02d" $((10#$i)))
  for t in 1 2 3 4 5; do curl -sfL --max-time 60 -o p$p https://fastly.jsdelivr.net/gh/jackatalats/bingpai@$C/parts/p$p && break; sleep 2; done; done
cat p?? > index.new; rm -f p??
if [ "$(sha256sum index.new | cut -c1-64)" = "$SUM" ]; then mv index.new index.html; echo "$C $N $SUM" > cdn.txt; echo "更新成功：$(stat -c%s index.html) 字节。大家刷新网页就是新版，不用重启服务器。"
else rm -f index.new; echo "下载不完整，没有替换。请再运行一次。"; exit 1; fi
