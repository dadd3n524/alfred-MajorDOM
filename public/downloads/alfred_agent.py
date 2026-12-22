#!/usr/bin/env python3
"""Agent local Alfred MajorDOM (stdlib Python 3, zero dependance).
Lit ~/.config/alfred-link/agent.env (0600), envoie un heartbeat periodique,
ecrit effective_limits.json et execute les jobs du pool en mode pull.
"""
import argparse
import json
import os
import socket
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_ENV = Path.home() / ".config" / "alfred-link" / "agent.env"
LIMITS_OUT = Path.home() / ".config" / "alfred-link" / "effective_limits.json"
HIGH_LOAD_PCT = 65.0


def load_env(path: Path) -> dict:
    cfg = {}
    if not path.exists():
        raise FileNotFoundError(f"Fichier introuvable: {path}")
    mode = stat.S_IMODE(path.stat().st_mode)
    if mode & 0o077:
        print(f"[warn] Permissions trop larges sur {path} ({oct(mode)}). Recommande: chmod 600 {path}", file=sys.stderr)
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        cfg[k.strip()] = v.strip().strip('"').strip("'")
    return cfg


def is_safe_base_url(url: str) -> bool:
    u = urllib.parse.urlparse(url)
    if u.scheme == "https" and u.netloc:
        return True
    if u.scheme == "http" and u.hostname in ("127.0.0.1", "localhost", "::1"):
        return True
    return False


def is_safe_ollama_url(url: str) -> bool:
    if not url:
        return False
    u = urllib.parse.urlparse(url)
    return u.scheme in ("http", "https") and bool(u.netloc) and not u.username and not u.password


def read_ram_gb() -> float:
    meminfo = Path("/proc/meminfo")
    if meminfo.exists():
        for line in meminfo.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("MemTotal:"):
                kb = int(line.split()[1])
                return round(kb / (1024 * 1024), 1)
    return 0.0


def read_cpu_load_pct(cores: int):
    try:
        load1 = os.getloadavg()[0]
        return round(min(100.0, max(0.0, (load1 / max(1, cores)) * 100.0)), 1)
    except Exception:
        return None


def read_vram_gb() -> float:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.total", "--format=csv,noheader,nounits"],
            stderr=subprocess.DEVNULL, timeout=2
        ).decode("utf-8", errors="ignore").strip().splitlines()
        if out:
            mb = sum(int(x.strip()) for x in out if x.strip().isdigit())
            if mb > 0:
                return round(mb / 1024.0, 1)
    except Exception:
        pass
    try:
        out = subprocess.check_output(
            ["rocm-smi", "--showmeminfo", "vram", "--json"],
            stderr=subprocess.DEVNULL, timeout=2
        ).decode("utf-8", errors="ignore")
        data = json.loads(out)
        total_bytes = 0
        for v in data.values():
            if isinstance(v, dict):
                b = v.get("VRAM Total Memory (B)")
                if b and str(b).isdigit():
                    total_bytes += int(b)
        if total_bytes > 0:
            return round(total_bytes / (1024 ** 3), 1)
    except Exception:
        pass
    return 0.0


def detect_user_idle(idle_threshold_sec: int = 180):
    if os.environ.get("DISPLAY"):
        try:
            ms = int(subprocess.check_output(["xprintidle"], stderr=subprocess.DEVNULL, timeout=2).decode().strip())
            return ms >= idle_threshold_sec * 1000
        except Exception:
            pass
    sid = os.environ.get("XDG_SESSION_ID")
    if sid:
        try:
            val = subprocess.check_output(
                ["loginctl", "show-session", sid, "-p", "IdleHint", "--value"],
                stderr=subprocess.DEVNULL, timeout=2
            ).decode().strip().lower()
            if val == "yes":
                return True
            if val == "no":
                return False
        except Exception:
            pass
    return None


def fetch_ollama_models(ollama_url: str) -> list:
    if not is_safe_ollama_url(ollama_url):
        return []
    try:
        req = urllib.request.Request(ollama_url.rstrip("/") + "/api/tags", method="GET")
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="ignore"))
        return [str(m.get("name", ""))[:80] for m in data.get("models", []) if isinstance(m, dict) and m.get("name")][:20]
    except Exception:
        return []


def write_limits_atomic(effective: dict, server_time: str):
    LIMITS_OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = LIMITS_OUT.with_suffix(".tmp")
    payload = {"updatedAt": server_time, "effective": effective}
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)
    os.replace(str(tmp), str(LIMITS_OUT))


def api_json(base_url: str, token: str, method: str, route: str, body=None, timeout: int = 12) -> dict:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {
        "Authorization": f"Bearer {token}",
        "User-Agent": "alfred-agent/1.1",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(base_url.rstrip("/") + route, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def send_heartbeat(base_url: str, token: str, ollama_url: str, cores: int) -> tuple:
    models = fetch_ollama_models(ollama_url)
    body = {
        "hostname": socket.gethostname()[:64],
        "ollamaUrl": ollama_url,
        "metrics": {
            "cpuCores": cores,
            "cpuThreads": cores,
            "ramGb": read_ram_gb(),
            "vramGb": read_vram_gb(),
            "cpuLoadPct": read_cpu_load_pct(cores),
            "userIdle": detect_user_idle(),
            "models": models,
        },
    }
    return api_json(base_url, token, "POST", "/api/agent/heartbeat", body, timeout=10), models


def run_ollama_job(ollama_url: str, job: dict, local_models: list, cores: int) -> tuple:
    if not is_safe_ollama_url(ollama_url):
        return False, "", "", "OLLAMA_URL non configure sur cet agent"
    req_model = str(job.get("model") or "").strip()
    if not req_model:
        if not local_models:
            return False, "", "", "Aucun modele Ollama local disponible"
        model = local_models[0]
    elif local_models and req_model not in local_models:
        return False, "", req_model, f"Modele absent: {req_model}"
    else:
        model = req_model

    msgs = []
    sys_prompt = str(job.get("system") or "").strip()
    if sys_prompt:
        msgs.append({"role": "system", "content": sys_prompt})
    for m in job.get("messages") or []:
        if isinstance(m, dict) and m.get("content"):
            role = m.get("role") if m.get("role") in ("system", "user", "assistant") else "user"
            msgs.append({"role": role, "content": str(m["content"])})
    if not msgs:
        return False, "", model, "Messages vides"

    max_threads = max(1, min(cores, int(job.get("maxThreads") or 1)))
    max_tokens = max(32, min(2048, int(job.get("maxTokens") or 512)))
    timeout_sec = max(5.0, min(120.0, float(job.get("timeoutMs") or 30000) / 1000.0))

    payload = json.dumps({
        "model": model,
        "messages": msgs,
        "stream": False,
        "options": {"num_thread": max_threads, "num_predict": max_tokens},
    }).encode("utf-8")
    req = urllib.request.Request(
        ollama_url.rstrip("/") + "/api/chat",
        data=payload,
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            out = json.loads(resp.read().decode("utf-8", errors="ignore"))
        content = ""
        if isinstance(out.get("message"), dict):
            content = str(out["message"].get("content") or "")
        if not content and out.get("response"):
            content = str(out["response"])
        return True, content, model, ""
    except Exception as e:
        return False, "", model, str(e)[:180]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", default=str(DEFAULT_ENV))
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--poll-once", action="store_true")
    args = ap.parse_args()

    cfg = load_env(Path(args.env))
    base_url = cfg.get("ALFRED_BASE_URL", "https://alfred-majordom.site").rstrip("/")
    token = cfg.get("AGENT_TOKEN", "")
    ollama_url = cfg.get("OLLAMA_URL", "")
    hb_interval = max(15, min(300, int(cfg.get("HEARTBEAT_INTERVAL_SEC", "30") or "30")))
    poll_interval = max(5, min(60, int(cfg.get("POLL_INTERVAL_SEC", "10") or "10")))
    cores = os.cpu_count() or 1

    if not is_safe_base_url(base_url):
        sys.exit("ALFRED_BASE_URL doit utiliser HTTPS (ou http://127.0.0.1 en local).")
    if not token.startswith("alfred_agt_"):
        sys.exit("AGENT_TOKEN manquant ou invalide dans agent.env.")

    last_hb = 0.0
    last_eff = {}
    cached_models = []

    while True:
        now = time.monotonic()
        try:
            if last_hb == 0.0 or (now - last_hb) >= hb_interval:
                res, cached_models = send_heartbeat(base_url, token, ollama_url, cores)
                last_hb = now
                last_eff = res.get("effective") or {}
                write_limits_atomic(last_eff, res.get("serverTime", ""))
                tag = "ok" if last_eff.get("eligible") else "pause"
                print(
                    f"[{tag}] reason={last_eff.get('reason')} maxThreads={last_eff.get('maxThreads')} "
                    f"budget={last_eff.get('usedSecThisHour', 0)}/{last_eff.get('hourlyBudgetSec', 0)}s "
                    f"weight={last_eff.get('weight', 0)} models={len(cached_models)}",
                    flush=True,
                )
                if args.once and not args.poll_once:
                    break

            if last_eff.get("eligible"):
                poll_res = api_json(base_url, token, "GET", "/api/agent/poll", timeout=10)
                if isinstance(poll_res.get("effective"), dict):
                    last_eff = poll_res["effective"]
                job = poll_res.get("job")
                if job and job.get("id"):
                    load_pct = read_cpu_load_pct(cores)
                    if isinstance(load_pct, (int, float)) and load_pct > HIGH_LOAD_PCT:
                        api_json(base_url, token, "POST", "/api/agent/result", {
                            "jobId": job["id"],
                            "ok": False,
                            "error": "high_local_load",
                        })
                        print(f"[skip] job={job['id']} high_local_load={load_pct}%", flush=True)
                    else:
                        ok, content, used_model, err = run_ollama_job(ollama_url, job, cached_models, cores)
                        res_out = api_json(base_url, token, "POST", "/api/agent/result", {
                            "jobId": job["id"],
                            "ok": ok,
                            "content": content,
                            "model": used_model,
                            "error": err,
                        })
                        print(
                            f"[job] id={job['id']} ok={ok} model={used_model} "
                            f"dur={res_out.get('durationSec', '?')}s",
                            flush=True,
                        )
                    last_hb = 0.0
                if args.poll_once:
                    break
            elif args.poll_once:
                break
        except urllib.error.HTTPError as e:
            print(f"[err] HTTP {e.code}", file=sys.stderr, flush=True)
            if e.code == 401 and (args.once or args.poll_once):
                sys.exit(1)
        except Exception as e:
            print(f"[err] {e}", file=sys.stderr, flush=True)
            if args.once or args.poll_once:
                sys.exit(1)

        elapsed = time.monotonic() - last_hb
        sleep_s = max(1.0, min(poll_interval, hb_interval - elapsed)) if last_eff.get("eligible") else max(5.0, hb_interval - elapsed)
        time.sleep(sleep_s)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
