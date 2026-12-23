#!/bin/bash
# up.sh FOLDER CONTROL CHARGEBEE [START]: starts a stage and returns as soon as it answers.
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH"
cd "$HOME/stage" || exit 1
nohup setsid node stage.mjs "$1" "$2" "$3" $4 > "$1.log" 2>&1 < /dev/null &
for n in $(seq 1 120); do
  if grep -q "stage ready" "$1.log" 2>/dev/null; then tail -1 "$1.log"; exit 0; fi
  if ! kill -0 $! 2>/dev/null; then cat "$1.log"; exit 1; fi
  sleep 0.5
done
cat "$1.log"; exit 1
