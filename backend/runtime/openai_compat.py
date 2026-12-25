"""MISSION P1-a/b/c - OpenAI-compatible API for the Sudo Studio runtime.

This module is SELF-CONTAINED: stdlib imports only at module level, Flask is
imported lazily inside register_openai_routes() so pure helpers stay testable
without Flask/llama_cpp installed.

Exposed endpoints (registered on the runtime Flask app):
  GET  /v1/models
  POST /v1/chat/completions   (messages, stream SSE, tools/tool_calls,
                               temperature, max_tokens, stop, top_p, top_k,
                               repeat_penalty, tool_choice)

Rules enforced here:
  - The loaded model's own chat template is used (native
    create_chat_completion; manual ChatML fallback only if the native
    method is missing).
  - Tool calls are constrained to valid JSON via llama.cpp GBNF
    (response_format json_object) + ONE retry with a repair prompt.
  - No model loaded -> HTTP 503 {"error": "no_model_loaded"}. Never a
    simulated reply (not even in SUDO_DEMO_MOCK mode).
  - /infer and /health are NOT touched (compatibility).

ASCII-only source (project rule).
"""

import json
import re
import time
import uuid

# P55: reparation des appels d'outils (module frere, stdlib only). Import
# defensif : si le bundle ne l'embarque pas, on garde l'ancien parseur.
try:
    import toolcall_repair
except Exception:  # pragma: no cover - packaging safety
    toolcall_repair = None

# ---------------------------------------------------------------------------
# n_ctx policy (P1-c)
# ---------------------------------------------------------------------------
N_CTX_MIN = 512
N_CTX_MAX = 32768


def default_n_ctx(avail_gb):
    """Prudent default context size from free RAM (GB). Pure function.

    P39-e: 4096 from 4 GB free (was 6 GB). Rationale: a 1.5B Q4_K_M GGUF is
    ~1 GB and the 2048->4096 KV-cache delta is ~0.1-0.2 GB, so 4096 still
    fits a 4 GB-free machine with margin; the RAM watchdog (critical min)
    still aborts pathological loads. The agent needs ~2-4k tokens (system
    prompt + tool schemas + project map + tool results, see journal est0).
    """
    try:
        avail = float(avail_gb)
    except (TypeError, ValueError):
        return 4096
    if avail >= 12.0:
        return 8192
    if avail >= 4.0:
        return 4096
    return 2048


def clamp_n_ctx(n):
    """Clamp a user-supplied n_ctx to [512, 32768]. None if unparsable."""
    try:
        v = int(n)
    except (TypeError, ValueError):
        return None
    return max(N_CTX_MIN, min(N_CTX_MAX, v))


# ---------------------------------------------------------------------------
# n_ctx auto policy (P43-1): fit-based default for <=3B models.
# ---------------------------------------------------------------------------
P43_KV_MARGIN_GB = 1.0  # free RAM kept beyond weights + KV cache


def parse_params_b(model_id):
    """Parameter count in billions from a model id, None if unknown. Pure."""
    m = re.search(r'(\d+(?:[._]\d+)?)\s*b\b', str(model_id or ''), re.IGNORECASE)
    if not m:
        return None
    try:
        v = float(m.group(1).replace('_', '.'))
    except ValueError:
        return None
    return v if v > 0 else None


def kv_bytes_per_token(model_id):
    """Heuristic KV-cache cost per context token. Pure function.

    Qwen2.5-Coder-1.5B reference: ~28 KB/token (28 layers x 256 kv-dim x
    2 (K+V) x 2 bytes fp16 = 28672; 8192 ctx ~= 235 MB decimal). Scales
    ~linearly with size; unknown models stay conservative (64 KB). The
    loader journals a measured cross-check after each load ([GGUF] kv_check).
    """
    b = parse_params_b(model_id)
    if b is None:
        return 64 * 1024
    if b <= 1.5:
        return 28 * 1024
    if b <= 3.0:
        return 48 * 1024
    return 64 * 1024


def auto_n_ctx(model_id, weights_gb, avail_gb):
    """Fit-based default context for <=3B models, else default_n_ctx. Pure.

    Ladder [8192, 4096, 2048]: largest n with
    weights_gb + n*kv_per_token + margin <= avail_gb.
    Returns {'n_ctx', 'params_b', 'kv_kb', 'explain'}.
    """
    b = parse_params_b(model_id)
    try:
        avail = float(avail_gb)
    except (TypeError, ValueError):
        avail = 0.0
    try:
        weights = float(weights_gb)
    except (TypeError, ValueError):
        weights = 0.0
    if b is None or b > 3.0 or avail <= 0:
        n = default_n_ctx(avail_gb)
        return {'n_ctx': n, 'params_b': b, 'kv_kb': None,
                'explain': 'default_n_ctx (model %s)' % ('unknown' if b is None else '>3B')}
    kv = kv_bytes_per_token(model_id)
    for n in (8192, 4096, 2048):
        need = weights + (n * kv) / 1e9 + P43_KV_MARGIN_GB
        if need <= avail:
            return {'n_ctx': n, 'params_b': b, 'kv_kb': kv // 1024,
                    'explain': 'fit: weights %.2fGB + %d*%dKB + margin <= %.1fGB free'
                               % (weights, n, kv // 1024, avail)}
    return {'n_ctx': 2048, 'params_b': b, 'kv_kb': kv // 1024,
            'explain': 'tight RAM: floor 2048 (watchdog guards)'}


# ---------------------------------------------------------------------------
# P62-C: RAM faible. Choisir n_ctx / n_threads / n_batch, AVEC une explication.
# La video de test montrait 8052 Mo au total et 427 Mo libres : a ce niveau un
# contexte de 4096 fait planter le runtime. On decide donc, et on le DIT.
P62_CTX_LADDER = (8192, 4096, 2048, 1024, 512)
P62_SAFE_SHARE = 0.70       # au plus 70 % de la RAM libre
P62_MARGIN_GB = 0.25        # marge fixe (allocateur, pile, OS)
P62_WARN_FREE_GB = 0.8      # sous ce seuil, on le dit et on reduit
P62_KV_GB_PER_KTOK = 0.15   # KV cache ~0,15 Go par 1000 jetons (1,5B Q4)


def estimate_need_gb(weights_gb, n_ctx):
    """Memoire estimee pour un contexte donne (poids + KV + marge)."""
    try:
        w = float(weights_gb)
    except (TypeError, ValueError):
        w = 1.1
    try:
        n = int(n_ctx)
    except (TypeError, ValueError):
        n = 2048
    return w + (n / 1000.0) * P62_KV_GB_PER_KTOK + P62_MARGIN_GB


def low_ram_profile(model_id, weights_gb, avail_gb, cpus=None):
    """Profil sur pour la RAM libre reelle. Pure, jamais d exception.

    Returns {'ok', 'fits', 'n_ctx', 'n_threads', 'n_batch', 'message', 'reason'}.
    ok=False (n_ctx None) quand meme le plus petit contexte ne tient pas : on
    refuse proprement en francais plutot que de planter en silence.
    """
    try:
        avail = float(avail_gb)
    except (TypeError, ValueError):
        avail = 0.0
    if cpus is None:
        try:
            import multiprocessing
            cpus = multiprocessing.cpu_count()
        except Exception:
            cpus = 2
    try:
        cpus = max(1, int(cpus))
    except (TypeError, ValueError):
        cpus = 2
    budget = avail * P62_SAFE_SHARE

    chosen = None
    for n in P62_CTX_LADDER:
        if estimate_need_gb(weights_gb, n) <= budget:
            chosen = n
            break

    if chosen is None:
        need_min = estimate_need_gb(weights_gb, P62_CTX_LADDER[-1])
        return {
            'ok': False, 'fits': False, 'n_ctx': None,
            'n_threads': 1, 'n_batch': 64,
            'avail_gb': round(avail, 2), 'budget_gb': round(budget, 2),
            'needed_gb': round(need_min, 2), 'model_id': model_id,
            'reason': 'libre %.2f Go < besoin minimal %.2f Go (70 %% de securite)'
                      % (avail, need_min),
            'message': ("RAM libre insuffisante : %.2f Go libres, il en faut au moins "
                        "%.2f Go pour charger ce modele. Ferme d autres applications "
                        "ou choisis un modele plus leger." % (avail, need_min)),
        }

    n_threads = max(1, min(cpus - 1 if cpus > 1 else 1, 4 if avail < 2.0 else cpus))
    n_batch = 128 if avail < 1.5 else 512
    tight = avail < P62_WARN_FREE_GB
    msg = ("Profil choisi automatiquement : contexte %d jetons, %d fil(s), lot %d "
           "- RAM libre %.2f Go (estimation %.2f Go necessaires, budget %.2f Go)."
           % (chosen, n_threads, n_batch, avail,
              estimate_need_gb(weights_gb, chosen), budget))
    if tight:
        msg += (" ATTENTION : moins de %.1f Go libres, le contexte a ete reduit "
                "au minimum sur." % P62_WARN_FREE_GB)
    return {
        'ok': True, 'fits': True, 'n_ctx': chosen,
        'n_threads': n_threads, 'n_batch': n_batch,
        'avail_gb': round(avail, 2), 'budget_gb': round(budget, 2),
        'needed_gb': round(estimate_need_gb(weights_gb, chosen), 2),
        'model_id': model_id, 'tight': tight,
        'reduced': chosen < P62_CTX_LADDER[0],
        'reason': 'libre %.2f Go, budget 70 %% = %.2f Go, estimation %.2f Go'
                  % (avail, budget, estimate_need_gb(weights_gb, chosen)),
        'message': msg,
    }


def n_ctx_reduction_info(nominal, effective, reason=None):
    """P68-B : dire a l'utilisateur quand la fenetre ANNONCEE n'est pas celle
    obtenue. Renvoie un dict stable (jamais None), message en francais pur.

    nominal   : ce que la politique (ou l'utilisateur) avait choisi
    effective : ce que le moteur a REELLEMENT charge apres la politique RAM
    """
    try:
        n = int(nominal)
    except (TypeError, ValueError):
        n = 0
    try:
        e = int(effective)
    except (TypeError, ValueError):
        e = 0
    if n > 0 and e > 0 and e < n:
        why = str(reason or "RAM libre insuffisante")
        return {'reduced': True, 'nominal': n, 'effective': e, 'reason': why,
                'message': ("Contexte reduit : %d -> %d jetons (%s). "
                            "La conversation sera compressee plus tot."
                            % (n, e, why))}
    return {'reduced': False, 'nominal': n or None, 'effective': e or None,
            'reason': None, 'message': ''}


# P68-B: ce que le moteur ANNONCE n'est pas ce qu'il tient. Le banc
# scripts/ci/p68-context-bench.py remplit le prompt de texte neutre, cache le mot
# temoin ZORBULAX tout au debut, et exige qu'il soit restitue : quand le debut
# du prompt n'est plus lu, la fenetre REELLE est atteinte (recherche
# dichotomique, vrai modele, llama.cpp CPU).
#
# MESURE du 2026-11-21 (Qwen2.5-Coder-1.5B-Instruct Q4_K_M, CI ubuntu-22.04,
# run 44957368559, artefact p68-context / p68-results/p68-context.json) :
#     n_ctx 2048 -> 1949 jetons lisibles (95,2 %) RSS 1835 Mo
#     n_ctx 4096 -> 3995 jetons lisibles (97,5 %) RSS 1898 Mo
#     n_ctx 8192 -> 8090 jetons lisibles (98,8 %) RSS 2054 Mo
# Conclusion : sur ce modele la fenetre annoncee est TENUE (>= 95 %). Le mythe
# des "70 % de contexte reel" ne tient pas ici ; on garde donc le chiffre
# mesure, palier par palier, et le plus petit sert de defaut prudent.
REAL_WINDOW_RATIOS = {2048: 0.95, 4096: 0.97, 8192: 0.98}
REAL_WINDOW_RATIO = 0.95

# P68-B: et on ne remplit jamais toute la fenetre reelle : 70 % au maximum par
# appel (le reste = reponse + marge de gabarit de chat).
CALL_BUDGET_RATIO = 0.70


def real_window_tokens(n_ctx, real_ratio=None):
    """Jetons REELLEMENT lisibles dans un contexte nominal (mesure, pas espoir)."""
    try:
        n = int(n_ctx)
    except (TypeError, ValueError):
        n = 2048
    ratio = None
    if real_ratio:
        try:
            ratio = float(real_ratio)
        except (TypeError, ValueError):
            ratio = None
    if not ratio:
        # le plus petit palier mesure >= n_ctx (le plus prudent), sinon le plus grand
        keys = sorted(REAL_WINDOW_RATIOS)
        ratio = REAL_WINDOW_RATIOS[keys[-1]]
        for k in keys:
            if n <= k:
                ratio = REAL_WINDOW_RATIOS[k]
                break
    if ratio <= 0 or ratio > 1:
        ratio = REAL_WINDOW_RATIO
    return max(256, int(n * ratio))


def context_budget_tokens(n_ctx, real_ratio=None):
    """Budget d'un appel = 70 % de la fenetre REELLE (pas du nominal)."""
    win = real_window_tokens(n_ctx, real_ratio)
    return max(256, int(win * CALL_BUDGET_RATIO))


def context_under_pressure(n_ctx, avail_gb):
    """Sous pression : le prochain appel divise le contexte. Jamais silencieux."""
    try:
        n = int(n_ctx)
    except (TypeError, ValueError):
        n = 2048
    try:
        avail = float(avail_gb)
    except (TypeError, ValueError):
        avail = 1.0
    if avail >= P62_WARN_FREE_GB:
        return {'changed': False, 'n_ctx': n, 'message': ''}
    nxt = max(512, int(n // 2))
    return {
        'changed': nxt != n, 'n_ctx': nxt,
        'message': ("RAM libre faible (%.2f Go) : le contexte du prochain appel "
                    "passe de %d a %d jetons pour eviter un plantage."
                    % (avail, n, nxt)),
    }


def trim_messages_to_budget(messages, budget_tokens):
    """Garde le systeme + les derniers messages dans le budget (en caracteres).

    Estimation 4 caracteres par jeton : on retire les messages les plus anciens
    (jamais le systeme, jamais le dernier). Pure. Retourne une nouvelle liste.
    """
    try:
        msgs = list(messages or [])
    except TypeError:
        return []
    if not msgs:
        return []
    try:
        budget = max(512, int(budget_tokens)) * 4
    except (TypeError, ValueError):
        budget = 4096
    head = [m for m in msgs[:1] if isinstance(m, dict) and m.get('role') == 'system']
    rest = msgs[len(head):]
    if not rest:
        return head

    def size(m):
        try:
            return len(str(m.get('content', '')))
        except Exception:
            return 0

    kept = [rest[-1]]
    total = size(rest[-1]) + sum(size(m) for m in head)
    for m in reversed(rest[:-1]):
        s = size(m)
        if total + s > budget:
            break
        kept.insert(0, m)
        total += s
    return head + kept


# ---------------------------------------------------------------------------
# Tool-call helpers (P1-a)
# ---------------------------------------------------------------------------
def build_toolcall_json_schema(tools):
    """JSON schema for ONE tool call: {"name": <enum>, "arguments": {...}}."""
    names = []
    for t in (tools or []):
        if not isinstance(t, dict):
            continue
        fn = t.get("function", {})
        if isinstance(fn, dict) and fn.get("name"):
            names.append(str(fn["name"]))
    name_prop = {"type": "string", "enum": names} if names else {"type": "string"}
    return {
        "type": "object",
        "properties": {
            "name": name_prop,
            "arguments": {"type": "object"},
        },
        "required": ["name", "arguments"],
        "additionalProperties": False,
    }


def repair_tool_output(text, tools, finish_reason=None):
    """Decide si une sortie de modele contient un appel d'outil exploitable.

    P63-F: c'est LA fonction utilisee par la route /v1/chat/completions
    (via _repair_or_none). Elle est exposee au niveau module pour etre testee
    sans Flask ni modele.

    `finish_reason == "length"` = generation COUPEE par max_tokens : le JSON
    est alors referme proprement (close_truncated) au lieu d'etre declare
    illisible. Un JSON reellement invalide reste refuse.

    Returns {"ok": True, "calls": [...], "repairs": [...]} ou
            {"ok": False, "code": "invalid_tool_call", ...}.
    """
    truncated = (finish_reason == "length")
    if toolcall_repair is not None:
        return toolcall_repair.repair_toolcall(text, tools, truncated=truncated)
    if truncated:
        try:
            closed, changed = _close_truncated_text(text)
            if changed:
                text = closed
        except Exception:
            pass
    p, err = parse_toolcall_json(text, tools)
    if p:
        return {"ok": True, "calls": [p], "repairs": []}
    return {"ok": False, "code": "invalid_tool_call", "field": "json",
            "message": "Appel invalide : JSON. Reponds par {tool, args}.",
            "detail": err or "", "example": {}, "repairs": []}


_SECRET_RE = re.compile(r"(ghp_[A-Za-z0-9]{8,}|sk-[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|"
                         r"AKIA[0-9A-Z]{8,})")


def mask_secrets(text):
    """Masque tout jeton visible avant d'ecrire une sortie de modele au journal."""
    try:
        return _SECRET_RE.sub("[MASQUE]", str(text or ""))
    except Exception:
        return ""


def reject_line(tag, finish_reason, usage, text, res):
    """P63-B/P3 : UNE ligne par appel d'outil rejete.

    Elle contient tout ce qu'il faut pour prouver la cause sur un vrai modele :
    la raison d'arret, le nombre de jetons generes, la longueur de la sortie
    brute, ses 80 premiers et 80 derniers caracteres (masques) et la raison
    exacte du rejet. Sans ces quatre mesures, "JSON illisible" ne prouve rien.
    """
    gen = 0
    try:
        gen = int((usage or {}).get("completion_tokens") or 0)
    except Exception:
        gen = 0
    raw = str(text or "")
    r = res or {}
    reason = " / ".join([x for x in [
        str(r.get("code") or ""),
        str(r.get("field") or ""),
        str(r.get("detail") or r.get("message") or ""),
    ] if x])
    return ("[OPENAI] tool rejete %s: finish_reason=%s jetons_generes=%d longueur=%d "
            "debut=%r fin=%r raison=%s"
            % (tag, finish_reason or "?", gen, len(raw),
               mask_secrets(raw[:80]), mask_secrets(raw[-80:]), reason[:240]))


def _close_truncated_text(text):
    """Repli local quand toolcall_repair est absent (meme regle de fermeture)."""
    s = str(text or "")
    in_str = False
    esc = False
    depth = 0
    for ch in s:
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
    out = s + ('"' if in_str else "") + ("}" * max(0, depth))
    return out, out != s


def tool_defs_for_prompt(tools):
    """Compact JSON list of tool definitions, injected in the prompt."""
    compact = []
    for t in (tools or []):
        if not isinstance(t, dict):
            continue
        fn = t.get("function", {}) if isinstance(t.get("function"), dict) else {}
        compact.append({
            "name": str(fn.get("name", "")),
            "description": str(fn.get("description", "")),
            "parameters": fn.get("parameters", {"type": "object"}),
        })
    return json.dumps(compact, ensure_ascii=True)


def parse_toolcall_json(text, tools):
    """Parse model output into ({"name","arguments"}, None) or (None, reason).

    P55: delegates to toolcall_repair when available (clotures markdown, texte
    autour, arguments en texte JSON, arguments absents, noms approximatifs,
    appels multiples separes). Kept for the P1 contract and its tests.
    """
    if toolcall_repair is not None:
        res = toolcall_repair.repair_toolcall(text, tools)
        if res.get("ok"):
            first = res["calls"][0]
            return {"name": first["name"], "arguments": first["arguments"]}, None
        return None, toolcall_repair.describe_error(res)
    if text is None:
        return None, "empty reply"
    s = str(text).strip()
    if not s:
        return None, "empty reply"
    # Strip markdown fences if the model added any.
    if s.startswith("```"):
        s = s[3:]
        if s.lower().startswith("json"):
            s = s[4:]
        end = s.rfind("```")
        if end != -1:
            s = s[:end]
        s = s.strip()
    try:
        obj = json.loads(s)
    except (ValueError, TypeError) as e:
        return None, "invalid JSON: %s" % e
    if not isinstance(obj, dict):
        return None, "top level must be an object"
    name = obj.get("name")
    args = obj.get("arguments")
    valid_names = set()
    for t in (tools or []):
        if isinstance(t, dict) and isinstance(t.get("function"), dict):
            if t["function"].get("name"):
                valid_names.add(str(t["function"]["name"]))
    if not isinstance(name, str) or not name:
        return None, "missing string field 'name'"
    if valid_names and name not in valid_names:
        return None, "unknown tool '%s'" % name
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except (ValueError, TypeError):
            return None, "'arguments' string is not valid JSON"
    if not isinstance(args, dict):
        return None, "'arguments' must be an object"
    return {"name": name, "arguments": args}, None


def chatml_from_messages(messages):
    """Fallback ChatML renderer (used only if create_chat_completion is missing)."""
    parts = []
    for m in messages or []:
        role = str(m.get("role", "user"))
        if role not in ("system", "user", "assistant", "tool"):
            role = "user"
        parts.append("<|im_start|>" + role + "\n" + str(m.get("content", "")) + "<|im_end|>\n")
    parts.append("<|im_start|>assistant\n")
    return "".join(parts)


def normalize_messages(messages):
    """Validate + flatten OpenAI messages. Returns (norm_list, None) or (None, reason)."""
    if not isinstance(messages, list) or not messages:
        return None, "messages (non-empty array) is required"
    norm = []
    for m in messages:
        if not isinstance(m, dict) or not m.get("role"):
            return None, "each message needs a 'role'"
        c = m.get("content", "")
        if isinstance(c, list):
            c = " ".join([str(p.get("text", "")) for p in c if isinstance(p, dict)])
        norm.append({"role": str(m["role"]), "content": str(c)})
    return norm, None


def sampling_kwargs(data):
    """Validated sampling overrides for llama calls (P49-4). Pure.

    Only finite, in-range values pass through; anything else is dropped
    (the runtime defaults apply). Unknown keys are ignored.
    """
    out = {}
    try:
        tp = float(data.get("top_p"))
        if 0.0 < tp <= 1.0:
            out["top_p"] = tp
    except (TypeError, ValueError):
        pass
    try:
        tk = int(data.get("top_k"))
        if 0 <= tk <= 1000:
            out["top_k"] = tk
    except (TypeError, ValueError):
        pass
    try:
        rp = float(data.get("repeat_penalty"))
        if 1.0 <= rp <= 2.0:
            out["repeat_penalty"] = rp
    except (TypeError, ValueError):
        pass
    return out


def tools_for_request(data):
    """Tool list honoring tool_choice (P49-1). Pure.

    tool_choice 'none' disables tools (plain chat). Absent/'auto'/
    'required' keep the constrained tool path: the runtime grammar-forces
    exactly one JSON call whenever tools are present.
    """
    tools = data.get("tools")
    if not isinstance(tools, list) or not tools:
        return None
    if data.get("tool_choice") == "none":
        return None
    return tools


# ---------------------------------------------------------------------------
# Flask route registration
# ---------------------------------------------------------------------------
def register_openai_routes(app, ctx):
    """Register /v1/models + /v1/chat/completions on the runtime Flask app.

    ctx: dict with state, default_model (str), dlog (fn), logger.
    """
    from flask import request, jsonify, Response  # lazy: keeps module Flask-free

    state = ctx["state"]
    default_model = ctx.get("default_model", "sudo-studio")
    dlog = ctx["dlog"]
    logger = ctx["logger"]

    def _model_id():
        return state.model_name or default_model

    def _time_mod():
        import time as _t
        return _t.time()

    def _no_model():
        # R23-1 : un chargement EN COURS n'est pas une panne. Le 503 dit lequel
        # des deux cas s'applique, avec la duree et la RAM, pour que l'agent
        # attende au lieu d'afficher une erreur rouge.
        ram = None
        ram_ok = None
        try:
            ram = round(float(ctx["ram_available_gb"]()), 2) if ctx.get("ram_available_gb") else None
        except Exception:
            ram = None
        # R23-1 : dire si la RAM suffit. C'est ce qui permet a l'agent de
        # proposer de charger le modele, ou d'expliquer pourquoi c'est impossible.
        try:
            if ram is not None and ctx.get('ram_required_gb'):
                ram_ok = bool(ram >= float(ctx['ram_required_gb']()))
        except Exception:
            ram_ok = None
        if getattr(state, 'loading', False):
            t0 = getattr(state, 'load_started_at', None)
            try:
                secs = int(max(0, _time_mod() - float(t0))) if t0 else 0
            except Exception:
                secs = 0
            dlog("[OPENAI] Model loading (503 no_model_loading, %ds)" % secs)
            return jsonify({"error": "no_model_loading",
                            "loading": True,
                            "loading_seconds": secs,
                            "ram_available_gb": ram}), 503
        dlog("[OPENAI] Rejected: no model loaded (503 no_model_loaded)")
        return jsonify({"error": "no_model_loaded",
                        "loading": False,
                        "ram_available_gb": ram,
                        "ram_sufficient": ram_ok}), 503

    def _openai_400(reason):
        return jsonify({"error": {
            "message": reason, "type": "invalid_request_error", "code": 400}}), 400

    def _openai_500(message):
        logger.error("[OPENAI] " + message)
        return jsonify({"error": {
            "message": message, "type": "server_error", "code": 500}}), 500

    # -- GET /v1/models ------------------------------------------------------
    @app.route('/v1/models', methods=['GET'])
    def v1_models():
        state.requests += 1
        if not state.loaded or state.model is None:
            # Honest empty list (this is a listing, not inference).
            return jsonify({"object": "list", "data": []})
        return jsonify({"object": "list", "data": [{
            "id": _model_id(),
            "object": "model",
            "created": int(getattr(state, "startup_time", time.time())),
            "owned_by": "sudo-studio",
            # P26-b: active context size (None = unknown). Lets the agent
            # budget instructions + tools + results against real capacity.
            "n_ctx": getattr(state, "n_ctx", None),
        }]})

    # -- POST /v1/chat/completions -------------------------------------------
    @app.route('/v1/chat/completions', methods=['POST'])
    def v1_chat_completions():
        state.requests += 1
        data = request.get_json(force=True, silent=True)
        if not isinstance(data, dict):
            return _openai_400("JSON body must be an object")
        messages, err = normalize_messages(data.get("messages"))
        if err:
            return _openai_400(err)
        if not state.loaded or state.model is None:
            return _no_model()
        try:
            temperature = float(data.get("temperature", 0.1))
        except (TypeError, ValueError):
            temperature = 0.1
        try:
            max_tokens = int(data.get("max_tokens", 512))
        except (TypeError, ValueError):
            max_tokens = 512
        max_tokens = max(1, min(2048, max_tokens))
        stop = data.get("stop")
        if isinstance(stop, str):
            stop = [stop]
        if not isinstance(stop, list):
            stop = None
        stream = bool(data.get("stream", False))
        tools = tools_for_request(data)
        sampling = sampling_kwargs(data)

        llm = state.model
        dlog("[OPENAI] chat: msgs=%d stream=%s tools=%s temp=%s max_tok=%d extra=%s" % (
            len(messages), stream, bool(tools), temperature, max_tokens,
            ",".join(sorted(sampling)) if sampling else "-"))

        if tools:
            return _chat_with_tools(llm, messages, tools, temperature,
                                    max_tokens, stop, stream, sampling)
        if hasattr(llm, "create_chat_completion"):
            if stream:
                return Response(
                    _stream_native(llm, messages, temperature, max_tokens,
                                   stop, sampling),
                    mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache",
                             "X-Accel-Buffering": "no"})
            try:
                out = _traced("chat", lambda: llm.create_chat_completion(
                    messages=messages, temperature=temperature,
                    max_tokens=max_tokens, stop=stop, **sampling),
                    prompt_chars=sum(len(str((m or {}).get("content") or "")) for m in messages),
                    max_tokens=max_tokens)
            except Exception as e:
                return _openai_500("inference failed: %s: %s" % (
                    type(e).__name__, e))
            if not isinstance(out, dict):
                return _openai_500("native completion returned non-dict")
            out["model"] = _model_id()
            return jsonify(out)
        # -- Fallback: manual ChatML + create_completion (old llama versions)
        dlog("[OPENAI] create_chat_completion missing, using ChatML fallback")
        prompt = chatml_from_messages(messages)
        if stream:
            return Response(
                _stream_fallback(llm, prompt, temperature, max_tokens, stop,
                                 sampling),
                mimetype="text/event-stream",
                headers={"Cache-Control": "no-cache",
                         "X-Accel-Buffering": "no"})
        try:
            out = _traced("chatml", lambda: llm.create_completion(
                prompt=prompt, temperature=temperature,
                max_tokens=max_tokens, stop=stop, **sampling),
                prompt_chars=len(prompt), max_tokens=max_tokens)
        except Exception as e:
            return _openai_500("inference failed: %s: %s" % (
                type(e).__name__, e))
        text = ((out.get("choices") or [{}])[0].get("text", "")
                if isinstance(out, dict) else "")
        return jsonify({
            "id": "chatcmpl-" + uuid.uuid4().hex[:12],
            "object": "chat.completion",
            "created": int(time.time()),
            "model": _model_id(),
            "choices": [{"index": 0,
                         "message": {"role": "assistant", "content": text},
                         "finish_reason": "stop"}],
            "usage": out.get("usage", {}) if isinstance(out, dict) else {},
        })

    # -- helpers (closures over state/dlog/logger) ---------------------------
    def _stream_native(llm, messages, temperature, max_tokens, stop, sampling):
        req_id = "chatcmpl-" + uuid.uuid4().hex[:12]
        created = int(time.time())
        try:
            chunks = llm.create_chat_completion(
                messages=messages, temperature=temperature,
                max_tokens=max_tokens, stop=stop, stream=True, **sampling)
            for ch in chunks:
                if not isinstance(ch, dict):
                    continue
                ch = dict(ch)
                ch["id"] = req_id
                ch["model"] = _model_id()
                ch["created"] = created
                ch["object"] = "chat.completion.chunk"
                yield "data: " + json.dumps(ch, ensure_ascii=True) + "\n\n"
        except Exception as e:
            dlog("[OPENAI] stream error: %s" % e)
            yield ("data: " + json.dumps(
                {"error": {"message": str(e), "type": "server_error"}},
                ensure_ascii=True) + "\n\n")
        yield "data: [DONE]\n\n"

    def _stream_fallback(llm, prompt, temperature, max_tokens, stop, sampling):
        req_id = "chatcmpl-" + uuid.uuid4().hex[:12]
        created = int(time.time())
        first = True
        try:
            chunks = llm.create_completion(
                prompt=prompt, temperature=temperature,
                max_tokens=max_tokens, stop=stop, stream=True, **sampling)
            for ch in chunks:
                txt = ""
                if isinstance(ch, dict):
                    txt = ((ch.get("choices") or [{}])[0].get("text", "") or "")
                delta = {"content": txt}
                if first:
                    delta = {"role": "assistant", "content": txt}
                    first = False
                yield ("data: " + json.dumps({
                    "id": req_id, "object": "chat.completion.chunk",
                    "created": created, "model": _model_id(),
                    "choices": [{"index": 0, "delta": delta,
                                 "finish_reason": None}]},
                    ensure_ascii=True) + "\n\n")
        except Exception as e:
            dlog("[OPENAI] fallback stream error: %s" % e)
            yield ("data: " + json.dumps(
                {"error": {"message": str(e), "type": "server_error"}},
                ensure_ascii=True) + "\n\n")
        yield ("data: " + json.dumps({
            "id": req_id, "object": "chat.completion.chunk",
            "created": created, "model": _model_id(),
            "choices": [{"index": 0, "delta": {},
                         "finish_reason": "stop"}]},
            ensure_ascii=True) + "\n\n")
        yield "data: [DONE]\n\n"

    def _traced(kind, fn, prompt_chars=None, prompt_tokens=None, max_tokens=None):
        """P69-A: toute entree dans le moteur natif est tracee AVANT et APRES.
        Une seule ligne "begin" suffit a identifier l'appel qui tue le processus."""
        cid = None
        try:
            import forensics as _fx
            cid = _fx.call_begin(kind, prompt_tokens=(prompt_tokens if prompt_tokens is not None
                                                      else int((prompt_chars or 0) / 4)),
                                 grammar=None, n_ctx=_n_ctx_now(), max_tokens=max_tokens,
                                 model=_model_id())
            dlog("[CALL] begin id=%s kind=%s prompt_tokens=%s n_ctx=%s max_tokens=%s"
                 % (cid, kind, (prompt_tokens if prompt_tokens is not None
                                else int((prompt_chars or 0) / 4)), _n_ctx_now(), max_tokens))
        except Exception as _fe:
            dlog("[CALL] trace indisponible : %s" % _fe)
        try:
            out = fn()
        except BaseException as _e:
            try:
                import forensics as _fx2
                _fx2.call_end(cid, ok=False, error=_e)
                dlog("[CALL] end id=%s KO %s" % (cid, str(_e)[:120]))
            except Exception:
                pass
            raise
        try:
            import forensics as _fx3
            _fx3.call_end(cid, ok=True)
            dlog("[CALL] end id=%s OK" % (cid,))
        except Exception:
            pass
        return out

    def _prompt_tokens_est(msgs):
        """Estimation du nombre de jetons du prompt (comptage exact impossible
        sans tokeniseur ici ; c'est une trace, pas une facture)."""
        try:
            n = 0
            for m in msgs or []:
                n += len(str((m or {}).get("content") or ""))
            return int(n / 4)
        except Exception:
            return None

    def _n_ctx_now():
        try:
            return getattr(state, "n_ctx", None)
        except Exception:
            return None

    def _chat_with_tools(llm, messages, tools, temperature, max_tokens,
                         stop, stream, sampling):
        """Tool path: JSON grammar (GBNF) + ONE retry on invalid JSON."""
        sys_note = ("You can call functions. Reply with EXACTLY ONE JSON "
                    "object and nothing else: "
                    '{"name": "<function name>", "arguments": {<args>}}. '
                    "Available functions: " + tool_defs_for_prompt(tools))
        aug = [{"role": "system", "content": sys_note}] + list(messages)

        # P62-F5: decodage contraint (GBNF). Le modele ne PEUT produire que
        # {"name": "<outil connu>", "arguments": <objet JSON>}. Si la version
        # installee de llama-cpp-python ne l'accepte pas, on repart sans
        # contrainte (le pipeline de reparation P55 reste en place).
        _gram = None
        try:
            import grammar as _grammar_mod
            _gbnf = _grammar_mod.toolcall_grammar(tools)
            _gram = _grammar_mod.to_llama_grammar(_gbnf, logger=dlog)
            dlog("[GRAMMAR] contrainte %s (%s)"
                 % ("active" if _gram is not None else "indisponible",
                    _grammar_mod.grammar_stats(_gbnf)))
        except Exception as _e:
            dlog("[GRAMMAR] construction impossible : %s" % _e)

        def _attempt(msgs, max_tok=None):
            # P69-A: trace AVANT le moteur natif (identifiant, jetons, grammaire,
            # n_ctx). Si le processus meurt ici, last_call.json reste sur le
            # disque et le parent sait exactement quel appel a tue le runtime.
            _mt = int(max_tok) if max_tok else max_tokens
            _cid = None
            try:
                import forensics as _fx
                _cid = _fx.call_begin("tools+grammaire" if _gram is not None else "tools",
                                      prompt_tokens=_prompt_tokens_est(msgs),
                                      grammar=(_gram is not None), n_ctx=_n_ctx_now(),
                                      max_tokens=_mt, model=_model_id())
                dlog("[CALL] begin id=%s kind=%s prompt_tokens=%s grammar=%s n_ctx=%s max_tokens=%s"
                     % (_cid, "tools+grammaire" if _gram is not None else "tools",
                        _prompt_tokens_est(msgs), (_gram is not None), _n_ctx_now(), _mt))
            except Exception as _fe:
                dlog("[CALL] trace indisponible : %s" % _fe)
            try:
                _out = _attempt_inner(msgs, _mt)
            except BaseException as _e:
                try:
                    import forensics as _fx2
                    _fx2.call_end(_cid, ok=False, error=_e)
                    dlog("[CALL] end id=%s KO %s" % (_cid, str(_e)[:120]))
                except Exception:
                    pass
                raise
            try:
                import forensics as _fx3
                _fx3.call_end(_cid, ok=True)
                dlog("[CALL] end id=%s OK" % (_cid,))
            except Exception:
                pass
            return _out

        def _attempt_inner(msgs, _mt):
            if _gram is not None:
                try:
                    return llm.create_chat_completion(
                        messages=msgs, temperature=temperature,
                        max_tokens=_mt, stop=stop, **sampling,
                        grammar=_gram)
                except TypeError:
                    dlog("[OPENAI] grammar unsupported by this llama version")
                except Exception as e:
                    dlog("[OPENAI] grammar attempt failed (%s), plain attempt" % e)
            try:
                return llm.create_chat_completion(
                    messages=msgs, temperature=temperature,
                    max_tokens=_mt, stop=stop, **sampling,
                    response_format={"type": "json_object"})
            except TypeError:
                # Old llama without response_format: unconstrained attempt.
                dlog("[OPENAI] response_format unsupported, plain attempt")
                return llm.create_chat_completion(
                    messages=msgs, temperature=temperature,
                    max_tokens=_mt, stop=stop, **sampling)

        def _finish_of(out):
            try:
                return ((out.get("choices") or [{}])[0] or {}).get("finish_reason")
            except (AttributeError, TypeError, IndexError):
                return None

        def _text_of(out):
            try:
                return ((out.get("choices") or [{}])[0].get("message") or {}
                        ).get("content", "")
            except (AttributeError, TypeError, IndexError):
                return ""

        # -- P55-2: pipeline de REPARATION, jamais de 500 sur une sortie
        # imparfaite. On tente, on repare, on redemande avec un exemple
        # valide, on repare encore ; si l'appel reste inutilisable, on
        # repond 200 avec une erreur structuree que le MOTEUR renvoie au
        # modele (la boucle de l'agent peut alors reprendre).
        def _repair_or_none(txt, truncated=False):
            # P63-F: MEME fonction que celle testee par
            # test-p63-json-tronque.js (aucune copie, aucun faux vert).
            return repair_tool_output(txt, tools,
                                      finish_reason=("length" if truncated else "stop"))

        repairs_log = []
        usage = {}
        res = None
        # P63-B/P3 : derniere sortie brute observee (pour la ligne de rejet).
        last_text = ""
        last_finish = "?"
        try:
            out1 = _attempt(aug)
            if isinstance(out1, dict) and out1.get("usage"):
                usage = out1["usage"]
            text1 = _text_of(out1)
            last_text, last_finish = text1, _finish_of(out1)
            # P63-F: le journal montrait 200 caracteres et faisait croire a un
            # JSON valide. On journalise la LONGUEUR, la raison d'arret et la
            # FIN du texte : c'est la que se voit une troncature.
            dlog("[OPENAI] tool attempt1 raw: len=%d finish=%s head=%s tail=%s"
                 % (len(text1 or ""), _finish_of(out1), (text1 or "")[:200],
                    (text1 or "")[-120:]))
            trunc1 = (_finish_of(out1) == "length")
            res = _repair_or_none(text1, truncated=trunc1)
            repairs_log.extend(res.get("repairs") or [])
            if not res.get("ok") and trunc1:
                # Troncature confirmee : on redonne UNE chance avec un budget
                # double (un appel d'outil court ne doit pas etre coupe par le
                # budget d'un resume long), puis on referme ce qui peut l'etre.
                big = min(2048, max(768, int(max_tokens) * 2))
                dlog("[OPENAI] troncature (finish=length) : nouvel essai avec max_tokens=%d" % big)
                try:
                    out1b = _attempt(aug, big)
                    text1b = _text_of(out1b)
                    last_text, last_finish = text1b, _finish_of(out1b)
                    if isinstance(out1b, dict) and out1b.get("usage"):
                        usage = out1b["usage"]
                    res = _repair_or_none(text1b, truncated=(_finish_of(out1b) == "length"))
                    repairs_log.extend(res.get("repairs") or [])
                    if res.get("ok"):
                        repairs_log.append("troncature-recuperee-max_tokens:%d" % big)
                except Exception as e:
                    dlog("[OPENAI] essai apres troncature en echec : %s" % e)
        except Exception as e:
            # Une exception de llama n'est pas une sortie imparfaite : on la
            # signale comme erreur de service (503), jamais un faux succes.
            return _openai_500("tool inference failed: %s: %s" % (
                type(e).__name__, e))

        if not res.get("ok"):
            # 2e passe : message de reparation explicite (message + exemple).
            dlog(reject_line("essai1", _finish_of(out1), usage, text1, res))
            aug2 = (aug + [{"role": "assistant", "content": text1 or ""}] +
                    [{"role": "user", "content":
                      (toolcall_repair.repair_prompt(res) if toolcall_repair
                       else "Reply with JSON only: {\"name\": \"<tool>\", \"arguments\": {}}.")}])
            try:
                out2 = _attempt(aug2)
                if isinstance(out2, dict) and out2.get("usage"):
                    usage = out2["usage"]
                text2 = _text_of(out2)
                last_text, last_finish = text2, _finish_of(out2)
                dlog("[OPENAI] tool attempt2 raw: len=%d finish=%s head=%s tail=%s"
                     % (len(text2 or ""), _finish_of(out2), (text2 or "")[:200],
                        (text2 or "")[-120:]))
                res2 = _repair_or_none(text2, truncated=(_finish_of(out2) == "length"))
                repairs_log.extend(res2.get("repairs") or [])
                if res2.get("ok"):
                    res = res2
                else:
                    res = res2
            except Exception as e:
                dlog("[OPENAI] tool attempt2 exception: %s" % e)

        if not res.get("ok"):
            # 3e passe (derniere) : on redemande en format TRES simple, sans
            # schema, pour laisser une chance a un petit modele.
            dlog(reject_line("essai2", _finish_of(out2), usage, text2, res))
            ex = (res.get("example") or {})
            simple = (aug + [{"role": "assistant", "content": text1 or ""},
                             {"role": "user", "content":
                              "Reponds par un seul objet JSON, rien d'autre. "
                              "Exemple exact : " + json.dumps(ex, ensure_ascii=True)}])
            try:
                out3 = _attempt(simple)
                if isinstance(out3, dict) and out3.get("usage"):
                    usage = out3["usage"]
                last_text, last_finish = _text_of(out3), _finish_of(out3)
                res3 = _repair_or_none(last_text, truncated=(last_finish == "length"))
                repairs_log.extend(res3.get("repairs") or [])
                if res3.get("ok"):
                    res = res3
            except Exception as e:
                dlog("[OPENAI] tool attempt3 exception: %s" % e)

        if repairs_log:
            dlog("[OPENAI] tool repairs: %s" % ", ".join(repairs_log[:8]))
        dlog("[OPENAI] decodage contraint : %s"
             % ("GBNF actif" if _gram is not None else "sans grammaire (repli)"))

        if not res.get("ok"):
            # Jamais 500 : 200 + erreur structuree (le moteur la renvoie au
            # modele et tente une autre voie).
            dlog(reject_line("final", last_finish, usage, last_text, res))
            instr = (toolcall_repair.describe_error(res) if toolcall_repair
                     else "Appel invalide. Reponds par {tool, args}.")
            req_id_bad = "chatcmpl-" + uuid.uuid4().hex[:12]
            err_payload = {
                "id": req_id_bad, "object": "chat.completion",
                "created": int(time.time()), "model": _model_id(),
                "choices": [{"index": 0,
                             "message": {"role": "assistant", "content": instr,
                                         "tool_calls": None},
                             "finish_reason": "stop"}],
                "error": {"code": "invalid_tool_call",
                          "field": res.get("field", "json"),
                          "message": instr,
                          "detail": res.get("detail", ""),
                          "example": res.get("example", {}),
                          "repairs": repairs_log[:8],
                          "type": "invalid_tool_call"},
                "usage": usage,
            }
            # 200 explicite : une sortie imparfaite n'est pas une panne serveur.
            if not stream:
                return jsonify(err_payload)
            err_body = json.dumps(err_payload, ensure_ascii=True)

            def _err_sse():
                yield "data: " + err_body + "\n\n"
                yield "data: [DONE]\n\n"
            return Response(_err_sse(), mimetype="text/event-stream",
                            headers={"Cache-Control": "no-cache",
                                     "X-Accel-Buffering": "no"})

        calls = res.get("calls") or []
        parsed = {"name": calls[0]["name"], "arguments": calls[0]["arguments"]}

        call_id = "call_" + uuid.uuid4().hex[:8]
        req_id = "chatcmpl-" + uuid.uuid4().hex[:12]
        created = int(time.time())
        # P55-2: plusieurs appels separes par la reparation -> plusieurs
        # tool_calls dans la reponse (le moteur applique sa politique).
        tool_call = {"id": call_id, "type": "function", "function": {
            "name": parsed["name"],
            "arguments": json.dumps(parsed["arguments"], ensure_ascii=True)}}
        all_calls = [tool_call]
        for extra in calls[1:5]:
            all_calls.append({"id": "call_" + uuid.uuid4().hex[:8],
                              "type": "function", "function": {
                                  "name": extra["name"],
                                  "arguments": json.dumps(extra["arguments"],
                                                          ensure_ascii=True)}})
        if not stream:
            return jsonify({
                "id": req_id, "object": "chat.completion",
                "created": created, "model": _model_id(),
                "choices": [{"index": 0,
                             "message": {"role": "assistant", "content": None,
                                         "tool_calls": all_calls},
                             "finish_reason": "tool_calls"}],
                "usage": usage,
            })

        def _tool_sse():
            base = {"id": req_id, "object": "chat.completion.chunk",
                    "created": created, "model": _model_id()}
            e1 = dict(base, choices=[{"index": 0,
                                      "delta": {"role": "assistant"},
                                      "finish_reason": None}])
            yield "data: " + json.dumps(e1, ensure_ascii=True) + "\n\n"
            deltas = []
            for i, tc in enumerate(all_calls):
                deltas.append(dict(tc, index=i))
            e2 = dict(base, choices=[{"index": 0,
                                      "delta": {"tool_calls": deltas},
                                      "finish_reason": None}])
            yield "data: " + json.dumps(e2, ensure_ascii=True) + "\n\n"
            e3 = dict(base, choices=[{"index": 0, "delta": {},
                                      "finish_reason": "tool_calls"}])
            yield "data: " + json.dumps(e3, ensure_ascii=True) + "\n\n"
            yield "data: [DONE]\n\n"

        return Response(_tool_sse(), mimetype="text/event-stream",
                        headers={"Cache-Control": "no-cache",
                                 "X-Accel-Buffering": "no"})
