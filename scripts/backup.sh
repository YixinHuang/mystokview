#!/usr/bin/env bash
# MyStokView 备份脚本：将项目目录（除 node_modules）打包为 mystokviewbackupYYYYMMDD.tar
# 用法: bash scripts/backup.sh
#   默认输出到项目上级目录（与 mystokview/ 并列），可用 OUTPUT_DIR 覆盖，如:
#   OUTPUT_DIR=/tmp bash scripts/backup.sh
#
# 说明:
#   - 仅排除 node_modules（任意层级），其余全部打包——包括 .git、data/（个人持仓库）、
#     .env（密钥）、provider_config.json（各模型 Key）等，备份包含敏感与个人信息，请妥善保管
#   - 同一天重复运行会覆盖当天的备份包
#   - 有 sqlite3 时对运行中的库（portfolio.db 与 winddata.db）先做在线一致性快照（.backup），
#     归档中的 data/ 只含自洽快照；无 sqlite3 则退回直接打包（服务写入中可能得到轻微不一致的库）
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"   # 项目根（scripts/ 的上一级）
APP_NAME="$(basename "$APP_DIR")"
BACKUP_NAME="mystokviewbackup$(date +%Y%m%d).tar"
OUTPUT_DIR="${OUTPUT_DIR:-$(dirname "$APP_DIR")}"
TARGET="$OUTPUT_DIR/$BACKUP_NAME"

mkdir -p "$OUTPUT_DIR"

# 运行中的 SQLite 直接拷贝 db+wal 可能不一致：有 sqlite3 时先导出自洽快照（主库 + Wind 快照库）
DB_SRC="$APP_DIR/data/portfolio.db"
WIND_DB_SRC="$APP_DIR/data/winddata.db"
SNAP_DIR=""
EXTRA_EXCLUDE=()
# set -e 中途失败也清理临时目录；EXIT trap 的返回值会覆盖脚本退出码，
# 无快照时必须显式返回 0（[ -n "" ] 返回 1 会把成功路径的退出码改写成 1）
cleanup() {
  if [ -n "$SNAP_DIR" ]; then rm -rf "$SNAP_DIR"; fi
  return 0
}
trap cleanup EXIT

if command -v sqlite3 >/dev/null 2>&1 && { [ -f "$DB_SRC" ] || [ -f "$WIND_DB_SRC" ]; }; then
  SNAP_DIR="$(mktemp -d)"
  mkdir -p "$SNAP_DIR/$APP_NAME/data"
  if [ -f "$DB_SRC" ]; then
    sqlite3 "$DB_SRC" ".backup '$SNAP_DIR/$APP_NAME/data/portfolio.db'"
  fi
  if [ -f "$WIND_DB_SRC" ]; then
    sqlite3 "$WIND_DB_SRC" ".backup '$SNAP_DIR/$APP_NAME/data/winddata.db'"
  fi
  EXTRA_EXCLUDE=(--exclude="$APP_NAME/data")
else
  echo "[warn] 未找到 sqlite3 或数据库文件，data/ 为运行中直接拷贝，存在轻微不一致风险"
fi

# -C 到项目上级目录打包，归档内路径以 <项目目录名>/ 开头；
# node_modules 任意层级均排除；备份包自身也排除（防止 OUTPUT_DIR 指向项目内部时自我包含）。
# ${arr[@]:+...} 展开兼容 bash 3.2 的空数组 + set -u
tar -cf "$TARGET" \
    --exclude='node_modules' \
    --exclude='mystokviewbackup*.tar' \
    ${EXTRA_EXCLUDE[@]:+"${EXTRA_EXCLUDE[@]}"} \
    -C "$(dirname "$APP_DIR")" "$APP_NAME"

# 追加快照库，归档路径对齐为 <项目目录名>/data/{portfolio.db,winddata.db}
if [ -n "$SNAP_DIR" ]; then
  tar -rf "$TARGET" -C "$SNAP_DIR" "$APP_NAME/data"
fi

echo "备份完成: $TARGET ($(du -h "$TARGET" | cut -f1))"
