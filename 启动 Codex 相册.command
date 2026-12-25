#!/bin/sh
set -u
cd "$(dirname "$0")" || exit 1
if [ -x /opt/homebrew/bin/node ]; then
    node_path=/opt/homebrew/bin/node
elif [ -x /usr/local/bin/node ]; then
    node_path=/usr/local/bin/node
else
    node_path=$(command -v node)
fi
if [ -z "$node_path" ]; then
    printf '%s\n' '需要 Node.js 22.13 或更新版本。'
else
    "$node_path" src/codex-composer.mjs --launch && exit 0
fi
printf '\n%s\n' '按回车关闭此窗口。'
read -r unused_input
