#!/usr/bin/env bash
# up.sh —— 一键拉起 CludeDSH 所需的所有后台服务
set -u

pkill -f dsh_supervisor 2>/dev/null
pkill -f dsh_gate 2>/dev/null
sleep 1

cd "$HOME"
setsid nohup python3 "$HOME/dsh_supervisor.py" < /dev/null > /tmp/dsh_sup.log 2>&1 &
setsid nohup python3 "$HOME/dsh_gate.py" < /dev/null > /tmp/gate.log 2>&1 &

sleep 4
echo "supervisor: $(pgrep -fc dsh_supervisor)"
echo "gate: $(pgrep -fc dsh_gate)"
echo "dsh web: $(pgrep -fc 'dsh web')"
echo "地址文件: $(cat /tmp/dsh_token.txt 2>/dev/null || echo '(还没生成)')"
echo "固定入口: https://3400-0fac9b35-57fc-4db6-85af-402bb29bb491.sandbox.dormice.clawsgo.cn/"
