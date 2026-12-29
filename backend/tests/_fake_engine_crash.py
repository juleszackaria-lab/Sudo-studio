#!/usr/bin/env python3
"""Faux MOTEUR pour test-r5-crash-replay.js (pas le produit).

Plante brutalement (os._exit, sans reponse) pendant les K premiers appels de
generation, K lu dans le fichier CRASH_FILE. Journalise l'environnement recu
(palier de repli) pour que le test puisse le verifier.
"""
import argparse
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ap = argparse.ArgumentParser()
ap.add_argument("--port", type=int, default=6000)
a = ap.parse_args()
START = time.time()
CRASH_FILE = os.environ.get("CRASH_FILE", "")
ENV_LOG = os.environ.get("CRASH_ENV_LOG", "")
if ENV_LOG:
    with open(ENV_LOG, "a", encoding="utf-8") as f:
        f.write(json.dumps({"pid": os.getpid(),
                            "retry_level": os.environ.get("SUDO_RETRY_LEVEL"),
                            "n_batch_cap": os.environ.get("SUDO_N_BATCH_CAP"),
                            "n_threads_cap": os.environ.get("SUDO_N_THREADS_CAP"),
                            "variant": os.environ.get("SUDO_LLAMACPP_VARIANT")}) + "\n")


def _should_crash():
    try:
        with open(CRASH_FILE, encoding="utf-8") as f:
            k = int(f.read().strip() or "0")
    except Exception:
        return False
    if k <= 0:
        return False
    with open(CRASH_FILE, "w", encoding="utf-8") as f:
        f.write(str(k - 1))
    return True


class H(BaseHTTPRequestHandler):
    def log_message(self, *x):
        return

    def _j(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path.startswith("/health"):
            return self._j(200, {"status": "healthy",
                                 "model": {"loaded": True, "loading": False,
                                           "name": "faux-moteur-crash", "n_ctx": 2048},
                                 "uptime_seconds": int(time.time() - START)})
        if self.path.startswith("/hb"):
            return self._j(200, {"alive": True, "busy": False, "phase": "libre"})
        return self._j(404, {"error": "inconnu"})

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(n)
        if self.path.startswith("/v1/chat/completions"):
            if _should_crash():
                # plantage natif simule : le processus meurt sans repondre
                os._exit(139)
            return self._j(200, {"id": "fake", "object": "chat.completion",
                                 "choices": [{"index": 0,
                                              "message": {"role": "assistant", "content": "ok"},
                                              "finish_reason": "stop"}],
                                 "usage": {"prompt_tokens": 3, "completion_tokens": 1}})
        return self._j(404, {"error": "inconnu"})


ThreadingHTTPServer(("127.0.0.1", a.port), H).serve_forever()
