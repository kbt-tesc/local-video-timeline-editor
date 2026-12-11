#!/bin/sh
# ローカル動画エディタ: アプリとして入れるための小さなサーバー（macOS / Linux。python3 を使います）
cd "$(dirname "$0")" || exit 1
PORT=8723
URL="http://localhost:$PORT/"
echo "ローカル動画エディタを $URL で開いています。止めるときは Ctrl+C を押してください。"
( sleep 1; (command -v open >/dev/null && open "$URL") || (command -v xdg-open >/dev/null && xdg-open "$URL") ) >/dev/null 2>&1 &
exec python3 -m http.server "$PORT" --bind localhost
