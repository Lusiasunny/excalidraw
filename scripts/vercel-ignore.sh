#!/bin/sh
# Vercel 的「忽略构建」（vercel.json 的 ignoreCommand）：exit 0 = 跳过这次构建，exit 1 = 照常构建。
#
# - 重新部署同一个提交（改了环境变量后 `vercel redeploy`）：照常构建。
#   这时上一次成功部署的提交（VERCEL_GIT_PREVIOUS_SHA）就是这个提交，比出来必然没差别，
#   不能当成「没改动」跳过，否则新的环境变量永远用不上（12-10 出过）。
# - 和上一次成功部署比，只改了 reports/（机器人每晚提交的日报）：跳过。
#   要和上一次成功部署比，不能只比 HEAD^：否则一次空提交就让正式部署变成 Canceled（12-09 出过）。
# - 拿不到上一次成功部署的提交就和 HEAD^ 比；git 出错（比如浅克隆里没有那个提交）就照常构建。

if [ -n "$VERCEL_GIT_PREVIOUS_SHA" ] && [ "$VERCEL_GIT_PREVIOUS_SHA" = "$VERCEL_GIT_COMMIT_SHA" ]; then
  exit 1
fi
git diff --quiet "${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}" HEAD -- . ':(exclude)reports' 2>/dev/null && exit 0
exit 1
