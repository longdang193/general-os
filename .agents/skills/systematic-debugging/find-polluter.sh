#!/usr/bin/env bash
# Sequentially search for a test that introduces a path; never report clean on skipped/failed tests.
# Usage: ./find-polluter.sh <absent_path_to_check> <find_path_pattern>
# Example: ./find-polluter.sh /tmp/test-artifact 'tests/**/test_*.py'

set -uo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <absent_path_to_check> <find_path_pattern>" >&2
  exit 2
fi

POLLUTION_CHECK=$1
TEST_PATTERN=$2

if [[ -e "$POLLUTION_CHECK" ]]; then
  echo "INCONCLUSIVE: checked path already exists: $POLLUTION_CHECK" >&2
  exit 2
fi

mapfile -t TEST_FILES < <(find . -path "$TEST_PATTERN" -type f -print | sort)
TOTAL=${#TEST_FILES[@]}
if (( TOTAL == 0 )); then
  echo "INCONCLUSIVE: no test files matched: $TEST_PATTERN" >&2
  exit 2
fi

printf 'Sequential polluter search: %s (%s tests)\n' "$POLLUTION_CHECK" "$TOTAL"
for ((i = 0; i < TOTAL; i++)); do
  test_file=${TEST_FILES[$i]}
  if [[ -e "$POLLUTION_CHECK" ]]; then
    echo "INCONCLUSIVE: checked path appeared before test $((i + 1))/$TOTAL" >&2
    exit 2
  fi

  printf '[%s/%s] %s\n' "$((i + 1))" "$TOTAL" "$test_file"
  if ! npm test "$test_file"; then
    echo "INCONCLUSIVE: test command failed; no clean result" >&2
    exit 2
  fi

  if [[ -e "$POLLUTION_CHECK" ]]; then
    printf 'POLLUTER FOUND: %s\nCreated: %s\n' "$test_file" "$POLLUTION_CHECK"
    exit 1
  fi
done

echo "No polluter observed across $TOTAL successfully executed tests."