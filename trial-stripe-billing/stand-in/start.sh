#!/bin/bash
# start.sh RUN PORT [PLAIN]
export PATH="$HOME/.toolchain/node_modules/.bin:$PATH"; cd /root/play
PLAIN=$3 RUN=$1 PORT=$2 nohup "$HOME/reap" node rig.mjs > $1.log 2>&1 &
for i in $(seq 50); do grep -q "READY\|Error" /root/play/$1.log 2>/dev/null && break; sleep 1; done; tail -12 /root/play/$1.log | grep -v '^$'
