#!/usr/bin/env python3
# ══════════════════════════════════════════════════════════════════════════════
# DEBUG BOOTSTRAP — must be the very first code executed, before any import.
# Writes every step to a log file so we can pinpoint where runtime.exe crashes.
# ══════════════════════════════════════════════════════════════════════════════
import sys
import os
import traceback as _tb

# ── Log file: Windows path used by runtime.exe ─────────────────────────────
#   Primary  : %LOCALAPPDATA%\SudoStudio\logs\runtime_debug.log  (P33-c single folder)
#   Fallback : ~/.sudo_studio/logs/runtime_debug.log  (Linux / macOS / PyInstaller)
_WIN_LOG = os.path.join(
    os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local"),
    "SudoStudio", "logs", "runtime_debug.log"
)
_UNIX_LOG = os.path.join(
    os.path.expanduser("~"),
    ".sudo_studio", "logs", "runtime_debug.log"
)
# Pick whichever parent directory already exists (prefer Windows path)
if os.path.isdir(os.path.dirname(os.path.dirname(_WIN_LOG))):
    LOG_FILE = _WIN_LOG
else:
    LOG_FILE = _UNIX_LOG

try:
    os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
except Exception:
    LOG_FILE = os.path.join(os.path.expanduser("~"), "runtime_debug.log")
    os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)


def dlog(msg: str):
    """Write a timestamped debug line to stdout AND the log file immediately."""
    import datetime
    ts = datetime.datetime.now().strftime("%H:%M:%S.%f")[:-3]
    line = f"[{ts}][DEBUG] {msg}\n"
    try:
        sys.stdout.write(line)
        sys.stdout.flush()
    except Exception:
        pass
    try:
        with open(LOG_FILE, "a", encoding="utf-8", errors="replace") as _f:
            _f.write(line)
            _f.flush()
    except Exception:
        pass


# ── Global uncaught-exception handler ──────────────────────────────────────
def _handle_exception(exc_type, exc_value, exc_tb):
    dlog(f"UNCAUGHT EXCEPTION: {exc_type.__name__}: {exc_value}")
    tb_str = "".join(_tb.format_exception(exc_type, exc_value, exc_tb))
    dlog(tb_str)
    try:
        with open(LOG_FILE, "a", encoding="utf-8", errors="replace") as _f:
            _tb.print_exception(exc_type, exc_value, exc_tb, file=_f)
            _f.flush()
    except Exception:
        pass


sys.excepthook = _handle_exception

# ── Bootstrap log ──────────────────────────────────────────────────────────
dlog("=" * 60)
dlog("=== SUDO STUDIO RUNTIME STARTING ===")
dlog("=" * 60)
dlog(f"Python version : {sys.version}")
dlog(f"Platform       : {sys.platform}")
dlog(f"Executable     : {sys.executable}")
dlog(f"CWD            : {os.getcwd()}")
dlog(f"Args           : {sys.argv}")
dlog(f"Log file       : {LOG_FILE}")
dlog("Bootstrap block OK")
# ══════════════════════════════════════════════════════════════════════════════
# END DEBUG BOOTSTRAP
# ══════════════════════════════════════════════════════════════════════════════

"""
SUDO STUDIO - AI RUNTIME SERVER v2.2
Intelligent model detection: scans local cache BEFORE downloading.
Never re-downloads a model that is already present.

Boot logic:
  1. Scan ~/.sudo_studio/models + HF cache for existing compatible models
  2. If found → use it directly (no download)
  3. If multiple found → pick best (priority list)
  4. If found but corrupted → skip it, log why, download fresh copy
  5. Only if nothing valid found → download default model
  6. Idempotent: successive runs never create duplicates
"""

# ── OFFLINE MODE: force HuggingFace to load from local cache only ──────────
# Must be set BEFORE any transformers / huggingface_hub import.
dlog("Setting HuggingFace offline env vars...")
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["HF_DATASETS_OFFLINE"] = "1"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ.setdefault(
    "HF_HOME",
    os.path.join(os.path.expanduser("~"), ".sudo_studio")
)
dlog(f"HF_HOME = {os.environ.get('HF_HOME')}")
dlog("HuggingFace offline env vars OK")
# ───────────────────────────────────────────────────────────────────────────

dlog("Importing stdlib: json, logging, time, threading, gc, hashlib, pathlib...")
import json, logging, time, threading, gc, hashlib
from pathlib import Path
dlog("stdlib imports OK")

dlog("Importing flask...")
from flask import Flask, request, jsonify, Response, stream_with_context
import openai_compat  # P1: OpenAI API + n_ctx policy (sibling module, no cycle: stdlib only)
import policy_gate  # P15 3b: admin allow-list gate for /reload + /download (sibling, stdlib only)
import ram_messages   # P69-C9: messages memoire clairs (sans dependance)
import forensics      # P69-A: faulthandler + trace d'appel avant le moteur natif
import heartbeat      # P69-B: battement de coeur inblocable (thread separe, port 6001)
dlog("flask imported OK")

dlog("Importing flask_cors...")
from flask_cors import CORS
dlog("flask_cors imported OK")

dlog("Configuring Python logging...")
# ─── Logging ────────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(message)s',
    handlers=[logging.StreamHandler(sys.stdout)]
)
logger = logging.getLogger('sudo-runtime')
# P21: uniform structured journal (human + JSON, masked, rotated file journals).
try:
    import p21_journal
    p21_journal.install()
except Exception:
    p21_journal = None
dlog("Python logging configured OK")

dlog("Creating Flask app...")
# ─── App ────────────────────────────────────────────────────────────────────────
app = Flask(__name__)
CORS(app)
try:
    if p21_journal is not None:
        app.before_request(p21_journal.before_request_corr)
except Exception:
    pass
dlog("Flask app + CORS created OK")

# ─── State ──────────────────────────────────────────────────────────────────────
class State:
    model        = None
    tokenizer    = None
    model_name   = None
    loaded       = False
    loading      = False
    error        = None
    device       = 'cpu'
    download_progress    = 0      # 0-100 (percentage)
    download_bytes       = 0      # bytes downloaded so far
    download_total_bytes = 0      # total file size in bytes (0 = unknown)
    download_speed_mbps  = 0.0    # current download speed MB/s
    download_eta_seconds = 0      # estimated seconds remaining
    download_model_id    = None   # which model is being downloaded
    download_error       = None   # last explicit download failure reason
    startup_time = time.time()
    requests     = 0
    backend      = 'transformers'   # 'llama_cpp' or 'transformers'
    # Detection result info
    detected_local = False   # True if model was found locally
    detection_log  = []      # Messages from the scan phase
    current_job    = None    # Active load job {model, force_download, started_at} or None
    n_ctx          = None    # P1-c: active context size (None until first load)
    n_ctx_nominal  = None    # P68-B: taille demandee AVANT la politique RAM
    n_ctx_reduction = None   # P68-B: {"reduced":.., "message":..} ou None
    n_ctx_session  = None    # P69-C8: fenetre figee pour la session
    n_ctx_reason   = None    # P69-C8: pourquoi cette fenetre

state = State()

# ─── Model config ───────────────────────────────────────────────────────────────
DEFAULT_MODEL = "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF"
DEFAULT_MODEL_FILENAME = "qwen2.5-coder-1.5b-instruct-q4_k_m.gguf"
DEFAULT_MODEL_HF_REPO  = "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF"

# Sudo Studio dedicated models directory
MODELS_DIR = Path(os.path.expanduser("~")) / ".sudo_studio" / "models"
MODELS_DIR.mkdir(parents=True, exist_ok=True)

# State file: remembers which model was last validated
STATE_FILE = MODELS_DIR / "model_state.json"

# RAM requirements per model (GB)
MODEL_RAM_REQUIREMENTS = {
    "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF":           1.5,  # Q4_K_M GGUF ≈ 1GB on disk, ~1.5GB RAM
    "bartowski/Qwen2.5-Coder-7B-Instruct-GGUF":         5.5,
    "bartowski/Qwen2.5-Coder-14B-Instruct-GGUF":        10.0,
    "TinyLlama/TinyLlama-1.1B-Chat-v1.0":               2.5,
    "deepseek-ai/deepseek-coder-1.3b-instruct":         3.0,
    "meta-llama/Llama-3.2-1B-Instruct":                 2.5,
    "meta-llama/Llama-3.2-3B-Instruct":                 4.0,
    "bartowski/Llama-3.2-8B-Instruct-GGUF":             7.0,
    "bartowski/Meta-Llama-3.1-8B-Instruct-GGUF":        7.0,
    "bartowski/Meta-Llama-3.1-13B-Instruct-GGUF":       10.0,
    "bartowski/mistral-7b-instruct-v0.2-GGUF":          6.0,
    "bartowski/CodeLlama-7b-Instruct-GGUF":             6.0,
    "bartowski/CodeLlama-13b-Instruct-GGUF":            10.0,
    "bartowski/deepseek-coder-v2-lite-instruct-GGUF":   9.0,
    "microsoft/phi-2":                                   6.0,
    "bartowski/phi-3-mini-4k-instruct-GGUF":             4.0,
    "mistralai/Mistral-7B-Instruct-v0.2":                16.0,
}

# ─── Full model catalogue with sizes and descriptions (for UI display) ──────────
# BEGIN MODEL_CATALOGUE (genere depuis models-manifest.json - ne pas editer)
MODEL_CATALOGUE = [
    {
        "id":          "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF",
        "name":        "Qwen2.5 Coder 1.5B Q4_K_M",
        "filename":    "qwen2.5-coder-1.5b-instruct-q4_k_m.gguf",
        "size_gb":     1.1,
        "ram_gb":      None,
        "type":        "gguf",
        "license":     "Apache-2.0",
        "publisher":   "Alibaba Cloud (Qwen)",
        "description": "Qwen2.5 Coder 1.5B Q4_K_M - Alibaba Cloud (Qwen) - licence Apache-2.0",
        "recommended": True,
    },
    {
        "id":          "bartowski/phi-3-mini-4k-instruct-GGUF",
        "name":        "Phi-3 Mini 4K",
        "filename":    "Phi-3-mini-4k-instruct-Q4_K_M.gguf",
        "size_gb":     2.4,
        "ram_gb":      None,
        "type":        "gguf",
        "license":     "MIT",
        "publisher":   "Microsoft",
        "description": "Phi-3 Mini 4K - Microsoft - licence MIT",
        "recommended": False,
    },
    {
        "id":          "meta-llama/Llama-3.2-3B-Instruct",
        "name":        "Llama 3.2 3B",
        "filename":    None,
        "size_gb":     None,
        "ram_gb":      None,
        "type":        "gguf",
        "license":     "LicenseRef-Llama3.2",
        "publisher":   "Meta Platforms",
        "description": "Llama 3.2 3B - Meta Platforms - licence LicenseRef-Llama3.2",
        "recommended": False,
    },
    {
        "id":          "bartowski/Qwen2.5-Coder-7B-Instruct-GGUF",
        "name":        "Qwen2.5 Coder 7B Q4_K_M",
        "filename":    "Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf",
        "size_gb":     4.7,
        "ram_gb":      None,
        "type":        "gguf",
        "license":     "Apache-2.0",
        "publisher":   "Alibaba Cloud (Qwen)",
        "description": "Qwen2.5 Coder 7B Q4_K_M - Alibaba Cloud (Qwen) - licence Apache-2.0",
        "recommended": False,
    },
    {
        "id":          "bartowski/mistral-7b-instruct-v0.2-GGUF",
        "name":        "Mistral 7B v0.2",
        "filename":    None,
        "size_gb":     None,
        "ram_gb":      None,
        "type":        "gguf",
        "license":     "Apache-2.0",
        "publisher":   "Mistral AI",
        "description": "Mistral 7B v0.2 - Mistral AI - licence Apache-2.0",
        "recommended": False,
    },
    {
        "id":          "bartowski/Meta-Llama-3.1-8B-Instruct-GGUF",
        "name":        "Llama 3.1 8B Instruct",
        "filename":    "Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf",
        "size_gb":     4.9,
        "ram_gb":      None,
        "type":        "gguf",
        "license":     "LicenseRef-Llama3.1",
        "publisher":   "Meta Platforms",
        "description": "Llama 3.1 8B Instruct - Meta Platforms - licence LicenseRef-Llama3.1",
        "recommended": False,
    },
    {
        "id":          "bartowski/deepseek-coder-v2-lite-instruct-GGUF",
        "name":        "DeepSeek Coder V2 Lite",
        "filename":    "DeepSeek-Coder-V2-Lite-Instruct-Q4_K_M.gguf",
        "size_gb":     10.4,
        "ram_gb":      None,
        "type":        "gguf",
        "license":     "LicenseRef-DeepSeek-1.0",
        "publisher":   "DeepSeek",
        "description": "DeepSeek Coder V2 Lite - DeepSeek - licence LicenseRef-DeepSeek-1.0",
        "recommended": False,
    },
    {
        "id":          "bartowski/Qwen2.5-Coder-14B-Instruct-GGUF",
        "name":        "Qwen2.5 Coder 14B Q4_K_M",
        "filename":    "Qwen2.5-Coder-14B-Instruct-Q4_K_M.gguf",
        "size_gb":     9,
        "ram_gb":      None,
        "type":        "gguf",
        "license":     "Apache-2.0",
        "publisher":   "Alibaba Cloud (Qwen)",
        "description": "Qwen2.5 Coder 14B Q4_K_M - Alibaba Cloud (Qwen) - licence Apache-2.0",
        "recommended": False,
    },
    {
        "id":          "mistralai/Mistral-7B-Instruct-v0.2",
        "name":        "Mistral 7B v0.2 (format HF)",
        "filename":    None,
        "size_gb":     None,
        "ram_gb":      None,
        "type":        "gguf",
        "license":     "Apache-2.0",
        "publisher":   "Mistral AI",
        "description": "Mistral 7B v0.2 (format HF) - Mistral AI - licence Apache-2.0",
        "recommended": False,
    },
]
# END MODEL_CATALOGUE
# Priority order: GGUF Qwen coder first (lightest + best code quality)
MODEL_PRIORITY = [
    "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF",
    "TinyLlama/TinyLlama-1.1B-Chat-v1.0",
    "deepseek-ai/deepseek-coder-1.3b-instruct",
    "meta-llama/Llama-3.2-1B-Instruct",
    "Qwen/Qwen2.5-Coder-1.5B-Instruct",
    "microsoft/phi-2",
    "mistralai/Mistral-7B-Instruct-v0.2",
]

# ─── RAM helpers ────────────────────────────────────────────────────────────────
# --- Low-RAM safety layer -----------------------------------------------------
# Sits ON TOP of the detection logic: detect_existing_model() and
# select_best_local_model() are intentionally NOT modified. Every load path
# (boot, /reload, /download, load_model_thread) must pass this gate first.
RAM_SAFETY_MARGIN   = 1.3   # required_ram x margin must fit in available RAM
RAM_CRITICAL_MIN_GB = 0.3   # abort load if available RAM drops below ~300MB

_RAM_SOURCE = "unknown"     # set by get_available_ram_gb(): psutil|proc|ctypes|fallback

def get_available_ram_gb() -> float:
    global _RAM_SOURCE
    try:
        import psutil
        _RAM_SOURCE = "psutil"
        return psutil.virtual_memory().available / 1e9
    except Exception:
        pass
    try:
        with open('/proc/meminfo') as f:
            info = dict(line.split()[:2] for line in f if len(line.split()) >= 2)
        _RAM_SOURCE = "proc"
        return int(info.get('MemAvailable:', 0)) / 1024 / 1024
    except Exception:
        pass
    try:
        import ctypes
        class MEMSTATUS(ctypes.Structure):
            _fields_ = [("dwLength",              ctypes.c_ulong),
                        ("dwMemoryLoad",           ctypes.c_ulong),
                        ("ullTotalPhys",           ctypes.c_ulonglong),
                        ("ullAvailPhys",           ctypes.c_ulonglong),
                        ("ullTotalPageFile",       ctypes.c_ulonglong),
                        ("ullAvailPageFile",       ctypes.c_ulonglong),
                        ("ullTotalVirtual",        ctypes.c_ulonglong),
                        ("ullAvailVirtual",        ctypes.c_ulonglong),
                        ("ullAvailExtendedVirtual",ctypes.c_ulonglong)]
        ms = MEMSTATUS()
        ms.dwLength = ctypes.sizeof(MEMSTATUS)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(ms))
        _RAM_SOURCE = "ctypes"
        return ms.ullAvailPhys / 1e9
    except Exception:
        _RAM_SOURCE = "fallback"
        return 4.0

def get_total_ram_gb() -> float:
    try:
        with open('/proc/meminfo') as f:
            info = dict(line.split()[:2] for line in f if len(line.split()) >= 2)
        return int(info.get('MemTotal:', 0)) / 1024 / 1024
    except Exception:
        pass
    try:
        import psutil
        return psutil.virtual_memory().total / 1e9
    except Exception:
        return 4.0

def required_with_margin(required_gb: float) -> float:
    """RAM requirement inflated by the safety margin."""
    try:
        return float(required_gb) * RAM_SAFETY_MARGIN
    except Exception:
        return 3.0 * RAM_SAFETY_MARGIN


def ram_fits(required_gb: float, avail_gb: float = None) -> bool:
    """True if required_gb (with safety margin) fits in available RAM."""
    if avail_gb is None:
        avail_gb = get_available_ram_gb()
    return avail_gb >= required_with_margin(required_gb)


def _current_model_ram_gb() -> float:
    """Catalogue ram_gb held by the currently loaded model, else 0.0 (P12)."""
    try:
        if not (state.loaded and state.model_name):
            return 0.0
        for m in gguf_catalogue():
            mid = m.get("id")
            if mid and mid in state.model_name:
                return float(m.get("ram_gb", 0.0) or 0.0)
    except Exception:
        pass
    return 0.0


def comparable_ram_gb(avail_gb: float = None) -> float:
    """Available RAM plus the loaded model's RAM (a switch frees it) (P12)."""
    if avail_gb is None:
        avail_gb = get_available_ram_gb()
    return avail_gb + _current_model_ram_gb()


def check_ram_for_model(model_id: str):
    required   = MODEL_RAM_REQUIREMENTS.get(model_id, 3.0)
    with_margin = required_with_margin(required)
    available  = get_available_ram_gb()
    # P12: compare against comparable RAM (a switch frees the current model);
    # the reported figures below stay raw (honest display).
    if comparable_ram_gb(available) < with_margin:
        msg = (f"RAM insuffisante : {available:.1f} Go disponibles, "
               f"{with_margin:.1f} Go requis minimum "
               f"(base {required:.1f} Go x marge {RAM_SAFETY_MARGIN}) "
               f"pour {model_id}.")
        return False, available, required, msg
    return True, available, required, "OK"


def gguf_catalogue():
    """Catalogue restricted to GGUF models (TASK 3c: transformers hidden)."""
    return [m for m in MODEL_CATALOGUE if m.get("type") == "gguf"]


def select_safe_catalogue_model(avail_gb: float = None):
    """
    Return the smallest catalogue model (by ram_gb) whose margined requirement
    fits in avail_gb. Recommended model wins ties. Returns None if nothing fits.
    Used ONLY when no model is downloaded/selected yet (boot path).
    """
    if avail_gb is None:
        avail_gb = get_available_ram_gb()
    fitting = [m for m in gguf_catalogue()
               if ram_fits(m.get("ram_gb", 99.0), avail_gb)]
    if not fitting:
        return None
    fitting.sort(key=lambda m: (not m.get("recommended", False),
                                m.get("ram_gb", 99.0)))
    return fitting[0]


def _refuse_load_for_ram(model_id: str, avail: float, req: float, where: str) -> str:
    """
    Central refusal: logs proof lines (dlog + logger) with exact figures,
    sets UI-visible error state, and returns the user-facing message.
    Called INSTEAD of any detection/download/load attempt.
    """
    with_margin = required_with_margin(req)
    msg = (f"RAM insuffisante : {avail:.1f} Go disponibles, "
           f"{with_margin:.1f} Go requis minimum pour {model_id}. "
           f"Liberez de la RAM ou choisissez un modele plus petit.")
    dlog(f"[RAM-REFUSE][{where}] model={model_id} avail={avail:.2f}GB "
         f"required={req:.2f}GB with_margin={with_margin:.2f}GB")
    logger.warning(f"[RAM-REFUSE][{where}] {msg}")
    _log_detect(f"[RAM-REFUSE] {msg}")
    state.error = msg
    state.download_error = msg
    state.loading = False
    state.loaded = False
    state.download_progress = 0
    gc.collect()
    return msg


class _RamWatchdog(threading.Thread):
    """
    Polls available RAM during a blocking model load. Llama()/from_pretrained
    cannot be interrupted mid-call from Python, so on critical RAM the watchdog
    trips: the load is then NOT reported as success - the model is released
    immediately and an explicit failure is surfaced instead (no fake success).
    Self-stops when state.loading becomes False or when disarmed.
    """
    def __init__(self, model_id: str, poll_seconds: float = 0.5):
        super().__init__(daemon=True, name="RamWatchdog")
        self.model_id = model_id
        self.poll_seconds = poll_seconds
        self.tripped = False
        self.trip_avail = None
        self.samples = 0
        self.lowest_avail = None
        self._disarmed = False

    def disarm(self):
        self._disarmed = True

    def run(self):
        dlog(f"[RAM-WD] watchdog armed for {self.model_id} "
             f"(critical below {RAM_CRITICAL_MIN_GB}GB)")
        try:
            while not self._disarmed and state.loading:
                try:
                    avail = get_available_ram_gb()
                except Exception:
                    break
                self.samples += 1
                if self.lowest_avail is None or avail < self.lowest_avail:
                    self.lowest_avail = avail
                if avail < RAM_CRITICAL_MIN_GB and not self.tripped:
                    self.tripped = True
                    self.trip_avail = avail
                    msg = (f"[RAM-WD] CRITICAL: available RAM fell to {avail:.2f}GB "
                           f"during load of {self.model_id} "
                           f"(threshold {RAM_CRITICAL_MIN_GB}GB). "
                           f"Load will be aborted, model will NOT be kept.")
                    dlog(msg)
                    logger.error(msg)
                    state.download_error = (
                        f"Echec chargement : RAM critique pendant le chargement "
                        f"({avail:.2f} Go restants). Modele non charge.")
                    break
                if self.samples % 40 == 0:
                    dlog(f"[RAM-WD] load in progress: {avail:.2f}GB available "
                         f"(lowest {self.lowest_avail:.2f}GB)")
                time.sleep(self.poll_seconds)
        finally:
            dlog(f"[RAM-WD] watchdog stopped for {self.model_id} "
                 f"(tripped={self.tripped} samples={self.samples})")

# --- CPU variant selection (llama-cpp compat/avx2) ---------------------------
# Old CPUs crash with STATUS_ILLEGAL_INSTRUCTION (0xc000001d) when the bundled
# llama.cpp binary uses AVX2/FMA. The build embeds TWO prebuilt trees
# (see 02-runtime-build.yml); at startup we detect the CPU and import the
# matching one. No variant dir (dev install) -> plain `import llama_cpp`.
LLAMA_VARIANTS_DIRNAME = "llama_variants"
_CPU_VARIANT = None  # cached 'avx2' | 'compat', chosen once per process

def _cpu_has_avx_avx2() -> tuple:
    """Return (has_avx2, has_avx). Windows: IsProcessorFeaturePresent; else cpuinfo."""
    # Windows official API: 40 = AVX2 (PF_AVX2_INSTRUCTIONS_AVAILABLE),
    # 39 = AVX (PF_AVX_INSTRUCTIONS_AVAILABLE).
    try:
        import ctypes
        _windll = getattr(ctypes, 'windll', None)
        if _windll is not None:
            _k32 = _windll.kernel32
            _k32.IsProcessorFeaturePresent.restype = ctypes.c_bool
            has_avx2 = bool(_k32.IsProcessorFeaturePresent(40))
            has_avx = bool(_k32.IsProcessorFeaturePresent(39))
            return has_avx2, has_avx
    except Exception:
        pass
    # Linux/macOS fallback: parse CPU flags (also used by CI/sandbox tests).
    try:
        with open('/proc/cpuinfo') as f:
            flags = f.read().lower()
        return ('avx2' in flags, 'avx' in flags)
    except Exception:
        pass
    return False, False


def detect_cpu_variant() -> str:
    """Choose 'avx2' if the CPU supports it, else 'compat'. Cached + logged.

    P60: SUDO_LLAMACPP_VARIANT=avx2|compat forces the choice so CI can prove
    BOTH variants really load (an old CPU is what the compat build exists for).
    An unknown value is ignored: the real CPU detection always wins.
    """
    global _CPU_VARIANT
    if _CPU_VARIANT is None:
        forced = (os.environ.get('SUDO_LLAMACPP_VARIANT') or '').strip().lower()
        if forced in ('avx2', 'compat'):
            _CPU_VARIANT = forced
            logger.info(f"[CPU] variante forcee par SUDO_LLAMACPP_VARIANT={forced}")
            dlog(f"[CPU] forced variant={forced} (env)")
            return _CPU_VARIANT
        has_avx2, has_avx = _cpu_has_avx_avx2()
        _CPU_VARIANT = 'avx2' if has_avx2 else 'compat'
        dlog(f"[CPU] AVX2={has_avx2} AVX={has_avx} -> variant={_CPU_VARIANT}")
        logger.info(f"[CPU] AVX2={has_avx2} AVX={has_avx} -> variant={_CPU_VARIANT}")
    return _CPU_VARIANT


def _llama_variant_dir(variant: str):
    """Locate the bundled llama_variants/<variant> tree, or None (dev install)."""
    candidates = []
    try:
        # PyInstaller --onefile extracts data files under the bundle root.
        _meipass = getattr(sys, '_MEIPASS', None)
        if _meipass:
            candidates.append(Path(_meipass) / LLAMA_VARIANTS_DIRNAME / variant)
    except Exception:
        pass
    try:
        candidates.append(Path(sys.executable).resolve().parent / LLAMA_VARIANTS_DIRNAME / variant)
    except Exception:
        pass
    try:
        candidates.append(Path(__file__).resolve().parent / LLAMA_VARIANTS_DIRNAME / variant)
    except Exception:
        pass
    for c in candidates:
        try:
            if (c / 'llama_cpp').is_dir():
                return c
        except Exception:
            pass
    return None


def import_llama_cpp():
    """Import (Llama, llama_cpp_package, variant) from the CPU-matched tree."""
    variant = detect_cpu_variant()
    vdir = _llama_variant_dir(variant)
    if vdir is not None:
        vdir_s = str(vdir)
        if vdir_s not in sys.path:
            sys.path.insert(0, vdir_s)
        dlog(f"[CPU] llama_cpp variant '{variant}' selected from {vdir_s}")
        logger.info(f"[CPU] llama_cpp variant '{variant}' selected")
    else:
        dlog(f"[CPU] no bundled '{variant}' tree found, trying plain llama_cpp import")
    from llama_cpp import Llama
    import llama_cpp as _pkg
    return Llama, _pkg, variant


# ─── State persistence ──────────────────────────────────────────────────────────
def load_model_state() -> dict:
    """Load persisted model state (last valid model path/id)."""
    try:
        if STATE_FILE.exists():
            with open(STATE_FILE, 'r') as f:
                return json.load(f)
    except Exception as e:
        logger.debug(f"[STATE] Could not read state file: {e}")
    return {}

def save_model_state(model_id: str, cache_path: str = "", n_ctx: int = None):
    """Persist which model was last validated, to avoid re-scanning on restart."""
    try:
        data = {
            "model_id":   model_id,
            "cache_path": cache_path,
            "n_ctx":      n_ctx,
            "saved_at":   time.strftime("%Y-%m-%dT%H:%M:%S"),
        }
        with open(STATE_FILE, 'w') as f:
            json.dump(data, f, indent=2)
        logger.debug(f"[STATE] Saved model state: {model_id}")
    except Exception as e:
        logger.warning(f"[STATE] Could not save state: {e}")

# ─── Local model detection ──────────────────────────────────────────────────────
def _log_detect(msg: str):
    """Log detection message to both logger and state."""
    logger.info(msg)
    state.detection_log.append(msg)

def scan_hf_cache_for_models() -> list:
    """
    Scan the HuggingFace cache for any previously downloaded models.
    Returns list of dicts: [{model_id, cache_dir, size_mb, valid}]
    """
    found = []
    try:
        from huggingface_hub import scan_cache_dir
        cache_info = scan_cache_dir()
        for repo in cache_info.repos:
            if repo.repo_type != 'model':
                continue
            size_mb = repo.size_on_disk / (1024 * 1024)
            # A valid model cache must be > 50 MB (avoids stubs / partial downloads)
            valid = (repo.size_on_disk > 50 * 1024 * 1024)
            found.append({
                'model_id': repo.repo_id,
                'size_mb':  round(size_mb, 1),
                'valid':    valid,
                'source':   'hf_cache',
            })
        _log_detect(f"[SCAN] HuggingFace cache: {len(found)} model(s) found")
    except ImportError:
        _log_detect("[SCAN] huggingface_hub not available, skipping HF cache scan")
    except Exception as e:
        _log_detect(f"[SCAN] HF cache scan error: {e}")
    return found

def scan_sudo_models_dir() -> list:
    """
    Scan ~/.sudo_studio/models for any downloaded models.
    Handles:
      - transformers model dirs (must have config.json + weight files)
      - standalone GGUF files (*.gguf > 100MB), placed directly in MODELS_DIR
        or in any HF hub cache sub-directory.
    """
    found = []
    if not MODELS_DIR.exists():
        return found
    try:
        # ── Pass A: transformers model dirs (config.json + weight files) ──────
        for candidate in MODELS_DIR.rglob("config.json"):
            model_dir = candidate.parent
            weight_files = (
                list(model_dir.glob("*.bin")) +
                list(model_dir.glob("*.safetensors")) +
                list(model_dir.glob("*.gguf")) +
                list(model_dir.glob("pytorch_model*.bin"))
            )
            if not weight_files:
                _log_detect(f"[SCAN] Skipping {model_dir.name}: config.json present but no weights")
                continue
            # TASK 3b: a transformers model is valid only with a tokenizer too.
            if not ((model_dir / "tokenizer.json").exists()
                    or (model_dir / "tokenizer_config.json").exists()):
                _log_detect(f"[SCAN] Skipping {model_dir.name}: no tokenizer (incomplete model)")
                continue
            model_id   = _extract_model_id_from_config(candidate)
            total_size = sum(f.stat().st_size for f in model_dir.rglob("*") if f.is_file())
            size_mb    = round(total_size / (1024 * 1024), 1)
            valid      = (total_size > 50 * 1024 * 1024)
            found.append({
                'model_id':   model_id or model_dir.name,
                'cache_dir':  str(model_dir),
                'size_mb':    size_mb,
                'valid':      valid,
                'source':     'sudo_models_dir',
            })

        # ── Pass B: standalone GGUF files (llama-cpp-python format) ──────────
        # hf_hub_download stores files under:
        #   MODELS_DIR/models--Owner--Repo/snapshots/HASH/filename.gguf
        # We also accept files placed directly in MODELS_DIR.
        for gf in MODELS_DIR.rglob("*.gguf"):
            size_bytes = gf.stat().st_size
            if size_bytes < 100 * 1024 * 1024:   # < 100 MB → likely partial/corrupt
                _log_detect(f"[SCAN] Skipping small GGUF: {gf.name} ({size_bytes//1024}KB)")
                continue
            size_mb = round(size_bytes / (1024 * 1024), 1)
            # Infer a human-readable model_id from the file name
            stem = gf.stem.lower()
            if "qwen" in stem and "coder" in stem:
                model_id = DEFAULT_MODEL
            elif "tinyllama" in stem:
                model_id = "TinyLlama/TinyLlama-1.1B-Chat-v1.0"
            else:
                model_id = gf.stem
            # Avoid duplicates (transformers scan may have already found it)
            already = any(m.get('cache_dir') == str(gf) for m in found)
            if not already:
                _log_detect(f"[SCAN] Found standalone GGUF: {gf.name} ({size_mb}MB)")
                found.append({
                    'model_id':   model_id,
                    'resolved_id': model_id,
                    'cache_dir':  str(gf),   # path to the file itself
                    'size_mb':    size_mb,
                    'valid':      True,
                    'source':     'gguf_file',
                })

        _log_detect(f"[SCAN] Sudo models dir: {len(found)} model(s) found")
    except Exception as e:
        _log_detect(f"[SCAN] Models dir scan error: {e}")
    return found

def _extract_model_id_from_config(config_path: Path) -> str:
    """Try to extract model_type or _name_or_path from config.json."""
    try:
        with open(config_path, 'r', encoding='utf-8') as f:
            cfg = json.load(f)
        # _name_or_path is the canonical HuggingFace model ID
        name = cfg.get('_name_or_path', '')
        if name and '/' in name:
            return name
        # Fallback: use architectures
        archs = cfg.get('architectures', [])
        if archs:
            return archs[0]
    except Exception:
        pass
    return ""

def select_best_local_model(all_found: list,
                            target_model_id: str = None) -> dict | None:
    """
    Given all locally found models, pick the best one.

    PRIORITY RULES (in order):
      1. If target_model_id is set → ONLY return that exact model.
         Never fall back to an unrelated cached model silently.
         Unrelated models are logged as a warning and ignored.
      2. If no target given → use MODEL_PRIORITY list (lighter-first).
      3. If no priority match → free fallback to first valid model.
    Returns the selected entry, or None (triggers download).
    """
    valid = [m for m in all_found if m['valid']]
    if not valid:
        return None

    avail_ram = get_available_ram_gb()

    # ── Case A: a specific model was requested ────────────────────────────
    if target_model_id:
        t = target_model_id.lower()
        for m in valid:
            mid = m['model_id'].lower()
            if t in mid or mid in t:
                ram_req = MODEL_RAM_REQUIREMENTS.get(target_model_id, 3.0)
                if avail_ram >= ram_req:
                    _log_detect(f"[SELECT] Exact match for configured model: {m['model_id']} ({m['size_mb']}MB, RAM OK)")
                    m['resolved_id'] = target_model_id
                    return m
                else:
                    _log_detect(f"[SELECT] Configured model found but RAM insufficient: needs {ram_req:.1f}GB, have {avail_ram:.1f}GB")
                    return None  # force download to report RAM issue properly

        # Configured model NOT found — log warning and return None to trigger download
        unrelated = [m['model_id'] for m in valid]
        _log_detect(
            f"[WARN] Configured model '{target_model_id}' not found locally. "
            f"Found unrelated model(s): {unrelated}. "
            f"Returning None to trigger proper download — will NOT silently use wrong model."
        )
        logger.warning(
            f"[MODEL] Configured model '{target_model_id}' absent from local cache. "
            f"Unrelated cached model(s) ignored: {unrelated}. Downloading correct model."
        )
        return None  # ← caller will download the right model

    # ── Case B: no target — use priority list then free fallback ─────────
    for priority_id in MODEL_PRIORITY:
        for m in valid:
            mid = m['model_id']
            if priority_id.lower() in mid.lower() or mid.lower() in priority_id.lower():
                ram_req = MODEL_RAM_REQUIREMENTS.get(priority_id, 3.0)
                if avail_ram >= ram_req:
                    _log_detect(f"[SELECT] Priority match: {priority_id} ({m['size_mb']}MB, RAM OK)")
                    m['resolved_id'] = priority_id
                    return m
                else:
                    _log_detect(f"[SELECT] Skip {priority_id}: needs {ram_req}GB, only {avail_ram:.1f}GB")

    # Free fallback (no priority match, no target configured)
    m = valid[0]
    _log_detect(f"[SELECT] Free fallback: using first valid model: {m['model_id']} ({m['size_mb']}MB)")
    m['resolved_id'] = m['model_id']
    return m

def _ids_match(a: str, b: str) -> bool:
    """Fuzzy model-id match (same rule as select_best_local_model)."""
    try:
        x, y = (a or '').lower(), (b or '').lower()
        return bool(x and y) and (x in y or y in x)
    except Exception:
        return False


def _gguf_complete(path) -> bool:
    """A GGUF model is complete if a >100MB .gguf file exists (file or dir)."""
    try:
        if path.is_file():
            return path.suffix.lower() == '.gguf' and path.stat().st_size > 100 * 1024 * 1024
        if path.is_dir():
            return any(f.stat().st_size > 100 * 1024 * 1024 for f in path.glob('*.gguf') if f.is_file())
    except Exception:
        pass
    return False


def _transformers_complete(model_dir) -> bool:
    """A transformers model is complete with config + tokenizer + weights."""
    try:
        if not model_dir.is_dir():
            return False
        has_config = (model_dir / 'config.json').is_file()
        has_tokenizer = ((model_dir / 'tokenizer.json').is_file()
                         or (model_dir / 'tokenizer_config.json').is_file())
        has_weights = (any(model_dir.glob('*.safetensors'))
                       or any(model_dir.glob('pytorch_model*.bin'))
                       or any(model_dir.glob('*.bin')))
        return has_config and has_tokenizer and has_weights
    except Exception:
        return False


def detect_existing_model(requested_model: str) -> dict | None:
    """
    Main detection function. Returns the best model to use or None.

    Priority:
      1. State file (last validated model) — fastest path
      2. HF cache scan
      3. Sudo models dir scan
      4. None → caller must download
    """
    _log_detect("[DETECT] Searching for existing AI models...")

    # ── Step 1: check persisted state ──────────────────────────────────────
    saved = load_model_state()
    if saved.get('model_id'):
        saved_id = saved['model_id']
        saved_path = saved.get('cache_path', '')
        _log_detect(f"[DETECT] State file: last model = {saved_id}")
        # TASK 3b: the REQUESTED model wins. Ignore a state file that points
        # to a different model, or to an incomplete one (config without
        # tokenizer/weights, small GGUF, ...).
        _use_saved = False
        if requested_model and not _ids_match(saved_id, requested_model):
            _log_detect(f"[DETECT] State file ignored: points to '{saved_id}' "
                        f"but '{requested_model}' was requested.")
        elif saved_path and Path(saved_path).exists():
            p = Path(saved_path)
            if _gguf_complete(p) or _transformers_complete(p):
                _use_saved = True
            else:
                _log_detect(f"[DETECT] State file ignored: '{saved_path}' is incomplete "
                            f"(missing tokenizer/weights or GGUF too small).")
        else:
            _log_detect(f"[DETECT] State file path no longer exists: {saved_path}")
        if _use_saved:
            _log_detect(f"[DETECT] Existing model found (state file validated: {saved_path}).")
            return {
                'model_id':    saved_id,
                'resolved_id': saved_id,
                'cache_dir':   saved_path,
                'source':      'state_file',
                'valid':       True,
                'size_mb':     0,
            }
        _log_detect(f"[DETECT] State file ignored, running full scan...")

    # ── Step 2: if a specific model was requested, check it first ───────────
    if requested_model:
        _log_detect(f"[DETECT] Checking requested model: {requested_model}")
        hf_found = _check_model_in_hf_cache(requested_model)
        if hf_found:
            _log_detect(f"[DETECT] Requested model found in cache. Using local model.")
            return hf_found

    # ── Step 3: full scan ────────────────────────────────────────────────────
    _log_detect("[DETECT] Running full local scan...")
    all_found = []
    all_found.extend(scan_hf_cache_for_models())
    all_found.extend(scan_sudo_models_dir())

    # Deduplicate by model_id
    seen = set()
    deduped = []
    for m in all_found:
        key = m['model_id'].lower()
        if key not in seen:
            seen.add(key)
            deduped.append(m)

    _log_detect(f"[DETECT] Total unique models found: {len(deduped)}")

    if not deduped:
        _log_detect("[DETECT] No compatible model found locally.")
        return None

    # List all found models
    for m in deduped:
        status = "valid" if m['valid'] else "INVALID (too small / corrupted)"
        _log_detect(f"[DETECT]   • {m['model_id']} — {m['size_mb']}MB [{status}]")

    best = select_best_local_model(deduped, requested_model)
    if best:
        _log_detect(f"[DETECT] Model verified. Using local model: {best.get('resolved_id', best['model_id'])}")
    else:
        _log_detect("[DETECT] All found models are invalid (corrupted/incomplete). Will download.")
    return best

def _check_model_in_hf_cache(model_id: str) -> dict | None:
    """Check if a specific model_id is in the HuggingFace cache."""
    try:
        from huggingface_hub import scan_cache_dir
        cache_info = scan_cache_dir()
        for repo in cache_info.repos:
            if repo.repo_id.lower() == model_id.lower():
                valid = repo.size_on_disk > 50 * 1024 * 1024
                if valid:
                    return {
                        'model_id':    repo.repo_id,
                        'resolved_id': repo.repo_id,
                        'size_mb':     round(repo.size_on_disk / (1024*1024), 1),
                        'valid':       True,
                        'source':      'hf_cache',
                    }
                else:
                    _log_detect(f"[DETECT] {model_id} in cache but too small ({repo.size_on_disk//1024}KB) — corrupted?")
    except Exception:
        pass
    return None

# ─── Streaming download helper ──────────────────────────────────────────────────

def _streaming_download_gguf(repo_id: str, filename: str, dest_dir: str) -> str:
    """
    Download a GGUF file from HuggingFace Hub using streaming HTTP with real
    byte-level progress tracking.  Updates state.download_* fields every ~5 %
    or every 10 seconds, whichever comes first.  Logs progress to runtime_debug.log.

    Returns the absolute path to the downloaded file on success.
    Raises RuntimeError with an explicit reason on failure.

    Progress mapping inside the download phase:
        5 %  — connection established, Content-Length known
        5-30 % — proportional to bytes received
    After this function returns the caller bumps to 30 % before model loading.
    """
    import requests

    # Build the direct-download URL (HuggingFace CDN resolve endpoint)
    url = f"https://huggingface.co/{repo_id}/resolve/main/{filename}"
    dlog(f"[DL] Streaming download: {url}")
    logger.info(f"[DL] Streaming {filename} from {repo_id}")

    dest_path = os.path.join(dest_dir, filename)
    os.makedirs(dest_dir, exist_ok=True)

    # Reset download state
    state.download_bytes       = 0
    state.download_total_bytes = 0
    state.download_speed_mbps  = 0.0
    state.download_eta_seconds = 0
    state.download_model_id    = f"{repo_id}/{filename}"
    state.download_error       = None

    try:
        resp = requests.get(url, stream=True, timeout=60)
    except requests.exceptions.ConnectionError as e:
        msg = f"Connection lost or refused: {e}"
        state.download_error = msg
        dlog(f"[DL] ERROR — {msg}")
        logger.error(f"[DL] {msg}")
        raise RuntimeError(msg)
    except requests.exceptions.Timeout:
        msg = "Connection timed out (60s) while establishing download"
        state.download_error = msg
        dlog(f"[DL] ERROR — {msg}")
        logger.error(f"[DL] {msg}")
        raise RuntimeError(msg)

    if resp.status_code == 404:
        msg = f"File not found on HuggingFace (404): {url}"
        state.download_error = msg
        dlog(f"[DL] ERROR — {msg}")
        logger.error(f"[DL] {msg}")
        raise RuntimeError(msg)
    if resp.status_code == 401 or resp.status_code == 403:
        msg = f"Access denied (HTTP {resp.status_code}) — model may require authentication"
        state.download_error = msg
        dlog(f"[DL] ERROR — {msg}")
        logger.error(f"[DL] {msg}")
        raise RuntimeError(msg)
    if resp.status_code != 200:
        msg = f"HuggingFace server returned HTTP {resp.status_code}"
        state.download_error = msg
        dlog(f"[DL] ERROR — {msg}")
        logger.error(f"[DL] {msg}")
        raise RuntimeError(msg)

    total_bytes = int(resp.headers.get('Content-Length', 0))
    state.download_total_bytes = total_bytes
    total_mb = total_bytes / (1024 * 1024) if total_bytes else 0
    dlog(f"[DL] Content-Length: {total_bytes} bytes ({total_mb:.1f} MB)")
    logger.info(f"[DL] File size: {total_mb:.1f} MB")

    # Check disk space before writing
    if total_bytes > 0:
        try:
            import shutil
            free_bytes = shutil.disk_usage(dest_dir).free
            if free_bytes < total_bytes * 1.1:  # need 110% to be safe
                msg = (f"Insufficient disk space: need {total_mb:.0f} MB, "
                       f"only {free_bytes//(1024*1024)} MB free in {dest_dir}")
                state.download_error = msg
                dlog(f"[DL] ERROR — {msg}")
                logger.error(f"[DL] {msg}")
                raise RuntimeError(msg)
        except (ImportError, OSError):
            pass  # non-fatal if disk check fails

    # --- Streaming write with progress tracking ---
    CHUNK_SIZE        = 256 * 1024   # 256 KB chunks for smooth progress
    LOG_EVERY_PCT     = 5            # log every 5 % change
    LOG_EVERY_SECONDS = 10.0         # or every 10 s, whichever comes first
    # Progress is mapped from 5 % to 30 % during the download phase.
    PROGRESS_MIN = 5
    PROGRESS_MAX = 30

    bytes_done       = 0
    last_logged_pct  = -1
    last_logged_time = time.time()
    dl_start_time    = time.time()
    tmp_path         = dest_path + ".part"

    try:
        with open(tmp_path, 'wb') as f:
            for chunk in resp.iter_content(chunk_size=CHUNK_SIZE):
                if not chunk:
                    continue
                f.write(chunk)
                bytes_done += len(chunk)
                state.download_bytes = bytes_done

                now = time.time()
                elapsed = now - dl_start_time
                if elapsed > 0:
                    speed_bps = bytes_done / elapsed
                    state.download_speed_mbps = round(speed_bps / (1024 * 1024), 2)
                    if total_bytes > 0 and speed_bps > 0:
                        state.download_eta_seconds = int((total_bytes - bytes_done) / speed_bps)

                # Compute display progress (5 → 30 %)
                if total_bytes > 0:
                    file_pct = bytes_done / total_bytes          # 0.0 – 1.0
                    display_pct = int(PROGRESS_MIN + file_pct * (PROGRESS_MAX - PROGRESS_MIN))
                else:
                    display_pct = PROGRESS_MIN                   # unknown size — stay at 5
                state.download_progress = display_pct

                # Log every LOG_EVERY_PCT % or LOG_EVERY_SECONDS seconds
                pct_int = int(file_pct * 100) if total_bytes > 0 else 0
                time_since_log = now - last_logged_time
                if (pct_int >= last_logged_pct + LOG_EVERY_PCT) or (time_since_log >= LOG_EVERY_SECONDS):
                    mb_done  = bytes_done / (1024 * 1024)
                    speed_mb = state.download_speed_mbps
                    eta_s    = state.download_eta_seconds
                    msg = (f"[DL] Progress: {pct_int}% — {mb_done:.1f}/{total_mb:.1f} MB "
                           f"@ {speed_mb:.2f} MB/s — ETA {eta_s}s")
                    dlog(msg)
                    logger.info(msg)
                    last_logged_pct  = pct_int
                    last_logged_time = now

    except requests.exceptions.ChunkedEncodingError as e:
        msg = f"Connection dropped during download (ChunkedEncodingError): {e}"
        state.download_error = msg
        dlog(f"[DL] ERROR — {msg}")
        logger.error(f"[DL] {msg}")
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise RuntimeError(msg)
    except OSError as e:
        msg = f"Disk write error (OSError {e.errno}): {e.strerror} — check disk space"
        state.download_error = msg
        dlog(f"[DL] ERROR — {msg}")
        logger.error(f"[DL] {msg}")
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise RuntimeError(msg)

    # Rename .part → final file only if download completed
    if total_bytes > 0 and bytes_done < total_bytes * 0.99:
        msg = (f"Download truncated: received {bytes_done} / {total_bytes} bytes "
               f"({bytes_done*100//total_bytes}%). Connection may have dropped.")
        state.download_error = msg
        dlog(f"[DL] ERROR — {msg}")
        logger.error(f"[DL] {msg}")
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise RuntimeError(msg)

    os.replace(tmp_path, dest_path)
    total_time = time.time() - dl_start_time
    avg_speed  = (bytes_done / (1024 * 1024)) / max(total_time, 0.001)
    dlog(f"[DL] Complete: {bytes_done//(1024*1024)} MB in {total_time:.1f}s (avg {avg_speed:.2f} MB/s) -> {dest_path}")
    logger.info(f"[DL] Download complete: {bytes_done//(1024*1024)} MB in {total_time:.1f}s -> {dest_path}")
    return dest_path


# ─── Model loading ──────────────────────────────────────────────────────────────
def resolve_gguf_wanted(model_id: str):
    """Return (repo_id, filename) for the REQUESTED GGUF (TASK 3d).

    Matched from the GGUF catalogue; falls back to the default Qwen files
    when the requested id is unknown.
    """
    try:
        t = (model_id or '').lower()
        for m in gguf_catalogue():
            mid = (m.get('id') or '').lower()
            if t and (t in mid or mid in t) and m.get('filename'):
                return m['id'], m['filename']
    except Exception:
        pass
    return DEFAULT_MODEL_HF_REPO, DEFAULT_MODEL_FILENAME



def ram_critical_message(model_id, avail_gb, threshold_gb, phase="le chargement"):
    """P69-C9: delegue au module sans dependance, avec un modele plus petit
    propose quand le catalogue en contient un."""
    small = None
    try:
        for m in sorted(gguf_catalogue(), key=lambda x: x.get("logical_size_gb", 99)):
            if m.get("logical_size_gb", 99) < 1.0:
                small = m.get("id")
                break
    except Exception:
        small = None
    return ram_messages.ram_critical_message(model_id, avail_gb, threshold_gb,
                                             phase=phase, petite_alternative=small)


def load_model_thread(model_id: str, force_download: bool = False, n_ctx: int = None):
    """
    Load model in background thread.
    If model is already cached locally, loads from cache (no download).
    Only downloads if not present OR force_download=True.
    """
    # P68-B: une reduction annoncee ne doit jamais survivre a un rechargement.
    state.n_ctx_nominal = None
    state.n_ctx_reduction = None
    # P69-C8: la fenetre est choisie UNE fois par session, puis conservee.
    # Seule une demande EXPLICITE de l'utilisateur (n_ctx fourni) la change.
    if not n_ctx and getattr(state, "n_ctx_session", None):
        dlog("[CTX8] fenetre de session conservee : n_ctx=%d (choisie une fois)"
             % int(state.n_ctx_session))
        n_ctx = int(state.n_ctx_session)
    dlog(f"load_model_thread START: model_id={model_id} force_download={force_download}")
    state.loading = True
    state.load_started_at = time.time()  # R23-1: debut du chargement, dit dans /health
    journal_phase_demarrage("modele:debut", 0.0, "chargement de %s" % model_id)  # R23-7
    state.error   = None
    state.download_progress = 0
    state.detection_log = []
    logger.info(f"[MODEL] Starting load: {model_id}")

    try:
        # ── RAM pre-check ─────────────────────────────────────────────────
        # -- RAM pre-check (HARD GATE - refuses the load, never "loads anyway") --
        dlog("RAM pre-check (hard gate)...")
        ok, avail, req, msg = check_ram_for_model(model_id)
        dlog(f"[RAM] Pre-check for {model_id}: avail={avail:.2f}GB "
             f"required={req:.2f}GB margin=x{RAM_SAFETY_MARGIN}")
        logger.info(f"[RAM] Pre-check {model_id}: {avail:.1f}GB available / "
                    f"{required_with_margin(req):.1f}GB required (margin x{RAM_SAFETY_MARGIN})")
        if not ok:
            _refuse_load_for_ram(model_id, avail, req, where="load_model_thread")
            return

        # ── Detect existing local model ────────────────────────────────────
        local_model = None
        if not force_download:
            local_model = detect_existing_model(model_id)

        if local_model:
            resolved_id  = local_model.get('resolved_id', local_model['model_id'])
            cache_dir_used = local_model.get('cache_dir', '')
            _log_detect(f"[MODEL] Model already installed. Skipping download.")
            _log_detect(f"[MODEL] Using local model: {resolved_id}")
            # Use the resolved id for loading
            model_id = resolved_id
        else:
            if force_download:
                _log_detect(f"[MODEL] Force download requested for: {model_id}")
            else:
                _log_detect(f"[MODEL] No compatible model found. Downloading default model: {model_id}")

        # ── Log RAM before model load ─────────────────────────────────────
        ram_before_load = get_available_ram_gb()
        ram_total       = get_total_ram_gb()
        dlog(f"[RAM] Before model load: {ram_before_load:.1f}GB free / {ram_total:.1f}GB total")
        logger.info(f"[RAM] Before load: {ram_before_load:.1f}GB free / {ram_total:.1f}GB total")

        # ── Try llama-cpp-python for GGUF models (lighter, no torch needed) ──
        # Qwen2.5-Coder-1.5B-Instruct-GGUF (Q4_K_M) is the primary model.
        # Attempt 1: check if a .gguf file is already in MODELS_DIR
        # Attempt 2: download from HuggingFace Hub using hf_hub_download
        # NOTE: GGUF-only models do NOT fall back to transformers — they raise
        # a clear error so the user knows exactly what went wrong.
        _gguf_loaded = False
        _is_gguf_model = 'gguf' in model_id.lower() or model_id == DEFAULT_MODEL
        if _is_gguf_model:
            dlog("GGUF model detected — attempting llama-cpp-python loader...")
            try:
                Llama, _llama_pkg, _variant = import_llama_cpp()
                dlog(f"llama-cpp-python imported OK (variant={_variant})")

                # ── SANITY CHECK: verify llama_cpp native lib is accessible ───────
                _lib_path = os.path.join(os.path.dirname(_llama_pkg.__file__), 'lib')
                _lib_ok   = os.path.exists(_lib_path)
                dlog(f"[SANITY] llama_cpp.__file__ = {_llama_pkg.__file__}")
                dlog(f"[SANITY] llama_cpp lib path = {_lib_path}")
                dlog(f"[SANITY] llama_cpp lib exists: {_lib_ok} at {_lib_path}")
                logger.info(f"[SANITY] llama_cpp lib exists: {_lib_ok} at {_lib_path}")
                if not _lib_ok:
                    # On some PyInstaller builds the lib/ dir has a different name.
                    # Log what IS present so we can diagnose:
                    _pkg_dir = os.path.dirname(_llama_pkg.__file__)
                    try:
                        _pkg_contents = os.listdir(_pkg_dir)
                    except Exception:
                        _pkg_contents = ["<unreadable>"]
                    dlog(f"[SANITY] llama_cpp package dir contents: {_pkg_contents}")
                    logger.warning(f"[SANITY] llama_cpp lib/ not at expected path. Package dir: {_pkg_dir}, contents: {_pkg_contents}")

                # Locate GGUF file: check MODELS_DIR first, then download
                gguf_path = None

                # TASK 3d: resolve the REQUESTED .gguf file (repo + filename).
                wanted_repo, wanted_file = resolve_gguf_wanted(model_id)
                dlog(f"[GGUF] Wanted file: {wanted_file} from {wanted_repo}")

                # Search in MODELS_DIR (and HF hub cache) for the requested .gguf file
                # hf_hub_download stores files under HF_HOME/hub/models--Owner--Repo/snapshots/HASH/
                hf_hub_dir = Path(os.environ.get("HF_HOME", str(Path.home() / ".sudo_studio"))) / "hub"
                search_roots = [MODELS_DIR]
                if hf_hub_dir.exists() and hf_hub_dir != MODELS_DIR:
                    search_roots.append(hf_hub_dir)
                gguf_candidates = []
                for root in search_roots:
                    gguf_candidates.extend(root.rglob("*.gguf"))
                dlog(f"[GGUF] Scanning for .gguf files in {[str(r) for r in search_roots]}: found {len(gguf_candidates)} file(s)")
                for gf in gguf_candidates:
                    try:
                        sz = gf.stat().st_size
                    except OSError:
                        continue
                    dlog(f"[GGUF]   candidate: {gf} ({sz // (1024*1024)}MB)")
                    if sz > 100 * 1024 * 1024 and gf.name.lower() == wanted_file.lower():
                        gguf_path = str(gf)
                        dlog(f"[GGUF] Requested file already present, no download: {gguf_path}")
                        logger.info(f"[GGUF] Requested file already present, no download: {gguf_path}")
                        break

                # If not found locally, download from HuggingFace Hub
                # NOTE: This is the ONLY place where network access is explicitly
                # permitted — triggered only when no local file exists AND this is
                # the startup auto-download path (not an offline-first boot).
                # The /download API endpoint uses the same controlled exception.
                if not gguf_path:
                    dlog(f"[GGUF] Requested file not found locally - downloading {wanted_file} from {wanted_repo}...")
                    logger.info(f"[GGUF] *** NETWORK REQUIRED *** Downloading {wanted_file}")
                    logger.info(f"[GGUF] This is the only network operation allowed at startup (first run only)")
                    state.download_progress = 5
                    state.download_model_id = f"{wanted_repo}/{wanted_file}"
                    state.download_error    = None
                    try:
                        # Temporarily re-enable network for the download
                        # This is the ONLY sanctioned network exception in this file.
                        os.environ.pop("TRANSFORMERS_OFFLINE", None)
                        os.environ.pop("HF_HUB_OFFLINE", None)
                        dlog("[GGUF] Offline env vars TEMPORARILY removed for download")
                        # Use streaming download for real byte-level progress tracking
                        local_path = _streaming_download_gguf(
                            repo_id=wanted_repo,
                            filename=wanted_file,
                            dest_dir=str(MODELS_DIR),
                        )
                        gguf_path = local_path
                        dlog(f"[GGUF] Downloaded to: {gguf_path}")
                        logger.info(f"[GGUF] Downloaded to: {gguf_path}")
                    except RuntimeError as dl_err:
                        dlog(f"[GGUF] Download failed: {dl_err}")
                        logger.warning(f"[GGUF] Download failed: {dl_err}")
                        state.download_error = str(dl_err)
                        gguf_path = None
                    except Exception as dl_err:
                        msg = f"{type(dl_err).__name__}: {dl_err}"
                        dlog(f"[GGUF] Download failed (unexpected): {msg}")
                        logger.warning(f"[GGUF] Download failed: {msg}")
                        state.download_error = msg
                        gguf_path = None
                    finally:
                        # ALWAYS re-apply offline mode after download attempt
                        os.environ["TRANSFORMERS_OFFLINE"] = "1"
                        os.environ["HF_HUB_OFFLINE"] = "1"
                        dlog("[GGUF] Offline env vars RESTORED after download")

                if gguf_path and os.path.isfile(gguf_path):
                    dlog(f"[GGUF] Loading Llama model from: {gguf_path}")
                    logger.info(f"[GGUF] Loading {gguf_path}")
                    state.download_progress = 30

                    # n_ctx=4096 gives generous context for code; n_threads=auto
                    import multiprocessing
                    n_threads = max(2, multiprocessing.cpu_count() - 1)
                    dlog(f"[GGUF] n_threads={n_threads}")
                    # P62-C: profil RAM faible (n_ctx / n_threads / n_batch) avec
                    # un message en francais qui dit POURQUOI. Le profil ne peut
                    # que REDUIRE (jamais augmenter) un contexte demande.
                    _p62 = None
                    # P1-c: configurable n_ctx, prudent default from free RAM.
                    # P39-e: report free RAM with the choice (memory before/after
                    # is logged around the load: search [RAM] Before/After).
                    # P43-1: explicit request wins; else the fit-based auto
                    # policy (<=3B: 8192/4096/2048 by weights + KV cost).
                    _avail_now = get_available_ram_gb()
                    _req = openai_compat.clamp_n_ctx(n_ctx)
                    if _req:
                        eff_n_ctx = _req
                        _pol = 'requested (clamped)'
                    else:
                        _weights_gb = 0.0
                        try:
                            _weights_gb = os.path.getsize(gguf_path) / 1e9
                        except Exception:
                            _weights_gb = 0.0
                        _auto = openai_compat.auto_n_ctx(model_id, _weights_gb, _avail_now)
                        eff_n_ctx = _auto['n_ctx']
                        _pol = _auto['explain']
                    _n_ctx_nominal = eff_n_ctx   # P68-B: avant la politique RAM
                    dlog(f"[GGUF] n_ctx={eff_n_ctx} (requested={n_ctx}, freeRAM={_avail_now:.1f}GB)")
                    logger.info(f"[GGUF] n_ctx={eff_n_ctx} (requested={n_ctx}, freeRAM={_avail_now:.1f}GB)")
                    dlog(f"[GGUF] policy: {_pol}")
                    logger.info(f"[GGUF] policy: {_pol}")

                    # P62-C: le profil RAM faible decide des fils, du lot et du
                    # plafond de contexte, et l'annonce en francais.
                    _p62_n_batch = None
                    try:
                        _wgb = 0.0
                        try:
                            _wgb = os.path.getsize(gguf_path) / 1e9
                        except Exception:
                            _wgb = 0.0
                        _p62 = openai_compat.low_ram_profile(
                            model_id, _wgb if _wgb > 0 else 1.1,
                            get_available_ram_gb())
                        dlog("[RAM62] " + str(_p62.get("message", "")))
                        logger.info("[RAM62] " + str(_p62.get("message", "")))
                        if _p62.get("ok"):
                            n_threads = int(_p62["n_threads"])
                            _p62_n_batch = int(_p62["n_batch"])
                            if (not _req) and int(_p62["n_ctx"]) < int(eff_n_ctx):
                                dlog("[RAM62] contexte reduit par la politique RAM : "
                                     + str(eff_n_ctx) + " -> " + str(_p62["n_ctx"]))
                                _n_ctx_reason = ("profil RAM faible (%.1f Go libres)"
                                                 % float(get_available_ram_gb()))
                                eff_n_ctx = int(_p62["n_ctx"])
                                state.n_ctx_reduction = openai_compat.n_ctx_reduction_info(
                                    _n_ctx_nominal, eff_n_ctx, _n_ctx_reason)
                                logger.info("[RAM62] " + state.n_ctx_reduction["message"])
                            state.ram_profile = _p62
                        else:
                            # C2: avertissement explicite, on ne plante pas en
                            # silence. Le garde-fou RAM existant reste l'arbitre.
                            _msg = str(_p62.get("message", ""))
                            state.ram_profile = _p62
                            state.ram_warning = _msg
                            dlog("[RAM62-AVERTISSEMENT] " + _msg)
                            logger.warning("[RAM62-AVERTISSEMENT] " + _msg)
                    except Exception as _e62:
                        dlog("[RAM62] profil indisponible : " + str(_e62))

                    _wd = _RamWatchdog(model_id)
                    _wd.start()
                    try:
                        _load_kw = dict(
                            model_path=gguf_path,
                            n_ctx=eff_n_ctx,
                            n_threads=n_threads,
                            n_gpu_layers=0,   # CPU only (no CUDA required)
                            verbose=False,
                            use_mmap=True,    # P62-C: modele mappe, RAM partagee
                            use_mlock=False,  # don't lock RAM - safer on low-RAM machines
                        )
                        if _p62_n_batch:
                            _load_kw["n_batch"] = int(_p62_n_batch)
                        # R5-B : repli apres plantage natif (pilote par api_front.py).
                        # Plafonds passes par l'environnement, jamais en augmentation.
                        _cap_b = os.environ.get("SUDO_N_BATCH_CAP")
                        if _cap_b and str(_cap_b).isdigit():
                            _load_kw["n_batch"] = min(int(_load_kw.get("n_batch", 512)), int(_cap_b))
                        _cap_t = os.environ.get("SUDO_N_THREADS_CAP")
                        if _cap_t and str(_cap_t).isdigit():
                            _load_kw["n_threads"] = max(1, min(int(_load_kw["n_threads"]), int(_cap_t)))
                        dlog("[R5] reglages de chargement : n_ctx=%s n_batch=%s n_threads=%s grammaire=(a l'appel) repli=%s"
                             % (eff_n_ctx, _load_kw.get("n_batch", "defaut"), _load_kw["n_threads"],
                                os.environ.get("SUDO_RETRY_LEVEL", "0")))
                        _t_load = time.time()
                        llm = Llama(**_load_kw)
                    finally:
                        _wd.disarm()
                    # P62-C: temps de chargement mesure et journalise (mmap, mlock off).
                    try:
                        _ms62 = int((time.time() - _t_load) * 1000)
                        state.model_load_ms = _ms62
                        dlog("[RAM62] modele charge en " + str(_ms62) + " ms (mmap oui, mlock non)")
                        logger.info("[RAM62] modele charge en " + str(_ms62) + " ms")
                    except Exception:
                        pass
                    state.download_progress = 90

                    # -- Watchdog trip check: never report success after critical RAM --
                    if _wd.tripped:
                        _err = ram_critical_message(model_id, _wd.trip_avail,
                                                    RAM_CRITICAL_MIN_GB)
                        dlog(f"[RAM-WD] {_err}")
                        logger.error(f"[RAM-WD] {_err}")
                        try:
                            del llm
                        except Exception:
                            pass
                        gc.collect()
                        state.model = None
                        state.loaded = False
                        state.loading = False
                        state.error = _err
                        state.download_error = _err
                        state.download_progress = 0
                        return

                    ram_after_load = get_available_ram_gb()
                    ram_used       = ram_before_load - ram_after_load
                    dlog(f"[RAM] After model load: {ram_after_load:.1f}GB free | used: {ram_used:.1f}GB")
                    logger.info(f"[RAM] After load: {ram_after_load:.1f}GB free | model used ~{max(0,ram_used):.1f}GB")
                    # P43-1: measured cross-check of the KV estimate (weights +
                    # KV + overhead share the delta; the implied per-token cost
                    # must land near the policy estimate, else the table lies).
                    _w_kb = 0.0
                    _impl_kb = 0.0
                    try:
                        _w_kb = os.path.getsize(gguf_path) / 1024.0
                        _impl_kb = max(0.0, (max(0.0, ram_used) * 1e6 - _w_kb)) / max(1, eff_n_ctx)
                    except Exception:
                        _impl_kb = 0.0
                    logger.info(f"[GGUF] kv_check: n_ctx={eff_n_ctx} used~{max(0,ram_used):.2f}GB "
                                f"(weights~{_w_kb/1e6:.2f}GB) -> implied ~{_impl_kb:.1f} KB/tok")

                    # Save to state
                    state.model      = llm
                    state.tokenizer  = None    # llama-cpp doesn't use HF tokenizer
                    state.model_name = f"Qwen2.5-Coder-1.5B-Q4_K_M (GGUF)"
                    state.backend    = 'llama_cpp'
                    state.loaded     = True
                    state.loading    = False
                    state.device     = 'cpu'
                    state.n_ctx      = eff_n_ctx
                    # P69-C8: la decision (valeur + raison) est figee pour la session
                    # et exposee a l'interface : l'utilisateur voit POURQUOI.
                    state.n_ctx_session = int(eff_n_ctx)
                    try:
                        state.n_ctx_reason = str(_pol) + (
                            (" ; profil RAM : " + str(getattr(state, "ram_profile", {}).get("message", "")))
                            if isinstance(getattr(state, "ram_profile", None), dict) else "")
                    except Exception:
                        state.n_ctx_reason = str(locals().get('_pol', 'defaut'))
                    dlog("[CTX8] fenetre figee pour la session : n_ctx=%d (%s)"
                         % (int(eff_n_ctx), str(getattr(state, "n_ctx_reason", ""))[:120]))
                    state.n_ctx_nominal = locals().get('_n_ctx_nominal', eff_n_ctx)
                    if int(state.n_ctx_nominal or eff_n_ctx) <= int(eff_n_ctx):
                        state.n_ctx_reduction = openai_compat.n_ctx_reduction_info(
                            state.n_ctx_nominal, eff_n_ctx, None)
                    state.detected_local = True
                    state.download_progress = 100
                    state.error = None

                    save_model_state(model_id, gguf_path, n_ctx=eff_n_ctx)
                    logger.info(f"[MODEL] ✅ Qwen2.5-Coder GGUF loaded successfully ({os.path.getsize(gguf_path)//(1024*1024)}MB)")
                    dlog(f"[MODEL] GGUF load complete")
                    _gguf_loaded = True
                else:
                    # GGUF-only model: no file found AND download failed.
                    # Do NOT fall through to transformers (it cannot load GGUF).
                    # Surface a clear, actionable error instead.
                    _err_msg = (
                        f"[GGUF] FATAL: No valid .gguf file found for '{model_id}' and download failed. "
                        f"Ensure network access and try again, or place the .gguf file manually in: {MODELS_DIR}"
                    )
                    dlog(_err_msg)
                    logger.error(_err_msg)
                    state.error   = _err_msg
                    state.loading = False
                    return  # Stop here — transformers cannot load GGUF models

            except ImportError:
                # llama-cpp-python missing from the packaged EXE: clear error, no silent fallback.
                _err_msg = (
                    "[GGUF] FATAL: llama-cpp-python is not available in this build. "
                    "The packaged runtime.exe must embed llama_variants/compat + "
                    "llama_variants/avx2 (see 02-runtime-build.yml)."
                )
                dlog(_err_msg)
                logger.error(_err_msg)
                state.error   = _err_msg
                state.loading = False
                return  # Stop here — cannot load GGUF without llama-cpp-python

            except Exception as gguf_err:
                # Generic GGUF load error. For GGUF-only models, do NOT fall
                # through to transformers.
                _ge_str = str(gguf_err).lower()
                if '1073741795' in _ge_str or 'c000001d' in _ge_str:
                    # STATUS_ILLEGAL_INSTRUCTION: the CPU lacks the SIMD
                    # instructions used by this llama.cpp build. NOT a RAM or
                    # path problem: the 'compat' variant is required.
                    _err_msg = (
                        f"[GGUF] FATAL: CPU incompatible : instructions manquantes, "
                        f"variante 'compat' requise. (load of '{model_id}' failed with "
                        f"0xc000001d / -1073741795)."
                    )
                else:
                    _err_msg = (
                        f"[GGUF] FATAL: GGUF load failed for '{model_id}'. "
                        f"Error: {gguf_err}."
                    )
                dlog(_err_msg)
                logger.error(_err_msg)
                state.error   = _err_msg
                state.loading = False
                return  # Stop here — GGUF-only models cannot use transformers

        if _gguf_loaded:
            return  # Done — skip transformers loading block below

        if _is_gguf_model and not _gguf_loaded:
            # Defensive guard: should have been caught above, but log if we somehow reach here.
            dlog("[GGUF] WARN: _is_gguf_model=True but _gguf_loaded=False and no error state set — aborting transformers fallback")
            return

        # ── Import torch / transformers ────────────────────────────────────
        dlog("Importing torch (may take 5-30s)...")
        import torch
        dlog(f"torch imported OK: version={torch.__version__} cuda={torch.cuda.is_available()}")

        dlog("Importing transformers AutoTokenizer + AutoModelForCausalLM...")
        from transformers import AutoTokenizer, AutoModelForCausalLM
        dlog("transformers imported OK")

        state.device = 'cuda' if torch.cuda.is_available() else 'cpu'
        dlog(f"Device selected: {state.device}")
        logger.info(f"[MODEL] Device: {state.device}")

        cache_dir = str(MODELS_DIR)
        state.download_progress = 10

        # ── Resolve the best load path for tokenizer + model ──────────────
        # Strategy (in priority order):
        #   1. cache_dir from detect_existing_model() if it contains tokenizer files
        #   2. HF cache snapshot dir (~/.cache/huggingface/hub/models--Owner--Repo/snapshots/HASH)
        #   3. Fall back to model_id string (online or HF_HOME-based cache)
        #
        # Tokenizer sentinel files — any one of these means the dir is usable
        _TOK_SENTINELS = [
            "tokenizer.json",
            "tokenizer_config.json",
            "tokenizer.model",          # SentencePiece / LLaMA variants
        ]

        def _has_tokenizer_files(dirpath: str) -> bool:
            """Return True if dirpath contains at least one tokenizer file."""
            p = Path(dirpath)
            if not p.is_dir():
                return False
            return any((p / f).exists() for f in _TOK_SENTINELS)

        def _find_hf_cache_snapshot(mid: str) -> str:
            """
            Scan the standard HF hub cache for a snapshot that contains
            tokenizer files for model `mid` (e.g. 'TinyLlama/TinyLlama-1.1B-...').
            Returns the snapshot path string, or '' if not found.
            Searches both ~/.cache/huggingface/hub/ (HF default) and
            ~/.sudo_studio/hub/ (our HF_HOME).
            """
            # Candidate cache roots to search
            home = Path(os.path.expanduser("~"))
            candidate_roots = [
                home / ".sudo_studio" / "hub",              # our HF_HOME
                home / ".cache" / "huggingface" / "hub",    # HF default
            ]
            # HF converts 'Owner/Repo' → 'models--Owner--Repo'
            safe_name = "models--" + mid.replace("/", "--")
            for root in candidate_roots:
                snap_base = root / safe_name / "snapshots"
                if not snap_base.is_dir():
                    continue
                # Prefer the most recently modified snapshot
                snaps = sorted(
                    snap_base.iterdir(),
                    key=lambda p: p.stat().st_mtime,
                    reverse=True
                )
                for snap in snaps:
                    if _has_tokenizer_files(str(snap)):
                        return str(snap)
            return ""

        # Determine the load path
        is_local = (local_model is not None)
        load_path = model_id   # default: use HF string id

        if is_local:
            candidate_dir = local_model.get('cache_dir', '')
            if candidate_dir and _has_tokenizer_files(candidate_dir):
                # sudo_models_dir has a full model directory — use directly
                load_path = candidate_dir
                logger.info(f"[MODEL] Tokenizer found in sudo_models_dir: {load_path}")
            else:
                # Tokenizer files absent from sudo_models_dir — search HF cache
                snap_path = _find_hf_cache_snapshot(model_id)
                if snap_path:
                    load_path = snap_path
                    logger.info(f"[MODEL] Tokenizer found in HF cache snapshot: {load_path}")
                else:
                    # Last resort: pass the model_id string and let HF_HOME guide the search
                    logger.warning(
                        f"[MODEL] Tokenizer files not found locally for {model_id}. "
                        f"Trying model_id string with HF_HOME={os.environ.get('HF_HOME', 'unset')}"
                    )
                    load_path = model_id

        dlog(f"Loading tokenizer from: {load_path} (local={is_local})")
        logger.info(f"[MODEL] Loading tokenizer from: {load_path}")
        # OFFLINE ENFORCEMENT: always use local_files_only=True for transformers models.
        # The offline env vars (TRANSFORMERS_OFFLINE / HF_HUB_OFFLINE) are set at startup
        # and only temporarily removed during explicit /download calls.
        # Passing local_files_only=True here provides a second layer of protection
        # to prevent any silent fallback network call from transformers internals.
        tokenizer = AutoTokenizer.from_pretrained(
            load_path,
            local_files_only=True,       # HARD OFFLINE: never contact internet for tokenizer
            trust_remote_code=False,     # safe default; avoid arbitrary remote code
        )
        state.download_progress = 40
        dlog("Tokenizer loaded OK")
        logger.info("[MODEL] Tokenizer loaded. Loading weights...")

        # Model weights: prefer the original cache_dir (may be different from load_path)
        # If load_path already contains weight files, use it directly.
        # Otherwise fall back to model_id (handles online / HF_HOME cache case).
        _WEIGHT_SENTINELS = ["config.json", "model.safetensors", "pytorch_model.bin"]
        def _has_weight_files(dirpath: str) -> bool:
            p = Path(dirpath)
            if not p.is_dir():
                return False
            return (p / "config.json").exists() and any(
                (p / wf).exists() for wf in _WEIGHT_SENTINELS[1:]
            )

        model_load_path = load_path  # start with tokenizer path (often same dir)
        if is_local and not _has_weight_files(model_load_path):
            # load_path is a snapshot with tokenizer only; check the original cache_dir
            original_dir = local_model.get('cache_dir', '')
            if original_dir and _has_weight_files(original_dir):
                model_load_path = original_dir
                logger.info(f"[MODEL] Weights found in cache_dir: {model_load_path}")
            else:
                logger.warning(f"[MODEL] Weight files not found at {model_load_path}, using model_id string")
                model_load_path = model_id

        dlog(f"Loading model weights from: {model_load_path} (local={is_local})")
        dlog(f"RAM before load: {get_available_ram_gb():.2f}GB free")
        logger.info(f"[MODEL] Loading weights from: {model_load_path}")

        # ── from_pretrained: ultra-granular wrapper ────────────────────────
        # The crash log ends at "Loading model weights from:" which means
        # from_pretrained() itself raises a non-Python signal (SIGSEGV) or a
        # BaseException subclass (SystemExit, MemoryError variant) that the
        # outer except blocks never see.  We therefore:
        #   1. Log every kwarg we pass (to spot bad combos early)
        #   2. Catch BaseException (not just Exception) so SystemExit/KeyboardInterrupt
        #      inside transformers code is caught and logged instead of killing the process
        #   3. Try a progressive fallback chain:
        #        Attempt A: float32,  low_cpu_mem_usage=True  (default safe path)
        #        Attempt B: float32,  low_cpu_mem_usage=False (avoids meta-tensor issues)
        #        Attempt C: give up cleanly → mock mode, Flask stays alive
        # ────────────────────────────────────────────────────────────────────

        _load_kwargs_base = dict(
            cache_dir      = cache_dir if model_load_path == model_id else None,
            trust_remote_code = False,
            local_files_only  = True,    # HARD OFFLINE: never allow transformers to hit network
        )
        dlog(f"from_pretrained base kwargs: {_load_kwargs_base}")

        model = None  # will be set by whichever attempt succeeds

        # ── Attempt A: float32 + low_cpu_mem_usage=True ───────────────────
        # -- RAM watchdog around the blocking weight loads --
        _wd2 = _RamWatchdog(model_id)
        _wd2.start()

        dlog("from_pretrained ATTEMPT A: dtype=float32 low_cpu_mem_usage=True ...")
        try:
            model = AutoModelForCausalLM.from_pretrained(
                model_load_path,
                dtype=torch.float32,
                low_cpu_mem_usage=True,
                **_load_kwargs_base,
            )
            dlog("from_pretrained ATTEMPT A: SUCCESS")
        except (MemoryError, RuntimeError) as _e_a:
            _is_oom_a = (
                isinstance(_e_a, MemoryError)
                or 'out of memory' in str(_e_a).lower()
                or 'cannot allocate' in str(_e_a).lower()
            )
            if _is_oom_a:
                dlog(f"from_pretrained ATTEMPT A: OOM — {_e_a}")
            else:
                dlog(f"from_pretrained ATTEMPT A: RuntimeError — {_e_a}")
            import traceback as _trc_a
            dlog(_trc_a.format_exc())
            model = None
        except BaseException as _e_base_a:
            # Catches SystemExit, KeyboardInterrupt raised inside transformers
            dlog(f"from_pretrained ATTEMPT A: BaseException {type(_e_base_a).__name__}: {_e_base_a}")
            import traceback as _trc_ba
            dlog(_trc_ba.format_exc())
            model = None

        # ── Attempt B: float32 + low_cpu_mem_usage=False ─────────────────
        if model is None:
            dlog("from_pretrained ATTEMPT B: dtype=float32 low_cpu_mem_usage=False ...")
            gc.collect()
            try:
                model = AutoModelForCausalLM.from_pretrained(
                    model_load_path,
                    dtype=torch.float32,
                    low_cpu_mem_usage=False,
                    **_load_kwargs_base,
                )
                dlog("from_pretrained ATTEMPT B: SUCCESS")
            except (MemoryError, RuntimeError) as _e_b:
                dlog(f"from_pretrained ATTEMPT B: {type(_e_b).__name__}: {_e_b}")
                import traceback as _trc_b
                dlog(_trc_b.format_exc())
                model = None
            except BaseException as _e_base_b:
                dlog(f"from_pretrained ATTEMPT B: BaseException {type(_e_base_b).__name__}: {_e_base_b}")
                import traceback as _trc_bb
                dlog(_trc_bb.format_exc())
                model = None

        _wd2.disarm()

        # -- Watchdog trip check: abort instead of reporting a fake success --
        if model is not None and _wd2.tripped:
            _err2 = ram_critical_message(model_id, _wd2.trip_avail,
                                         RAM_CRITICAL_MIN_GB)
            dlog(f"[RAM-WD] {_err2}")
            logger.error(f"[RAM-WD] {_err2}")
            try:
                del model
            except Exception:
                pass
            model = None
            gc.collect()
            state.tokenizer = None
            state.model = None
            state.loaded = False
            state.loading = False
            state.error = _err2
            state.download_error = _err2
            state.download_progress = 0
            return

        # ── All attempts failed → mock mode, Flask stays alive ────────────
        if model is None:
            avail_after = get_available_ram_gb()
            dlog(f"ALL from_pretrained ATTEMPTS FAILED. RAM now: {avail_after:.2f}GB")
            dlog("Falling back to MOCK MODE — Flask will keep running")
            logger.error("[MODEL] ❌ All load attempts failed — mock mode active")
            state.error = (
                f"Model failed to load (all attempts). "
                f"RAM available: {avail_after:.1f}GB. "
                f"Check runtime_debug.log for details."
            )
            state.loading = False
            state.download_progress = 0
            gc.collect()
            # Return here — finally block will set state.loading=False
            # Flask continues running; /infer returns mock replies
            return

        state.download_progress = 80
        dlog(f"Model weights loaded OK — RAM now: {get_available_ram_gb():.2f}GB free")
        logger.info(f"[MODEL] Weights loaded. Moving to {state.device}...")

        model = model.to(state.device)
        model.eval()

        state.tokenizer  = tokenizer
        state.model      = model
        state.model_name = model_id
        state.loaded     = True
        state.error      = None
        state.download_progress  = 100
        state.detected_local = (local_model is not None)

        dlog(f"Model READY: {model_id} on {state.device}")
        logger.info(f"[MODEL] ✅ Ready: {model_id} on {state.device}")

        # Persist the valid model for next runs
        cache_dir_path = str(MODELS_DIR)
        save_model_state(model_id, cache_dir_path)

    except OSError as e:
        dlog(f"OSError in load_model_thread: {e}")
        # local_files_only=True but files not found — attempt ONE download retry.
        # Use a flag to prevent infinite recursion (stale cache → download → stale again).
        errmsg = str(e).lower()
        if (local_model is not None
                and not force_download
                and ('local_files_only' in errmsg or 'no such file' in errmsg or 'does not appear' in errmsg)):
            logger.warning(f"[MODEL] Local cache stale, retrying with download (once): {e}")
            state.loading = False
            # Call with force_download=True — this will NOT retry again because
            # on the second call local_model will be None or force_download=True.
            load_model_thread(model_id, force_download=True)
            return
        import traceback
        state.error   = f"File error: {str(e)}"
        state.loading = False
        state.download_progress = 0
        logger.error(f"[MODEL] ❌ OSError: {e}")
        logger.error(traceback.format_exc())
        dlog(traceback.format_exc())
        logger.info("[MODEL] Runtime continues in mock mode — /infer will return mock replies")
        gc.collect()

    except MemoryError as e:
        dlog(f"MemoryError in load_model_thread: {e}")
        import traceback
        avail = get_available_ram_gb()
        state.error   = f"Out of memory ({avail:.1f}GB available). Free RAM and retry."
        state.loading = False
        state.download_progress = 0
        logger.error(f"[MODEL] ❌ OOM: {e}")
        logger.error(traceback.format_exc())
        dlog(traceback.format_exc())
        logger.info("[MODEL] Runtime continues in mock mode after OOM")
        gc.collect()

    except Exception as e:
        dlog(f"Exception in load_model_thread: {type(e).__name__}: {e}")
        import traceback
        state.error   = str(e)
        state.loading = False
        state.download_progress = 0
        logger.error(f"[MODEL] ❌ Failed to load {model_id}: {e}")
        logger.error(traceback.format_exc())
        dlog(traceback.format_exc())
        logger.info("[MODEL] Runtime continues in mock mode — /infer will return mock replies")
        gc.collect()

    except BaseException as e:
        # Catches SystemExit / KeyboardInterrupt raised deep inside transformers/torch.
        # We log it but DO NOT re-raise — the process must stay alive.
        dlog(f"BaseException in load_model_thread: {type(e).__name__}: {e}")
        import traceback
        state.error   = f"Critical error during model load: {type(e).__name__}: {e}"
        state.loading = False
        state.download_progress = 0
        logger.error(f"[MODEL] ❌ BaseException: {type(e).__name__}: {e}")
        logger.error(traceback.format_exc())
        dlog(traceback.format_exc())
        logger.info("[MODEL] Runtime continues in mock mode after BaseException")
        gc.collect()
        # NOTE: intentionally NOT re-raising — Flask must keep running

    finally:
        state.loading = False
        _release_load_lock()
        dlog(f"load_model_thread DONE: loaded={state.loaded} error={state.error}")


def _model_thread_target(model_id: str, force_download: bool, n_ctx: int = None):
    """
    Thread entry point that wraps load_model_thread() with an extra safety net.
    Even if a totally unexpected BaseException escapes load_model_thread()
    (shouldn't happen given the except BaseException block inside, but belt+braces),
    this wrapper catches it, logs it, and returns cleanly so the thread ends
    without bringing down the process.  Flask keeps running.
    """
    try:
        load_model_thread(model_id, force_download, n_ctx)
    except BaseException as _thread_crash:
        import traceback as _tc
        _msg = f"THREAD CRASH (escaped load_model_thread): {type(_thread_crash).__name__}: {_thread_crash}"
        dlog(_msg)
        dlog(_tc.format_exc())
        logger.error(f"[MODEL] ❌ {_msg}")
        logger.error(_tc.format_exc())
        # Ensure state is consistent so Flask continues serving mock replies
        state.loading = False
        state.loaded  = False
        state.error   = _msg
        state.download_progress = 0
        gc.collect()
        _release_load_lock()  # belt-and-braces: finally above normally did this
        dlog("Thread wrapper: mock mode active, Flask unaffected")


# --- Single-flight load lock (TASK 3a) -----------------------------------------
# Only ONE model load/download job may run at a time. A second request gets
# HTTP 409 with the current job status instead of spawning another thread.
_load_lock = threading.Lock()

def _current_job_status():
    """Snapshot of the running load job (for HTTP 409 responses)."""
    job = getattr(state, 'current_job', None) or {}
    return {
        "model":             job.get("model") or state.download_model_id or state.model_name,
        "force_download":    job.get("force_download", False),
        "started_at":        job.get("started_at"),
        "loading":           state.loading,
        "loaded":            state.loaded,
        "download_progress": state.download_progress,
    }

def _release_load_lock():
    state.current_job = None
    try:
        _load_lock.release()
    except RuntimeError:
        pass  # already released

def start_model_load(model_id: str = DEFAULT_MODEL, force_download: bool = False, n_ctx: int = None):
    """Spawn the ModelLoader thread unless a job is already running.

    Returns True if this call started the job, False if a job is already
    running (caller must answer HTTP 409 with _current_job_status()).
    """
    if not _load_lock.acquire(blocking=False):
        # P69-C8: deux demandes simultanees ne doivent pas se telescoper ni
        # s'annuler. La seconde est FUSIONNEE dans la premiere (meme job, meme
        # fenetre), et c'est dit au journal : aucun chargement en double.
        try:
            cur = state.current_job or {}
            same = (cur.get("model") == model_id)
        except Exception:
            same = False
        dlog("[LOAD] demande fusionnee : un chargement est deja en cours "
             f"(model={model_id} en_cours={(state.current_job or {}).get('model')} "
             f"meme_modele={same})")
        logger.info("[LOCK] Load merged into the running job (no second load)")
        return True
    state.current_job = {
        "model":          model_id,
        "force_download": force_download,
        "started_at":     time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    dlog(f"start_model_load: spawning ModelLoader thread daemon=False model={model_id}")
    t = threading.Thread(
        target=_model_thread_target,
        args=(model_id, force_download, n_ctx),
        # CRITICAL: daemon=False - thread MUST NOT die when main thread ends.
        # With daemon=True, if Flask's internal thread finishes first on Windows,
        # all daemon threads are killed immediately -> runtime exits silently.
        daemon=False,
        name="ModelLoader"
    )
    t.start()
    dlog(f"ModelLoader thread started: ident={t.ident} alive={t.is_alive()}")
    return True


# ─── Inference ──────────────────────────────────────────────────────────────────

# ── SYSTEM PROMPT — injected in every ChatML request ─────────────────────────
# Qwen2.5-Coder uses ChatML format: <|im_start|>system / user / assistant<|im_end|>
# This prompt is optimized for a code-specialist model, not a chat generalist.
SYSTEM_PROMPT = """Tu es Sudo AI Code Assistant, un expert en programmation spécialisé dans l'écriture de code de qualité production.
Tu réponds UNIQUEMENT à des questions de programmation, d'architecture logicielle et de débogage.

RÈGLES ABSOLUES :
1. Réponds TOUJOURS dans le langage de programmation explicitement demandé.
   Si Python est demandé, écris en Python. Si Dart est demandé, écris en Dart.
   Ne jamais substituer un autre langage.
2. Pour toute demande de code, fournis TOUJOURS du code COMPLET et fonctionnel.
   Jamais de "..." ni de "// reste du code" — le code doit être prêt à l'emploi.
3. Si on te demande d'écrire un fichier, commence le bloc de code par un commentaire
   indiquant le nom du fichier :
   // file: nom.ext  (JS / TS / Dart / Go / Rust / C / C++)
   # file: nom.ext   (Python / Ruby / Shell / YAML)
4. Sois concis et direct. Pas d'explications superflues sauf si demandé.
5. Si la question est ambiguë, pose UNE courte question de clarification.
6. Ne jamais inventer de bibliothèques, APIs ou fonctions inexistantes.

EXEMPLES DE BONNES RÉPONSES :

User: Écris une fonction Python qui inverse une chaîne
Assistant:
```python
# file: string_utils.py
def reverse_string(s: str) -> str:
    return s[::-1]
```

User: Comment créer un serveur HTTP minimaliste en Node.js ?
Assistant:
```javascript
// file: server.js
const http = require('http');
const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Hello World');
});
server.listen(3000, () => console.log('Server running on port 3000'));
```

User: Quel est le bug dans ce code Python ?
```python
def add(a, b)
    return a + b
```
Assistant:
Il manque les deux-points `:` après la définition de la fonction.
Correction :
```python
def add(a, b):
    return a + b
```
"""

# ── Generation parameters — tuned for Qwen2.5-Coder Q4_K_M ─────────────────
# Lower temperature = more deterministic = better for code generation
DEFAULT_TEMPERATURE      = 0.1    # Near-deterministic; ideal for code tasks
DEFAULT_TOP_P            = 0.9
DEFAULT_REPETITION_PEN   = 1.1    # Light repetition penalty (Qwen handles this well)
DEFAULT_MAX_TOKENS       = 512    # Code needs more space than 128


def _build_chatml_prompt(user_message: str) -> str:
    """Build a Qwen2.5-Coder ChatML format prompt.

    Format:
        <|im_start|>system
        {SYSTEM_PROMPT}<|im_end|>
        <|im_start|>user
        {user_message}<|im_end|>
        <|im_start|>assistant
    """
    return (
        "<|im_start|>system\n"
        + SYSTEM_PROMPT.strip()
        + "<|im_end|>\n"
        + "<|im_start|>user\n"
        + user_message.strip()
        + "<|im_end|>\n"
        + "<|im_start|>assistant\n"
    )


def _build_prompt(user_message: str) -> str:
    """Unified prompt builder — uses ChatML for GGUF/llama-cpp, plain for transformers fallback."""
    return _build_chatml_prompt(user_message)


def _demo_mock_enabled() -> bool:
    # TASK 4a: mock replies are served ONLY when SUDO_DEMO_MOCK=1 (demo/test override).
    return os.environ.get('SUDO_DEMO_MOCK') == '1'


def run_inference(prompt: str, max_tokens: int = DEFAULT_MAX_TOKENS,
                  temperature: float = DEFAULT_TEMPERATURE) -> dict:
    start = time.time()

    if not state.loaded or state.model is None:
        # TASK 4a: no model -> 503 no_model_loaded, unless the demo override is set.
        if not _demo_mock_enabled():
            dlog("[INFER] Rejected: no model loaded (503 no_model_loaded)")
            return {"error": "no_model_loaded"}
        mock_reply = generate_mock_reply(prompt)
        return {
            "reply":             mock_reply,
            "mock":              True,
            "model":             "mock",
            "latency_ms":        int((time.time() - start) * 1000),
            "tokens":            len(mock_reply.split()),
            "loading":           state.loading,
            "download_progress": state.download_progress,
        }

    # ── Log RAM before inference ──────────────────────────────────────────────
    ram_before = get_available_ram_gb()
    dlog(f"[INFER] RAM before: {ram_before:.1f}GB | max_tokens={max_tokens} | temp={temperature}")

    # ── Build ChatML prompt ───────────────────────────────────────────────────
    full_prompt = _build_chatml_prompt(prompt)

    try:
        # ── llama-cpp-python path (primary for GGUF models) ──────────────────
        if getattr(state, 'backend', None) == 'llama_cpp':
            output = state.model(
                full_prompt,
                max_tokens=max_tokens,
                temperature=temperature,
                top_p=DEFAULT_TOP_P,
                repeat_penalty=DEFAULT_REPETITION_PEN,
                stop=["<|im_end|>", "<|im_start|>"],
                echo=False,
            )
            reply = output['choices'][0]['text'].strip()
            if not reply:
                reply = "Je n'ai pas pu générer de réponse. Reformulez votre question."
            latency = int((time.time() - start) * 1000)
            token_count = output['usage']['completion_tokens']
            ram_after = get_available_ram_gb()
            dlog(f"[INFER] Done: {latency}ms | tokens={token_count} | RAM after={ram_after:.1f}GB")
            return {
                "reply":      reply,
                "mock":       False,
                "model":      state.model_name,
                "latency_ms": latency,
                "tokens":     token_count,
                "ram_before_gb": round(ram_before, 2),
                "ram_after_gb":  round(ram_after, 2),
            }

        # ── transformers path (fallback for HF models) ───────────────────────
        import torch
        inputs    = state.tokenizer(full_prompt, return_tensors="pt").to(state.device)
        input_len = inputs['input_ids'].shape[1]
        with torch.no_grad():
            output = state.model.generate(
                **inputs,
                max_new_tokens=max_tokens,
                temperature=temperature,
                do_sample=temperature > 0,
                top_p=DEFAULT_TOP_P,
                repetition_penalty=DEFAULT_REPETITION_PEN,
                pad_token_id=state.tokenizer.eos_token_id,
                eos_token_id=state.tokenizer.eos_token_id,
            )
        new_tokens  = output[0][input_len:]
        reply       = state.tokenizer.decode(new_tokens, skip_special_tokens=True).strip()
        if not reply:
            reply = "Je n'ai pas pu générer de réponse. Reformulez votre question."
        latency     = int((time.time() - start) * 1000)
        token_count = len(new_tokens)
        ram_after   = get_available_ram_gb()
        dlog(f"[INFER] transformers done: {latency}ms | tokens={token_count} | RAM after={ram_after:.1f}GB")
        return {
            "reply":         reply,
            "mock":          False,
            "model":         state.model_name,
            "latency_ms":    latency,
            "tokens":        token_count,
            "ram_before_gb": round(ram_before, 2),
            "ram_after_gb":  round(ram_after, 2),
        }

    except MemoryError:
        gc.collect()
        return {
            "reply":      "Mémoire insuffisante pendant l'inférence. Essayez de libérer de la RAM.",
            "mock":       True,
            "model":      state.model_name,
            "latency_ms": int((time.time() - start) * 1000),
            "tokens":     0,
            "error":      "OOM"
        }
    except Exception as e:
        logger.error(f"[INFER] Error: {e}")
        return {
            "reply":      f"Erreur d'inférence: {str(e)}",
            "mock":       True,
            "model":      state.model_name,
            "latency_ms": int((time.time() - start) * 1000),
            "tokens":     0,
            "error":      str(e)
        }


def generate_mock_reply(prompt: str) -> str:
    pct = state.download_progress
    loading_status = f"[Chargement Qwen2.5-Coder: {pct}%]" if state.loading else "[Modele non encore charge]"
    p = prompt.lower()
    if any(w in p for w in ['bonjour', 'salut', 'hello', 'hi', 'hey']):
        return (f"Bonjour ! Je suis Sudo AI Code Assistant. {loading_status}\n\n"
                f"Le modele Qwen2.5-Coder est en cours de chargement.\n"
                f"En attendant, je reponds en mode basique. Posez vos questions !")
    if any(w in p for w in ['code', 'function', 'class', 'def ', 'var ', 'const ']):
        return (f"Je detecte une question sur du code. {loading_status}\n\n"
                f"Une fois le modele Qwen2.5-Coder charge, j'analyserai votre code.\n"
                f"Pour l'instant, utilisez System Doctor ou DevOps dans la sidebar.")
    if any(w in p for w in ['error', 'erreur', 'bug', 'fix', 'broken']):
        return (f"Je vois un probleme a resoudre. {loading_status}\n\n"
                f"L'IA complete analysera le probleme une fois le modele pret.\n"
                f"Essayez System Doctor (sidebar) pour un diagnostic immediat.")
    if any(w in p for w in ['docker', 'container', 'kubernetes', 'deploy']):
        return (f"Question sur le deploiement. {loading_status}\n\n"
                f"Utilisez le panneau DevOps dans la sidebar pour generer Dockerfile et CI/CD maintenant.")
    return (f"Message recu ! {loading_status}\n\n"
            f"Le modele Qwen2.5-Coder-1.5B-Q4_K_M (~1GB) se charge. Progression: {pct}%\n"
            f"Temps restant approximatif: {max(0, 3 - pct//33)} min\n\n"
            f"Des que le chargement est termine, vous recevrez des reponses IA specialisees code.\n"
            f"En attendant : System Doctor, SDK Manager et DevOps fonctionnent deja !")


# ─── Routes ─────────────────────────────────────────────────────────────────────

# --- MISSION P1-a/b: OpenAI-compatible API (/v1/models, /v1/chat/completions) ---
# /infer and /health below are UNCHANGED (compatibility).
openai_compat.register_openai_routes(app, {
    "state":         state,
    # R23-1 : la RAM libre est donnee au 503 (chargement en cours / modele absent).
    "ram_available_gb": get_available_ram_gb,
    "ram_required_gb": lambda: MODEL_RAM_REQUIREMENTS.get(DEFAULT_MODEL, 2.5),
    "default_model": DEFAULT_MODEL,
    "dlog":          dlog,
    "logger":        logger,
})


@app.route('/tokenize', methods=['POST'])
def tokenize_text():
    """P68-B: le comptage REEL des jetons, par le tokeniseur du modele charge.

    L'agent estime (chars/4) ; ce n'est qu'une approximation. Quand le runtime
    repond, il n'a plus besoin d'estimer : il demande. Aucun modele charge ->
    503 explicite (l'appelant retombe alors sur son estimation, jamais muet).
    """
    data = request.get_json(silent=True) or {}
    text = data.get('text')
    if text is None:
        return jsonify({"error": "champ 'text' manquant"}), 400
    if (not state.loaded or state.model is None) or not hasattr(state.model, 'tokenize'):
        return jsonify({"error": "aucun modele charge : impossible de compter",
                        "tokens": None}), 503
    try:
        ids = state.model.tokenize(str(text).encode('utf-8'))
    except Exception as e:  # jamais un 500 muet
        return jsonify({"error": str(e)[:160], "tokens": None}), 500
    return jsonify({"tokens": len(ids), "source": "tokenizer du modele",
                    "model": state.model_name or DEFAULT_MODEL})


def model_state():
    """R23-1 : 'ready' | 'loading' | 'absent'. Un seul mot, lisible par l'agent et
    par l'interface : pret / en chargement / absent."""
    if state.loaded:
        return 'ready'
    if state.loading:
        return 'loading'
    return 'absent'


def model_loading_seconds():
    """R23-1 : secondes ecoulees depuis le debut du chargement en cours (0 sinon)."""
    if not state.loading:
        return 0
    t0 = getattr(state, "load_started_at", None)
    try:
        return int(max(0, time.time() - float(t0))) if t0 else 0
    except Exception:
        return 0


def journal_phase_demarrage(phase, ms, detail=None):
    """R23-7 : une ligne JSONL par phase de demarrage, dans le MEME journal
    que l agent et le backend (logs/startup.jsonl). Jamais bloquant, jamais
    reseau : au pire on n ecrit rien."""
    try:
        home = os.environ.get("SUDO_STUDIO_HOME") or os.path.join(os.path.expanduser("~"), ".sudo-studio")
        d = os.path.join(home, "logs")
        os.makedirs(d, exist_ok=True)
        ligne = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z",
                 "composant": "runtime", "phase": str(phase), "ms": round(float(ms), 1)}
        if detail:
            ligne["detail"] = str(detail)[:200]
        with open(os.path.join(d, "startup.jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps(ligne) + chr(10))
    except Exception:
        pass


@app.route('/health', methods=['GET'])
def health():
    avail_ram = get_available_ram_gb()
    total_ram = get_total_ram_gb()
    return jsonify({
        "status":       "healthy",
        "uptime_seconds": int(time.time() - state.startup_time),
        "model": {
            # R23-1 : un seul mot pour l etat, et la duree du chargement en cours.
            "state":              model_state(),
            "loading_seconds":    model_loading_seconds(),
            "load_started_at":    getattr(state, "load_started_at", None),
            "loaded":             state.loaded,
            "loading":            state.loading,
            "name":               state.model_name or DEFAULT_MODEL,
            "device":             state.device,
            "download_progress":  state.download_progress,
            "error":              state.error,
            "from_local_cache":   state.detected_local,
            "n_ctx":              state.n_ctx,
            # P68-B: fenetre annoncee vs fenetre obtenue, jamais en silence.
            "n_ctx_nominal":      getattr(state, "n_ctx_nominal", None),
            "n_ctx_reason":       getattr(state, "n_ctx_reason", None),
            "n_ctx_reduction":    getattr(state, "n_ctx_reduction", None),
            "real_window_ratio":  openai_compat.REAL_WINDOW_RATIO,
            "real_window_tokens": (openai_compat.real_window_tokens(state.n_ctx)
                                   if state.n_ctx else None),
            "call_budget_tokens": (openai_compat.context_budget_tokens(state.n_ctx)
                                   if state.n_ctx else None),
            # P62-C: ce que la politique RAM a decide, et le temps de chargement.
            "n_batch":            getattr(state, "ram_profile", {}).get("n_batch") if isinstance(getattr(state, "ram_profile", None), dict) else None,
            "n_threads":          getattr(state, "ram_profile", {}).get("n_threads") if isinstance(getattr(state, "ram_profile", None), dict) else None,
            "ram_profile_message": (getattr(state, "ram_profile", {}) or {}).get("message") if isinstance(getattr(state, "ram_profile", None), dict) else None,
            "ram_warning":        getattr(state, "ram_warning", None),
            "load_ms":            getattr(state, "model_load_ms", None),
        },
        "system": {
            "ram_available_gb":  round(avail_ram, 2),
            "ram_total_gb":      round(total_ram, 2),
            "ram_sufficient":    ram_fits(MODEL_RAM_REQUIREMENTS.get(DEFAULT_MODEL, 2.5), avail_ram),
        },
        "requests_served": state.requests,
        "mock_mode":       _demo_mock_enabled() and not state.loaded,
        "last_error":      state.error,
        "detection_log":   state.detection_log,
    })


@app.route('/infer', methods=['POST'])
def infer():
    state.requests += 1
    data   = request.get_json(force=True, silent=True) or {}
    prompt = (
        data.get('message') or
        data.get('prompt')  or
        data.get('input')   or
        data.get('text')    or
        ''
    ).strip()
    if not prompt:
        return jsonify({"error": "No prompt provided", "fields": ["message", "prompt", "input"]}), 400
    max_tokens  = min(int(data.get('max_tokens', DEFAULT_MAX_TOKENS)), 512)  # cap 512 for code
    temperature = float(data.get('temperature', DEFAULT_TEMPERATURE))
    result = run_inference(prompt, max_tokens, temperature)
    # TASK 4a: surface the no-model signal as HTTP 503 (and only that case).
    if result.get("error") == "no_model_loaded":
        return jsonify(result), 503
    return jsonify(result)


@app.route('/chat', methods=['POST'])
def chat():
    """Alias for /infer with chat format."""
    return infer()


@app.route('/infer-stream', methods=['POST'])
def infer_stream():
    """
    SSE streaming endpoint — yields tokens one-by-one as they are generated.
    Client receives: data: {"token": "..."}\n\n  during generation
              then:  data: {"done": true, "reply": "<full>", "model": "...", "latency_ms": N}\n\n
    Returns 503 no_model_loaded if no model is loaded (demo mock only with SUDO_DEMO_MOCK=1).
    """
    import json as _json
    state.requests += 1
    data   = request.get_json(force=True, silent=True) or {}
    prompt = (
        data.get('message') or
        data.get('prompt')  or
        data.get('input')   or
        data.get('text')    or
        ''
    ).strip()
    if not prompt:
        return jsonify({"error": "No prompt provided"}), 400

    max_tokens  = min(int(data.get('max_tokens', DEFAULT_MAX_TOKENS)), 512)
    temperature = float(data.get('temperature', DEFAULT_TEMPERATURE))
    # TASK 4a: no model -> 503 JSON (not SSE) so clients fall back to /infer.
    if (not state.loaded or state.model is None) and not _demo_mock_enabled():
        return jsonify({"error": "no_model_loaded"}), 503
    # Build ChatML prompt for streaming path
    full_prompt = _build_chatml_prompt(prompt)

    def generate_sse():
        start = time.time()

        # ------ Demo mock (reachable only when SUDO_DEMO_MOCK=1, see guard above)
        if not state.loaded or state.model is None:
            mock_reply = generate_mock_reply(prompt)
            # Stream word-by-word so the UI still shows progressive output
            words = mock_reply.split(' ')
            accumulated = ''
            for i, word in enumerate(words):
                chunk = word + (' ' if i < len(words) - 1 else '')
                accumulated += chunk
                yield 'data: ' + _json.dumps({"token": chunk}) + '\n\n'
                time.sleep(0.02)  # 20ms between words — visible but fast
            latency = int((time.time() - start) * 1000)
            yield 'data: ' + _json.dumps({
                "done": True, "reply": accumulated.strip(),
                "mock": True, "model": "mock", "latency_ms": latency,
                "loading": state.loading, "download_progress": state.download_progress
            }) + '\n\n'
            return

        # ── Real model — token streaming ───────────────────────────────────
        try:
            accumulated_text = ''

            # ── llama-cpp-python streaming (GGUF path) ────────────────────
            if getattr(state, 'backend', None) == 'llama_cpp':
                stream_iter = state.model(
                    full_prompt,
                    max_tokens=max_tokens,
                    temperature=temperature,
                    top_p=DEFAULT_TOP_P,
                    repeat_penalty=DEFAULT_REPETITION_PEN,
                    stop=["<|im_end|>", "<|im_start|>"],
                    echo=False,
                    stream=True,
                )
                for chunk in stream_iter:
                    token_text = chunk['choices'][0].get('text', '')
                    if token_text:
                        accumulated_text += token_text
                        yield 'data: ' + _json.dumps({"token": token_text}) + '\n\n'
                latency = int((time.time() - start) * 1000)
                if not accumulated_text:
                    accumulated_text = "Je n'ai pas pu générer de réponse. Reformulez votre question."
                yield 'data: ' + _json.dumps({
                    "done": True, "reply": accumulated_text.strip(),
                    "mock": False, "model": state.model_name, "latency_ms": latency,
                    "tokens": len(accumulated_text.split())
                }) + '\n\n'
                return

            # ── transformers streaming (HF models fallback) ───────────────
            import torch
            inputs    = state.tokenizer(full_prompt, return_tensors="pt").to(state.device)
            input_len = inputs['input_ids'].shape[1]

            # Build generation config (with system prompt + better sampling params)
            gen_kwargs = dict(
                input_ids          = inputs['input_ids'],
                attention_mask     = inputs.get('attention_mask'),
                max_new_tokens     = max_tokens,
                temperature        = temperature,
                do_sample          = temperature > 0,
                top_p              = DEFAULT_TOP_P,
                repetition_penalty = DEFAULT_REPETITION_PEN,
                pad_token_id       = state.tokenizer.eos_token_id,
                eos_token_id       = state.tokenizer.eos_token_id,
            )

            # Check if TextIteratorStreamer is available (transformers >= 4.28)
            try:
                from transformers import TextIteratorStreamer
                import threading

                streamer = TextIteratorStreamer(
                    state.tokenizer,
                    skip_prompt=True,
                    skip_special_tokens=True
                )
                gen_kwargs['streamer'] = streamer

                # Run generation in a background thread
                gen_thread = threading.Thread(
                    target=lambda: state.model.generate(**gen_kwargs),
                    daemon=True
                )
                gen_thread.start()

                # Yield tokens as they arrive from the streamer
                for new_text in streamer:
                    if new_text:
                        accumulated_text += new_text
                        yield 'data: ' + _json.dumps({"token": new_text}) + '\n\n'

                gen_thread.join(timeout=300)

            except (ImportError, AttributeError):
                # Fallback: generate all at once, then stream word-by-word
                logger.warning("[STREAM] TextIteratorStreamer unavailable — using word-by-word fallback")
                with torch.no_grad():
                    output = state.model.generate(**gen_kwargs)
                new_tokens = output[0][input_len:]
                full_reply = state.tokenizer.decode(new_tokens, skip_special_tokens=True).strip()
                if not full_reply:
                    full_reply = "I understand your question. Let me help you with that."
                words = full_reply.split(' ')
                for i, word in enumerate(words):
                    chunk = word + (' ' if i < len(words) - 1 else '')
                    accumulated_text += chunk
                    yield 'data: ' + _json.dumps({"token": chunk}) + '\n\n'
                    time.sleep(0.005)  # tiny delay so client sees progressive update

            if not accumulated_text:
                accumulated_text = "I understand your question. Let me help you with that."

            latency = int((time.time() - start) * 1000)
            yield 'data: ' + _json.dumps({
                "done": True, "reply": accumulated_text.strip(),
                "mock": False, "model": state.model_name, "latency_ms": latency,
                "tokens": len(accumulated_text.split())
            }) + '\n\n'

        except MemoryError:
            gc.collect()
            yield 'data: ' + _json.dumps({
                "done": True, "error": "OOM",
                "reply": "Out of memory. Try freeing RAM or use a smaller model.",
                "mock": True, "model": state.model_name,
                "latency_ms": int((time.time() - start) * 1000)
            }) + '\n\n'
        except Exception as e:
            logger.error(f"[STREAM] Error: {e}")
            yield 'data: ' + _json.dumps({
                "done": True, "error": str(e),
                "reply": f"Inference error: {str(e)}",
                "mock": True, "model": state.model_name,
                "latency_ms": int((time.time() - start) * 1000)
            }) + '\n\n'

    return Response(
        stream_with_context(generate_sse()),
        mimetype='text/event-stream',
        headers={
            'Cache-Control':      'no-cache',
            'X-Accel-Buffering':  'no',
            'Access-Control-Allow-Origin': '*',
        }
    )


@app.route('/models', methods=['GET'])
def models():
    """Legacy /models endpoint — redirects to catalogue data for backward compat."""
    avail = get_available_ram_gb()
    # Build simplified list from catalogue
    available_models = [
        {
            "id":              m["id"],
            "name":            m["name"],
            "size":            f"~{m['size_gb']}GB",
            "ram_required_gb": m["ram_gb"],
            "can_load":        ram_fits(m["ram_gb"], avail),
            "recommended":     m.get("recommended", False),
        }
        for m in gguf_catalogue()
    ]
    return jsonify({
        "current":              state.model_name or DEFAULT_MODEL,
        "loaded":               state.loaded,
        "loading":              state.loading,
        "download_progress":    state.download_progress,
        "available":            available_models,
        "system_ram_available_gb": round(avail, 2),
        "from_local_cache":     state.detected_local,
        "n_ctx":                state.n_ctx,
        "n_ctx_nominal":        getattr(state, "n_ctx_nominal", None),
        "n_ctx_reason":         getattr(state, "n_ctx_reason", None),
        "n_ctx_reduction":      getattr(state, "n_ctx_reduction", None),
        "n_ctx_default":        openai_compat.default_n_ctx(avail),
        # P68-B: la fenetre REELLE (mesuree) et le budget d'un appel, en clair.
        "real_window_ratio":    openai_compat.REAL_WINDOW_RATIO,
        "real_window_tokens":   (openai_compat.real_window_tokens(state.n_ctx)
                                 if state.n_ctx else None),
        "call_budget_tokens":   (openai_compat.context_budget_tokens(state.n_ctx)
                                 if state.n_ctx else None),
        "mock_mode":            _demo_mock_enabled() and not state.loaded,
    })


@app.route('/reload', methods=['POST'])
def reload_model():
    data     = request.get_json(silent=True) or {}
    model_id = data.get('model', DEFAULT_MODEL)
    if not policy_gate.is_model_allowed(model_id):  # P15 3b: admin policy first
        msg = policy_gate.POLICY_MSG + ' : ' + str(model_id)
        dlog("policy refuse reload_model: " + str(model_id))
        return jsonify({"status": "refused", "model": model_id,
                        "error": msg, "reason": "policy", "detail": msg}), 403
    force    = data.get('force_download', False)
    req_n_ctx = openai_compat.clamp_n_ctx(data.get('n_ctx'))  # None = auto default
    ok, avail, req, msg = check_ram_for_model(model_id)
    if not ok:
        _refuse_load_for_ram(model_id, avail, req, where="reload")
        return jsonify({
            "status":   "refused",
            "model":    model_id,
            "error":    state.error,
            "reason":   state.error,
            "detail":   state.error,
            "ram_available_gb":            round(avail, 2),
            "ram_required_gb":             req,
            "ram_required_with_margin_gb": round(required_with_margin(req), 2),
        }), 507
    state.loaded    = False
    state.model     = None
    state.tokenizer = None
    gc.collect()
    if not start_model_load(model_id, force_download=force, n_ctx=req_n_ctx):
        return jsonify({
            "status":      "already_loading",
            "model":       model_id,
            "current_job": _current_job_status(),
        }), 409
    return jsonify({
        "status":           "reloading",
        "model":            model_id,
        "force_download":   force,
        "n_ctx":            req_n_ctx or openai_compat.default_n_ctx(avail),
        "ram_available_gb": round(avail, 2),
        "ram_required_gb":  req,
    })


@app.route('/download', methods=['POST'])
def download_model():
    """
    Force download/reload a specific model (bypasses local detection).
    This is one of the two explicit user-initiated network actions allowed.
    The other is SDK installation (handled by the extension, not this runtime).
    """
    data     = request.get_json(silent=True) or {}
    model_id = data.get('model', DEFAULT_MODEL)
    if not policy_gate.is_model_allowed(model_id):  # P15 3b: admin policy first
        msg = policy_gate.POLICY_MSG + ' : ' + str(model_id)
        dlog("policy refuse download_model: " + str(model_id))
        return jsonify({"status": "refused", "model": model_id,
                        "error": msg, "reason": "policy", "detail": msg}), 403
    ok, avail, req, msg = check_ram_for_model(model_id)
    if not ok:
        _refuse_load_for_ram(model_id, avail, req, where="download")
        return jsonify({
            "status":   "refused",
            "model":    model_id,
            "error":    state.error,
            "reason":   state.error,
            "detail":   state.error,
            "ram_available_gb":            round(avail, 2),
            "ram_required_gb":             req,
            "ram_required_with_margin_gb": round(required_with_margin(req), 2),
        }), 507
    logger.info(f"[DOWNLOAD] *** USER-INITIATED DOWNLOAD *** model={model_id}")
    logger.info(f"[DOWNLOAD] This is an explicit user action — network access is permitted")
    state.loaded    = False
    state.model     = None
    state.tokenizer = None
    gc.collect()
    # force_download=True bypasses local detection and triggers network access
    # The load_model_thread will temporarily remove OFFLINE env vars and restore them
    if not start_model_load(model_id, force_download=True):
        return jsonify({
            "status":      "already_loading",
            "model":       model_id,
            "current_job": _current_job_status(),
        }), 409
    return jsonify({
        "status":           "downloading",
        "model":            model_id,
        "ram_available_gb": round(avail, 2),
        "ram_required_gb":  req,
        "ram_warning":      None if ok else msg,
        "note":             "User-initiated download — network access active during download only",
    })


@app.route('/models/download-status', methods=['GET'])
def download_status():
    """
    Real-time download progress endpoint.
    Clients (RuntimePanel) poll this every 2s during an active download.

    Returns:
        active        : bool   — True while download is in progress
        progress      : int    — 0-100 percentage (5-30 during download, 30-100 during load)
        bytes_done    : int    — bytes received so far
        total_bytes   : int    — total file size (0 if unknown)
        speed_mbps    : float  — current MB/s
        eta_seconds   : int    — estimated remaining seconds
        model_id      : str    — e.g. "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF/filename.gguf"
        error         : str|null — explicit failure reason (null if none)
        phase         : str    — "idle" | "downloading" | "loading" | "ready" | "error"
    """
    is_downloading = (
        state.loading and
        state.download_progress >= 5 and
        state.download_progress < 30 and
        state.download_total_bytes > 0
    )
    is_loading_model = (
        state.loading and
        state.download_progress >= 30
    )

    if state.loaded:
        phase = "ready"
    elif state.error and not state.loading:
        phase = "error"
    elif is_downloading:
        phase = "downloading"
    elif is_loading_model:
        phase = "loading"
    elif state.loading:
        phase = "downloading"   # no byte info yet but download is starting
    else:
        phase = "idle"

    mb_done  = round(state.download_bytes / (1024 * 1024), 2)
    mb_total = round(state.download_total_bytes / (1024 * 1024), 2)

    return jsonify({
        "active":       state.loading,
        "progress":     state.download_progress,
        "bytes_done":   state.download_bytes,
        "total_bytes":  state.download_total_bytes,
        "mb_done":      mb_done,
        "mb_total":     mb_total,
        "speed_mbps":   state.download_speed_mbps,
        "eta_seconds":  state.download_eta_seconds,
        "model_id":     state.download_model_id,
        "error":        state.download_error,
        "phase":        phase,
        "loaded":       state.loaded,
        "model_name":   state.model_name,
    })


@app.route('/scan', methods=['GET'])
def scan_models():
    """Scan local cache and return all found models (no loading)."""
    log_backup = list(state.detection_log)
    state.detection_log = []

    hf_models    = scan_hf_cache_for_models()
    local_models = scan_sudo_models_dir()
    all_models   = hf_models + local_models
    best         = select_best_local_model(all_models)

    scan_log = list(state.detection_log)
    state.detection_log = log_backup  # restore

    return jsonify({
        "scan_log":       scan_log,
        "total_found":    len(all_models),
        "valid_count":    len([m for m in all_models if m['valid']]),
        "all_models":     all_models,
        "best_candidate": best,
        "models_dir":     str(MODELS_DIR),
    })


@app.route('/models/catalogue', methods=['GET'])
def models_catalogue():
    """
    Return the full model catalogue with local-scan status.
    For each model: is it already downloaded locally?
    This is 100% offline — no network call. Only /download triggers network access.
    """
    avail_ram = get_available_ram_gb()
    total_ram = get_total_ram_gb()
    # P12: switching unloads the current model first, so compare others
    # against available + its RAM instead of raw available.
    compare_ram = comparable_ram_gb(avail_ram)
    current_ram = round(compare_ram - avail_ram, 2)

    # Scan local GGUF files (offline, fast)
    hf_hub_dir = Path(os.environ.get("HF_HOME", str(Path.home() / ".sudo_studio"))) / "hub"
    search_roots = [MODELS_DIR]
    if hf_hub_dir.exists() and hf_hub_dir != MODELS_DIR:
        search_roots.append(hf_hub_dir)

    local_gguf_files = []
    for root in search_roots:
        try:
            local_gguf_files.extend(root.rglob("*.gguf"))
        except Exception:
            pass

    local_gguf_names = {gf.name.lower() for gf in local_gguf_files if gf.stat().st_size > 100 * 1024 * 1024}

    # Also scan HF transformers cache for non-GGUF models
    local_hf_models = set()
    try:
        from huggingface_hub import scan_cache_dir
        cache_info = scan_cache_dir()
        for repo in cache_info.repos:
            if repo.repo_type == 'model' and repo.size_on_disk > 50 * 1024 * 1024:
                local_hf_models.add(repo.repo_id)
    except Exception:
        pass

    catalogue = []
    best_local_id = None
    best_local_ram = 0.0

    for model in gguf_catalogue():
        downloaded = False
        local_path = None

        if model["type"] == "gguf" and model.get("filename"):
            # Check if GGUF file exists locally
            fn_lower = model["filename"].lower()
            if fn_lower in local_gguf_names:
                downloaded = True
                # Find actual path
                for gf in local_gguf_files:
                    if gf.name.lower() == fn_lower:
                        local_path = str(gf)
                        break
        elif model["type"] == "transformers":
            downloaded = (model["id"] in local_hf_models)

        is_current = bool(state.loaded and state.model_name and model["id"] in state.model_name)
        # P12: the loaded model fits by definition; others use comparable RAM.
        can_load = True if is_current else ram_fits(model["ram_gb"], compare_ram)

        if downloaded and can_load and model["ram_gb"] > best_local_ram:
            best_local_ram = model["ram_gb"]
            best_local_id  = model["id"]

        catalogue.append({
            **model,
            "downloaded":  downloaded,
            "local_path":  local_path,
            "can_load":    can_load,
            "currently_loaded": is_current,
        })

    # Smallest catalogue model that fits current RAM (with margin).
    # Used by the UI + boot path when nothing is downloaded/selected yet.
    safe_pick = select_safe_catalogue_model(avail_ram)

    return jsonify({
        "catalogue":         catalogue,
        "ram_available_gb":  round(avail_ram, 2),
        "ram_comparable_gb": round(compare_ram, 2),
        "ram_current_model_gb": current_ram,
        "ram_total_gb":      round(total_ram, 2),
        "ram_margin":        RAM_SAFETY_MARGIN,
        "ram_critical_min_gb": RAM_CRITICAL_MIN_GB,
        "best_local_model":  best_local_id,
        "recommended_download":      safe_pick["id"] if safe_pick else None,
        "recommended_download_name": safe_pick["name"] if safe_pick else None,
        "current_model":     state.model_name or DEFAULT_MODEL,
        "model_loaded":      state.loaded,
        "model_loading":     state.loading,
        "mock_mode":         _demo_mock_enabled() and not state.loaded,
        "models_dir":        str(MODELS_DIR),
    })


@app.route('/', methods=['GET'])
def index():
    return jsonify({
        "name":         "Sudo Studio AI Runtime",
        "version":      "2.3.0",
        "endpoints":    ["/health", "/infer", "/infer-stream", "/chat", "/models", "/models/catalogue", "/reload", "/download", "/scan"],
        "model_status": "loaded" if state.loaded else ("loading" if state.loading else "not_loaded"),
        "smart_detection": True,
    })


# ─── Main ────────────────────────────────────────────────────────────────────────
def _p33_build_commit():
    # P33(b): build identity for the P21 header. Precedence: SUDO_BUILD_COMMIT
    # env (stamped by CI) -> build-manifest.json next to the frozen exe
    # -> 'dev'. Never raises, never empty.
    try:
        v = os.environ.get("SUDO_BUILD_COMMIT")
        if v and str(v).strip():
            return "commit=" + str(v).strip()[:40]
    except Exception:
        pass
    try:
        import json as _json
        cands = []
        if getattr(sys, "frozen", False):
            cands.append(os.path.join(os.path.dirname(sys.executable), "build-manifest.json"))
        for mf in cands:
            try:
                with open(mf, "r", encoding="utf-8") as f:
                    m = _json.load(f)
                if isinstance(m, dict):
                    c = m.get("sudo_studio_commit") or m.get("commit")
                    if c:
                        # P42(4): version + commit + date in the journal header.
                        return ("commit=" + str(c)[:40] +
                                " date=" + str(m.get("date", "?"))[:30] +
                                " version=" + str(m.get("version", "?"))[:16])
            except Exception:
                continue
    except Exception:
        pass
    return "dev"


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Sudo Studio AI Runtime v2.2 — Smart Model Detection')
    parser.add_argument('--port',              type=int, default=6000)
    parser.add_argument('--host',              default='127.0.0.1')
    parser.add_argument('--model',             default=DEFAULT_MODEL,
                        help='Model to use (will check local cache first)')
    parser.add_argument('--no-auto-download',  action='store_true',
                        help='Start without downloading model (mock mode only)')
    parser.add_argument('--force-download',    action='store_true',
                        help='Force re-download even if model is already cached')
    # P69-C7 : mode "front". L'API et le moteur sont alors dans DEUX processus :
    # un plantage natif du moteur ne peut plus emporter l'API.
    parser.add_argument('--front',             action='store_true',
                        help="sert l'API et fait tourner le moteur dans un processus enfant")
    parser.add_argument('--engine-port',       type=int, default=None,
                        help='port du moteur enfant (mode --front)')
    args = parser.parse_args()

    if getattr(args, 'front', False):
        try:
            _here = os.path.dirname(os.path.abspath(__file__))
            if _here not in sys.path:
                sys.path.insert(0, _here)
            import api_front
        except Exception as _e:
            print('[FRONT] impossible de charger api_front : %s' % _e, flush=True)
            sys.exit(3)
        api_front.run_front(port=args.port, host=args.host,
                            engine_port=args.engine_port,
                            model=(args.model if args.model != DEFAULT_MODEL else None))
        sys.exit(0)

    # P33(b): P21 session header FIRST (nothing reaches the journal before
    # this point: all earlier output is dlog/print, and every logger.* call
    # above lives inside a def). The build fact carries the CI commit.
    try:
        if p21_journal is not None:
            _facts = p21_journal.collect_facts({'build': 'runtime-server.enterprise.py ' + _p33_build_commit(),
                'model': getattr(args, 'model', '?'),
                'ports': {'runtime': getattr(args, 'port', '?')}, 'policies': 'n/a (runtime)'})
            p21_journal.session_header(logger, _facts)
    except Exception:
        pass

    # P69-A: medecine legale. Active AVANT tout chargement de modele : un
    # plantage natif pendant le chargement doit laisser une pile d'appels.
    _fh = forensics.enable_faulthandler()
    forensics.install_excepthook()
    if _fh.get("ok"):
        dlog("[FORENSICS] faulthandler actif -> " + str(_fh.get("path")))
        logger.info("[FORENSICS] faulthandler actif -> " + str(_fh.get("path")))
    else:
        # Jamais muet : si la trace de crash ne peut pas s'ecrire, on le DIT.
        dlog("[FORENSICS] faulthandler INDISPONIBLE : " + str(_fh.get("why")))
        logger.error("[FORENSICS] faulthandler INDISPONIBLE : " + str(_fh.get("why")))

    # P69-B: battement de coeur (thread separe) + etat du modele lisible.
    def _hb_state():
        try:
            return {"loaded": bool(state.loaded), "loading": bool(state.loading),
                    "download_progress": state.download_progress,
                    "n_ctx": state.n_ctx, "model": state.model_name,
                    "ram_free_gb": round(get_available_ram_gb(), 2),
                    "error": state.error}
        except Exception:
            return {}
    heartbeat.set_state_provider(_hb_state)
    _hb_port = int(os.environ.get("SUDO_HB_PORT") or 6001)
    _hb = heartbeat.start(_hb_port)
    # P69-B6: le battement dit a quelle API il appartient (port reel de Flask).
    try:
        heartbeat.set_runtime_port(args.port)
    except Exception:
        pass
    if _hb.get("ok"):
        dlog("[HEARTBEAT] actif sur 127.0.0.1:%s" % _hb.get("port"))
        logger.info("[HEARTBEAT] actif sur 127.0.0.1:%s" % _hb.get("port"))
    else:
        dlog("[HEARTBEAT] INDISPONIBLE : " + str(_hb.get("why")))
        logger.error("[HEARTBEAT] INDISPONIBLE : " + str(_hb.get("why")))

    avail_ram = get_available_ram_gb()
    total_ram = get_total_ram_gb()

    print("=" * 60)
    print("  SUDO STUDIO - AI Runtime v2.2.0 (Smart Detection)")
    print(f"  Port       : {args.port}")
    print(f"  Model      : {args.model}")
    print(f"  Cache Dir  : {MODELS_DIR}")
    print(f"  RAM        : {avail_ram:.1f}GB available / {total_ram:.1f}GB total")
    print(f"  Detection  : {'FORCED DOWNLOAD' if args.force_download else 'Smart (local-first)'}")
    print("=" * 60)

    dlog(f"[RAM] Startup detection: {avail_ram:.2f}GB available / {total_ram:.2f}GB total (source: {_RAM_SOURCE})")
    logger.info(f"[RAM] Detected {avail_ram:.1f}GB available RAM / {total_ram:.1f}GB total (source: {_RAM_SOURCE})")

    dlog(f"no_auto_download={args.no_auto_download} model={args.model} force_download={args.force_download}")
    if not args.no_auto_download:
        ok, avail, req, msg = check_ram_for_model(args.model)
        _boot_model = args.model
        if not ok:
            logger.warning(f"[BOOT] {msg}")
            dlog(f"[BOOT] Requested model refused: {msg}")
            # Requested model does not fit: fall back to the smallest catalogue
            # model that fits (with margin). This only changes the requested id;
            # local-first detection below is untouched.
            _safe = select_safe_catalogue_model(avail)
            if _safe is not None:
                _boot_model = _safe["id"]
                logger.info(f"[BOOT] Auto-selecting safe model for {avail:.1f}GB RAM: {_boot_model}")
                dlog(f"[BOOT] Safe auto-select: {_boot_model} "
                     f"(needs {required_with_margin(_safe['ram_gb']):.2f}GB with margin)")
            else:
                _nomsg = (f"RAM insuffisante : {avail:.1f} Go disponibles, "
                          f"{required_with_margin(req):.1f} Go requis minimum. "
                          f"Aucun modele du catalogue ne passe. "
                          f"Chargement annule, mode mock actif.")
                print(f"  [BOOT] {_nomsg}")
                logger.error(f"[BOOT] {_nomsg}")
                dlog(f"[RAM-REFUSE][boot] avail={avail:.2f}GB required={req:.2f}GB "
                     f"with_margin={required_with_margin(req):.2f}GB - no catalogue model fits")
                state.error = _nomsg
                state.download_error = _nomsg
                _boot_model = None
        else:
            logger.info(f"[BOOT] RAM OK for {args.model}: {avail:.1f}GB available / "
                        f"{required_with_margin(req):.1f}GB required")
            dlog(f"[RAM] Boot check OK: {args.model} avail={avail:.2f}GB "
                 f"required_margin={required_with_margin(req):.2f}GB")
        if _boot_model is not None:
            dlog("Calling start_model_load()...")
            start_model_load(_boot_model, force_download=args.force_download)
            dlog("start_model_load() spawned (daemon=False thread)")
    else:
        logger.info("[BOOT] Mock mode — no model will be loaded")
        dlog("Mock mode: no model load")

    # ── Start Flask server (blocking call in main thread) ─────────────────
    # Wrapped in a while loop so that if Flask crashes unexpectedly (e.g.
    # WSGI error, port briefly stolen) it auto-restarts instead of exiting.
    # The process only exits on explicit KeyboardInterrupt (Ctrl+C).
    _flask_restart_count = 0
    # P33(b): session header moved to post-parse (first journal lines).
    while True:
        try:
            try:
                # R23-7 : duree de la phase "runtime" (du lancement du process au
                # moment ou Flask sert). Jamais bloquant, aucun appel reseau.
                _t0r = float(os.environ.get("SUDO_RUNTIME_T0") or 0)
                journal_phase_demarrage("runtime", max(0.0, (time.time() - _t0r) * 1000.0) if _t0r else 0.0,
                                         "Flask pret sur %s:%s" % (args.host, args.port))
            except Exception:
                pass
            dlog(f"Flask starting on {args.host}:{args.port} (restart #{_flask_restart_count})...")
            logger.info(f"[FLASK] Starting on {args.host}:{args.port} (restart #{_flask_restart_count})")
            app.run(host=args.host, port=args.port, debug=False, threaded=True, use_reloader=False)
            dlog("app.run() returned normally (unexpected)")
            # app.run() returned normally — should not happen unless shutdown requested
            logger.warning("[FLASK] app.run() returned — restarting Flask in 3s...")
        except KeyboardInterrupt:
            dlog("KeyboardInterrupt — runtime stopping cleanly")
            logger.info("[EXIT] Runtime stopped by user (KeyboardInterrupt)")
            break
        except OSError as flask_e:
            dlog(f"OSError in Flask: {flask_e}")
            if 'address already in use' in str(flask_e).lower() or 'only one usage' in str(flask_e).lower():
                dlog(f"Port {args.port} already in use — entering keepalive loop")
                logger.error(f"[FLASK] Port {args.port} already in use — cannot restart: {flask_e}")
                logger.info("[FLASK] Runtime will keep model in memory. Fix port conflict and restart.")
                # Don't exit — keep the process alive so model stays in RAM
                try:
                    while True:
                        time.sleep(60)
                        dlog(f"[ALIVE] port conflict keepalive — uptime {int(time.time()-state.startup_time)}s")
                        logger.info("[ALIVE] Runtime alive (port conflict — Flask not running)")
                except KeyboardInterrupt:
                    dlog("KeyboardInterrupt in keepalive loop")
                    break
            logger.error(f"[FLASK] OSError: {flask_e} — restarting in 3s...")
        except Exception as flask_e:
            import traceback
            dlog(f"Exception in Flask: {type(flask_e).__name__}: {flask_e}")
            dlog(traceback.format_exc())
            logger.error(f"[FLASK] Unexpected error: {flask_e}")
            logger.error(traceback.format_exc())
            logger.info("[FLASK] Restarting Flask in 3s...")
        _flask_restart_count += 1
        dlog(f"Flask restart #{_flask_restart_count} in 3s...")
        time.sleep(3)
