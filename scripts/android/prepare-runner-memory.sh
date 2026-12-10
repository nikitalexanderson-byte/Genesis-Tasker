#!/usr/bin/env bash
set -euo pipefail

# The private Linux runner can have less physical RAM than the proven Gradle heap.
# Count its existing swap and allocate only the gap, on this job's disposable VM.
memory_kib=$(awk '/^(MemTotal|SwapTotal):/ { total += $2 } END { print total }' /proc/meminfo)
required_mib=15360
missing_mib=$((required_mib - memory_kib / 1024))
if (( missing_mib > 0 )); then
  swap_file=$(mktemp "$RUNNER_TEMP/genesis-gradle-swap.XXXXXX")
  sudo dd if=/dev/zero of="$swap_file" bs=1M count="$missing_mib" status=none
  sudo mkswap "$swap_file"
  sudo swapon "$swap_file"
fi
free -h
