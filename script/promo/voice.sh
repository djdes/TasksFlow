#!/usr/bin/env bash
# Озвучка видео-обзора одной командой: при первом запуске ставит Vosk TTS
# (venv) и русскую модель (~750 МБ) в кэш, потом запускает voice.py.
#
#   npm run promo:voice
#
# Кэш — $TASKSFLOW_PROMO_CACHE или ~/.cache/tasksflow-promo; в git ничего
# не попадает. Модель — vosk-model-tts-ru-0.9-multi, Apache 2.0.
set -euo pipefail

CACHE="${TASKSFLOW_PROMO_CACHE:-$HOME/.cache/tasksflow-promo}"
MODEL_NAME=vosk-model-tts-ru-0.9-multi
MODEL="${VOSK_TTS_MODEL:-$CACHE/$MODEL_NAME}"
PY="$CACHE/venv/bin/python"
mkdir -p "$CACHE"

if [ ! -x "$PY" ]; then
  echo "Ставлю vosk-tts в $CACHE/venv"
  python3 -m venv "$CACHE/venv"
  "$CACHE/venv/bin/pip" install --quiet vosk-tts==0.3.61 soundfile==0.14.0 numpy
fi

if [ ! -d "$MODEL" ]; then
  echo "Скачиваю модель $MODEL_NAME (~750 МБ)"
  curl -fL --retry 3 -o "$CACHE/$MODEL_NAME.zip" "https://alphacephei.com/vosk/models/$MODEL_NAME.zip"
  "$PY" -m zipfile -e "$CACHE/$MODEL_NAME.zip" "$CACHE"
  rm "$CACHE/$MODEL_NAME.zip"
fi

exec "$PY" "$(dirname "$0")/voice.py" --model "$MODEL"
