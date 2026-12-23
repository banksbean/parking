#!/usr/bin/env bash
# Usage: plan-cycle.sh ANCHOR [TODAY]   (dates are YYYY-MM-DD, TODAY defaults to Bend's date)
# Prints cycle=, start= and days= for the 5-day cycle that should have a permit by now.
# Prints nothing while the anchor cycle, which was booked by hand, still covers the plate.
set -euo pipefail
anchor=$1
today=${2:-$(TZ=America/Los_Angeles date +%F)}
day() { echo $(( $(date -u -d "$1" +%s) / 86400 )); }
iso() { date -u -d "@$(( $1 * 86400 ))" +%F; }

a=$(day "$anchor")
t=$(day "$today")
offset=$(( (t - a) % 5 ))
if (( offset == 4 )); then # last day of a cycle: book the next one
  cycle=$(( t + 1 )); start=$cycle; days=5
else # already booked unless an earlier run failed: cover what is left
  cycle=$(( t - offset )); start=$t; days=$(( 5 - offset ))
fi
if (( cycle > a )); then
  echo "cycle=$(iso "$cycle")"
  echo "start=$(iso "$start")"
  echo "days=$days"
fi
