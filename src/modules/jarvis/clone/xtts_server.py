# -*- coding: utf-8 -*-
"""Локальный сервер клонирования голоса Jarvis (XTTS-v2 / coqui-tts) для DeskPilot.

Запускается из Electron: python xtts_server.py --port 0 --reference <reference.wav>
Сразу печатает в stdout строку "READY <port>", затем в фоне грузит модель XTTS-v2
и считает latents по эталонному образцу голоса. HTTP слушает только 127.0.0.1:
  GET  /health -> {ok, ready, loading, error, device}
  POST /tts    -> JSON {text, language, rate} -> audio/wav (24 кГц, PCM16)
"""
import argparse
import io
import json
import os
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SAMPLE_RATE = 24000


def log(*args):
    try:
        print('[xtts]', *args, file=sys.stderr, flush=True)
    except Exception:
        pass


class State:
    reference = ''
    token = os.environ.get('DP_CLONE_TOKEN', '')
    ready = threading.Event()
    load_error = None
    model = None
    gpt_cond = None
    speaker = None
    device = ''
    synth_lock = threading.Lock()


state = State()


def load_model():
    try:
        os.environ.setdefault('COQUI_TOS_AGREED', '1')
        import torch
        from TTS.api import TTS

        device = 'cuda' if torch.cuda.is_available() else 'cpu'
        state.device = device
        t0 = time.time()
        tts = TTS('tts_models/multilingual/multi-dataset/xtts_v2').to(device)
        log('model loaded on %s in %.1fs' % (device, time.time() - t0))
        model = tts.synthesizer.tts_model

        ref = state.reference
        if not os.path.isfile(ref):
            raise RuntimeError('Не найден образец голоса: ' + ref)
        t0 = time.time()
        # Эталон не изменяем: XTTS сам приводит его к нужной частоте. Ограничение поднято выше длины
        # файла, чтобы в образец голоса целиком шёл весь присланный файл (по умолчанию XTTS берёт 30 с).
        gpt_cond, speaker = model.get_conditioning_latents(audio_path=[ref], max_ref_length=600)
        log('latents ready in %.1fs' % (time.time() - t0))

        state.model = model
        state.gpt_cond = gpt_cond
        state.speaker = speaker
    except Exception as e:
        state.load_error = '%s: %s' % (type(e).__name__, e)
        log('load failed:\n' + traceback.format_exc())
    finally:
        state.ready.set()


def synthesize(text, language, rate):
    if not state.ready.wait(200):
        raise RuntimeError('Модель клона голоса ещё загружается — попробуйте через несколько секунд')
    if state.load_error:
        raise RuntimeError('Модель клона голоса не загрузилась: ' + state.load_error)

    import soundfile as sf

    with state.synth_lock:
        model, gpt_cond, speaker = state.model, state.gpt_cond, state.speaker
        out = model.inference(
            text,
            language,
            gpt_cond,
            speaker,
            speed=rate,
            enable_text_splitting=True,
        )
        wav = out['wav']
        buf = io.BytesIO()
        sf.write(buf, wav, SAMPLE_RATE, format='WAV', subtype='PCM_16')
        return buf.getvalue()


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, body, ctype):
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Connection', 'close')
        self.end_headers()
        try:
            self.wfile.write(body)
        except Exception:
            pass

    def _json(self, code, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode('utf-8'), 'application/json; charset=utf-8')

    def _auth(self):
        if state.token and self.headers.get('x-dp-token', '') != state.token:
            self._json(403, {'error': 'forbidden'})
            return False
        return True

    def do_GET(self):
        if self.path.split('?')[0] != '/health':
            return self._json(404, {'error': 'not found'})
        if not self._auth():
            return
        done = state.ready.is_set()
        self._json(200, {
            'ok': done and not state.load_error,
            'ready': done and not state.load_error,
            'loading': not done,
            'error': state.load_error or '',
            'device': state.device,
        })

    def do_POST(self):
        if self.path.split('?')[0] != '/tts':
            return self._json(404, {'error': 'not found'})
        if not self._auth():
            return
        try:
            size = int(self.headers.get('content-length') or 0)
            if size <= 0 or size > 65536:
                raise ValueError('недопустимый размер запроса')
            data = json.loads(self.rfile.read(size).decode('utf-8'))
            text = str(data.get('text') or '').strip()[:2000]
            if not text:
                raise ValueError('пустой текст')
            language = str(data.get('language') or 'ru')[:5]
            rate = float(data.get('rate') or 1.0)
            rate = max(0.6, min(1.6, rate))
        except Exception as e:
            return self._json(400, {'error': 'Плохой запрос: %s' % e})
        try:
            wav = synthesize(text, language, rate)
            self._send(200, wav, 'audio/wav')
        except Exception as e:
            log('synth failed:\n' + traceback.format_exc())
            self._json(500, {'error': str(e)})


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
        sys.stderr.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--port', type=int, default=0)
    ap.add_argument('--reference', required=True)
    args = ap.parse_args()

    state.reference = args.reference
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    threading.Thread(target=load_model, name='xtts-load', daemon=True).start()
    print('READY %d' % server.server_address[1], flush=True)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
