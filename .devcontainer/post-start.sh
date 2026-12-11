#!/usr/bin/env bash
# 每次容器啟動時恢復本機開發環境；重跑不會清掉資料庫既有的資料。
set -euo pipefail

# 切到 repo 根目錄（由腳本自己的位置推出）
cd "$(dirname "${BASH_SOURCE[0]}")/.."

echo "等待 Docker 可用..."
docker_ready=0
for _ in $(seq 1 30); do
  if docker info >/dev/null 2>&1; then
    docker_ready=1
    break
  fi
  sleep 2
done
if [ "$docker_ready" -ne 1 ]; then
  echo "錯誤：等待 60 秒後 Docker 仍不可用，無法啟動 Supabase。" >&2
  exit 1
fi

echo "保留 Supabase 使用的埠..."
# 54320-54329 落在 Linux 對外連線的臨時埠範圍內，不保留的話對外連線可能先佔走，Supabase 的容器就綁不上。
if ! sudo sysctl -w net.ipv4.ip_local_reserved_ports=54320-54329 >/dev/null 2>&1; then
  echo "警告：無法保留埠 54320-54329，Supabase 啟動時可能遇到埠被佔用。" >&2
fi

echo "啟動本機 Supabase..."
supabase_started=0
for attempt in 1 2 3; do
  if npx supabase start -x studio,imgproxy,edge-runtime,logflare,vector,realtime,storage-api; then
    supabase_started=1
    break
  fi
  if [ "$attempt" -lt 3 ]; then
    echo "Supabase 啟動失敗（第 ${attempt} 次），5 秒後進行第 $((attempt + 1)) 次嘗試..." >&2
    sleep 5
  fi
done
if [ "$supabase_started" -ne 1 ]; then
  echo "錯誤：Supabase 連續 3 次啟動失敗。" >&2
  exit 1
fi

echo "產生 .env.local（已存在時不覆寫）..."
npm run db:env

echo "套用資料庫 migration..."
npm run db:migrate

echo "灌入種子資料（不改已有的資料）..."
npm run db:seed

echo "檢查資料庫狀態..."
npm run db:check
