#!/usr/bin/env bash
set -euo pipefail

check_only=0
if test "${1:-}" = --check-only; then
  check_only=1
  shift
fi
repo=${1:?repository path required}
shift
test "$#" -gt 0
repo=$(cd "$repo" && pwd -P)
patches=()
for patch in "$@"; do
  test -f "$patch"
  patch_dir=$(cd "$(dirname "$patch")" && pwd -P)
  patches+=("$patch_dir/$(basename "$patch")")
done

tmp_root=${TMPDIR:-/tmp}
tmp_root=$(cd "$tmp_root" && pwd -P)
scratch=$(mktemp -d "$tmp_root/fw-patch-series.XXXXXX")
scratch=$(cd "$scratch" && pwd -P)
case "$scratch" in
  "$tmp_root"/fw-patch-series.*) ;;
  *) echo "unsafe patch-series scratch path" >&2; exit 2 ;;
esac
stage="$scratch/stage"
cleanup() {
  if test -d "$stage" && ! test -L "$stage"; then
    stage_real=$(cd "$stage" && pwd -P)
    if test "$stage_real" = "$scratch/stage"; then
      git -C "$repo" worktree remove --force "$stage_real" >/dev/null 2>&1 || true
    fi
  fi
  case "$scratch" in "$tmp_root"/fw-patch-series.*)
    rmdir "$scratch" >/dev/null 2>&1 || true ;;
  esac
}
trap cleanup EXIT

git -C "$repo" worktree add --quiet --detach "$stage" HEAD

mapfile -t touched < <(
  awk '/^--- a\// { print substr($0, 7) } /^\+\+\+ b\// { print substr($0, 7) }' \
    "${patches[@]}" | LC_ALL=C sort -u
)
test "${#touched[@]}" -gt 0
for path in "${touched[@]}"; do
  case "$path" in
    ''|/*|../*|*/../*|*/..) echo "unsafe patch path: $path" >&2; exit 2 ;;
  esac
done

safe_regular_or_missing() {
  local root=$1 path=$2 current=$1 part
  IFS=/ read -r -a parts <<< "$path"
  for part in "${parts[@]}"; do
    current="$current/$part"
    ! test -L "$current" || return 1
  done
  ! test -e "$current" || test -f "$current"
}
for path in "${touched[@]}"; do
  safe_regular_or_missing "$repo" "$path" || {
    echo "touched source path is not a regular file or has a symlink parent: $path" >&2
    exit 2
  }
done

matches_current_prefix() {
  local path
  for path in "${touched[@]}"; do
    safe_regular_or_missing "$stage" "$path" || return 1
    if test -e "$repo/$path" || test -L "$repo/$path"; then
      test -e "$stage/$path" || test -L "$stage/$path" || return 1
      cmp -s -- "$repo/$path" "$stage/$path" || return 1
    else
      ! test -e "$stage/$path" && ! test -L "$stage/$path" || return 1
    fi
  done
}

best_prefix=-1
best_difference_count=-1
best_differences=()
record_closest_prefix() {
  local candidate_prefix=$1 path live_hash staged_hash
  local -a differences=()
  for path in "${touched[@]}"; do
    if ! test -e "$repo/$path" && ! test -L "$repo/$path" &&
        ! test -e "$stage/$path" && ! test -L "$stage/$path"; then
      continue
    fi
    if test -f "$repo/$path" && test -f "$stage/$path" &&
        cmp -s -- "$repo/$path" "$stage/$path"; then
      continue
    fi
    live_hash=missing
    staged_hash=missing
    test ! -f "$repo/$path" || live_hash=$(sha256sum "$repo/$path" | awk '{print $1}')
    test ! -f "$stage/$path" || staged_hash=$(sha256sum "$stage/$path" | awk '{print $1}')
    differences+=("$path live=$live_hash expected=$staged_hash")
  done
  if test "$best_difference_count" -lt 0 ||
      test "${#differences[@]}" -lt "$best_difference_count"; then
    best_prefix=$candidate_prefix
    best_difference_count=${#differences[@]}
    best_differences=("${differences[@]}")
  fi
}

prefix=-1
match_count=0
record_closest_prefix 0
if matches_current_prefix; then
  prefix=0
  match_count=1
fi
for ((index = 0; index < ${#patches[@]}; index += 1)); do
  git -C "$stage" apply "${patches[$index]}"
  record_closest_prefix $((index + 1))
  if matches_current_prefix; then
    prefix=$((index + 1))
    match_count=$((match_count + 1))
  fi
done
if test "$match_count" -ne 1; then
  echo "source is not exactly one valid ordered patch-series prefix" >&2
  echo "closest-prefix=$best_prefix differing-paths=$best_difference_count" >&2
  printf 'mismatch %s\n' "${best_differences[@]:0:20}" >&2
  exit 1
fi

if test "$check_only" -eq 0 && test "$prefix" -lt "${#patches[@]}"; then
  remaining=("${patches[@]:$prefix}")
  # One invocation keeps the live transition atomic while the staged worktree
  # above proves that the complete ordered suffix applies to this exact prefix.
  git -C "$repo" apply "${remaining[@]}"
fi
