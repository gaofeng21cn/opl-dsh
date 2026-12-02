#!/bin/bash
# Download the current official desktop and install OPL into its default ~/.dsh profile.
set -euo pipefail
umask 077
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="${OPL_SUITE_ROOT:-$HOME/Library/Application Support/OPL DSH Suite}"
APPS="${OPL_APPLICATIONS_DIR:-$HOME/Applications}"
APP="$APPS/DeepSeek Harness.app"
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  echo '此安装器支持 Apple Silicon Mac。'; exit 1
fi
mkdir -p "$ROOT/cache" "$ROOT/runtime" "$APPS"
LOCK="$ROOT/install.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  OWNER_PID="$(cat "$LOCK/pid" 2>/dev/null || true)"
  if [[ "$OWNER_PID" =~ ^[0-9]+$ ]] && ! kill -0 "$OWNER_PID" 2>/dev/null; then
    rm "$LOCK/pid"; rmdir "$LOCK"; mkdir "$LOCK"
  else
    echo '另一个安装过程正在运行，请等待完成。'; exit 1
  fi
fi
echo "$$" > "$LOCK/pid"
STAGE=''
MNT=''
PART_ARCHIVE=''
detach_image() {
  if [[ -z "$MNT" ]]; then return; fi
  if ! hdiutil detach "$MNT" && ! hdiutil detach -force "$MNT"; then
    # Attach can fail before a volume is mounted. Only remove an empty directory.
    rmdir "$MNT" || return 1
  elif [[ -d "$MNT" ]]; then
    rmdir "$MNT" || return 1
  fi
  MNT=''
}
cleanup() {
  detach_image || true
  if [[ -n "$PART_ARCHIVE" ]]; then rm -f "$PART_ARCHIVE"; fi
  if [[ -n "$STAGE" ]]; then rm -rf "$STAGE"; fi
  rm -f "$LOCK/pid" 2>/dev/null || true
  rmdir "$LOCK" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if ps -axo command= | awk -v path="$APP/Contents/MacOS/DeepSeek Harness" 'index($0,path)==1 {found=1} END {exit !found}'; then
  echo '请先退出 DeepSeek Harness，再运行安装器。'; exit 1
fi
echo '正在检查 DeepSeek 官方桌面更新…'
FEED="$(curl --fail --silent --show-error --location --retry 2 --max-time 30 --proto '=https' --proto-redir '=https' 'https://download.deepseek.com/dsh-desk/feeds/mac-arm64/nightly-mac.yml')"
FIELDS="$(printf '%s\n' "$FEED" | awk -f "$HERE/official-feed.awk")"
OFFICIAL_VERSION="$(printf '%s\n' "$FIELDS" | sed -n '1p')"
URL="$(printf '%s\n' "$FIELDS" | sed -n '2p')"
SHA512="$(printf '%s\n' "$FIELDS" | sed -n '3p')"
[[ "$OFFICIAL_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || { echo '官方版本信息无效。'; exit 1; }
[[ "$URL" == "https://download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-$OFFICIAL_VERSION-mac-arm64.zip" || \
   "$URL" == "https://download.deepseek.com/dsh-desk/bin/mac-arm64/stable/deepseek-harness-$OFFICIAL_VERSION-mac-arm64.zip" || \
   "$URL" == "https://download.deepseek.com/dsh-desk/bin/mac-arm64/nightly/deepseek-harness-$OFFICIAL_VERSION-mac-arm64.zip" || \
   "$URL" == "https://download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-$OFFICIAL_VERSION-mac-arm64.dmg" || \
   "$URL" == "https://download.deepseek.com/dsh-desk/bin/mac-arm64/stable/deepseek-harness-$OFFICIAL_VERSION-mac-arm64.dmg" || \
   "$URL" == "https://download.deepseek.com/dsh-desk/bin/mac-arm64/nightly/deepseek-harness-$OFFICIAL_VERSION-mac-arm64.dmg" ]] || { echo '官方更新地址无效。'; exit 1; }
[[ "$SHA512" =~ ^[A-Za-z0-9+/]{86}==$ ]] || { echo '官方校验信息无效。'; exit 1; }
semver_lt() {
  awk -v a="$1" -v b="$2" '
    function split_ver(v, out,   dash, core, pre) {
      dash = index(v, "-")
      if (dash > 0) { core = substr(v, 1, dash - 1); pre = substr(v, dash + 1) }
      else { core = v; pre = "" }
      split(core, cparts, ".")
      out[1] = cparts[1] + 0; out[2] = cparts[2] + 0; out[3] = cparts[3] + 0
      out["has_pre"] = (pre != "") ? 1 : 0
      out["pre"] = pre
    }
    function cmp_pre(pa, pb,   aa, ab, na, nb, len, i, ia, ib, numa, numb) {
      na = split(pa, aa, ".")
      nb = split(pb, ab, ".")
      len = (na < nb ? na : nb)
      for (i = 1; i <= len; i++) {
        ia = aa[i]; ib = ab[i]
        numa = (ia ~ /^[0-9]+$/); numb = (ib ~ /^[0-9]+$/)
        if (numa && numb) {
          if (ia + 0 != ib + 0) return (ia + 0 < ib + 0) ? -1 : 1
        } else if (numa != numb) {
          return numa ? -1 : 1
        } else if (ia != ib) {
          return (ia < ib) ? -1 : 1
        }
      }
      return (na == nb) ? 0 : (na < nb ? -1 : 1)
    }
    BEGIN {
      split_ver(a, va); split_ver(b, vb)
      for (i = 1; i <= 3; i++) {
        if (va[i] != vb[i]) exit !(va[i] < vb[i])
      }
      if (va["has_pre"] != vb["has_pre"]) exit !(va["has_pre"] == 1)
      if (va["has_pre"]) exit !(cmp_pre(va["pre"], vb["pre"]) < 0)
      exit 1
    }
  '
}
MIN_OFFICIAL_VERSION="${OPL_OFFICIAL_MIN_VERSION-0.2.3-alpha.3}"
if [[ "$MIN_OFFICIAL_VERSION" == "0.2.3-alpha.3" ]] && semver_lt "$OFFICIAL_VERSION" "0.2.3-alpha.3"; then
  OFFICIAL_VERSION="0.2.3-alpha.3"
  URL="https://download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-0.2.3-alpha.3-mac-arm64.dmg"
  SHA512="qbtxTbX+THOyzil6F0ewvbdMBA6LbG3qovi4KSHgGZKRjDBX5RA2ZGRZn3H0+gaZF2cJGN4AiHwEJ7jJfVNhtQ=="
fi
NEED_INSTALL=1
backup_target() {
  local prefix="$1"
  local suffix="${2:-}"
  local stamp candidate index=1
  stamp="$(date +%s)"
  candidate="${prefix}.${stamp}${suffix}"
  while [[ -e "$candidate" || -L "$candidate" ]]; do
    candidate="${prefix}.${stamp}-${index}${suffix}"
    index=$((index + 1))
  done
  printf '%s\n' "$candidate"
}
CHECK_APP="$APP"
OLD_RUNTIME="$ROOT/runtime/DeepSeek Harness.app"
if [[ -f "$APP/Contents/Resources/opl-launcher-owner.txt" && -d "$OLD_RUNTIME" ]]; then
  mv "$APP" "$(backup_target "$ROOT/runtime/OPL DSH.app.backup")"
  mv "$OLD_RUNTIME" "$APP"
  CHECK_APP="$APP"
fi
if [[ -d "$CHECK_APP" ]]; then
  codesign --verify --deep --strict "$CHECK_APP"
  codesign -v -R='anchor apple generic and certificate leaf[subject.OU] = "NAN929V4UM" and identifier "com.deepseek.dsh"' "$CHECK_APP"
  INSTALLED="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$CHECK_APP/Contents/Info.plist")"
  # The official runtime provides semver; don't downgrade a newer installation.
  if ELECTRON_RUN_AS_NODE=1 "$APP/Contents/MacOS/DeepSeek Harness" "$HERE/compare.cjs" "$APP" "$INSTALLED" "$OFFICIAL_VERSION"; then
    NEED_INSTALL=0
    echo "已安装官方 DeepSeek Harness ${INSTALLED}，跳过下载。"
  fi
fi
if [[ "$NEED_INSTALL" == 1 ]]; then
  ARCHIVE_EXT="${URL##*.}"
  ARCHIVE="${OPL_OFFICIAL_ARCHIVE:-$ROOT/cache/deepseek-harness-$OFFICIAL_VERSION.$ARCHIVE_EXT}"
  if [[ ! -f "$ARCHIVE" ]]; then
    echo "正在下载官方 DeepSeek Harness ${OFFICIAL_VERSION}…"
    PART_ARCHIVE="$ARCHIVE.part"
    curl --fail --location --retry 2 --proto '=https' --proto-redir '=https' "$URL" -o "$PART_ARCHIVE"
    mv "$PART_ARCHIVE" "$ARCHIVE"
    PART_ARCHIVE=''
  else
    echo "已命中本地缓存：DeepSeek Harness ${OFFICIAL_VERSION}。"
  fi
  echo '正在校验官方安装包完整性…'
  ACTUAL="$(openssl dgst -sha512 -binary "$ARCHIVE" | openssl base64 -A)"
  [[ "$ACTUAL" == "$SHA512" ]] || { echo '官方安装包校验失败，请删除缓存后重试。'; exit 1; }
  echo '正在解压官方 DeepSeek Harness…'
  STAGE="$(mktemp -d "$ROOT/cache/unpack.XXXXXX")"
  if [[ "$ARCHIVE_EXT" == dmg ]]; then
    MNT="$(mktemp -d "$ROOT/cache/mount.XXXXXX")"
    hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$ARCHIVE" </dev/null
    [[ -d "$MNT/DeepSeek Harness.app" ]] || { echo '官方磁盘映像缺少 DeepSeek Harness.app。'; exit 1; }
    ditto "$MNT/DeepSeek Harness.app" "$STAGE/DeepSeek Harness.app"
    detach_image
  else
    ditto -x -k "$ARCHIVE" "$STAGE"
  fi
  echo '正在验证官方应用签名并安装桌面…'
  codesign --verify --deep --strict "$STAGE/DeepSeek Harness.app"
  codesign -v -R='anchor apple generic and certificate leaf[subject.OU] = "NAN929V4UM" and identifier "com.deepseek.dsh"' "$STAGE/DeepSeek Harness.app"
  spctl --assess --type execute "$STAGE/DeepSeek Harness.app"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$STAGE/DeepSeek Harness.app/Contents/Info.plist")" == "$OFFICIAL_VERSION" ]] || { echo '官方版本与清单不符。'; exit 1; }
  if [[ -d "$APP" ]]; then mv "$APP" "$(backup_target "$ROOT/runtime/DeepSeek Harness.backup" ".app")"; fi
  mkdir -p "$(dirname "$APP")"
  mv "$STAGE/DeepSeek Harness.app" "$APP"
fi
echo '正在安装 OPL 增强与配置…'
export NODE_USE_SYSTEM_CA=1
export ELECTRON_RUN_AS_NODE=1
if [[ "${OPL_INSTALL_NO_LAUNCH:-0}" == 1 ]]; then set -- "$@" --no-launch; fi
"$APP/Contents/MacOS/DeepSeek Harness" "$HERE/install.mjs" "$APP" "$ROOT" "$HERE" "$@"
"$APP/Contents/MacOS/DeepSeek Harness" "$HERE/runtime-backups.mjs" "$ROOT" "$APP" || echo '警告：历史桌面备份清理未完全完成，已保留最新安装。' >&2
