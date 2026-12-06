#!/usr/bin/env python3
"""Replace FANLINK_SESSION_KEY in /opt/fanlink/.env from a source file.

The source must be either a one-line 'FANLINK_SESSION_KEY=...' file
(like ~/.fanlink-session-key) or a raw key. Never prints the value.
Creates a 600 backup of .env first if requested via --backup.
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import stat
import sys
import tempfile
from pathlib import Path

KEY_NAME = "FANLINK_SESSION_KEY"
ALLOWED_PRINT = {
    "POSTGRES_USER",
    "POSTGRES_DB",
    "BETTER_AUTH_URL",
    "FANLINK_DOMAIN",
    "VITE_AUTH_ENABLED",
    "FANLINK_ENABLE_SEND",
    "FANLINK_ENABLE_MASS_SEND",
    "FANLINK_BROWSER_CHANNEL",
    "FANLINK_BROWSER_SUPERVISOR",
}


def parse_key(text: str) -> str:
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        if line.startswith(KEY_NAME + "="):
            value = line.split("=", 1)[1].strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
                value = value[1:-1]
            return value
        # raw key line with no name
        if re.fullmatch(r"[0-9a-fA-F]{64}|[A-Za-z0-9+/]+=*", line) and "=" not in line:
            return line
    raise SystemExit("source file does not contain FANLINK_SESSION_KEY")


def validate_key(value: str) -> None:
    import base64
    import binascii

    if re.fullmatch(r"[0-9a-fA-F]{64}", value):
        key = bytes.fromhex(value)
    else:
        try:
            key = base64.b64decode(value, validate=True)
        except binascii.Error as exc:
            raise SystemExit("FANLINK_SESSION_KEY is not 32 bytes in hex or base64") from exc
    if len(key) != 32:
        raise SystemExit(f"FANLINK_SESSION_KEY decoded length is {len(key)}, expected 32")


def load_env_lines(path: Path) -> list[str]:
    return path.read_text().splitlines(keepends=True)


def replace_key(lines: list[str], value: str) -> list[str]:
    out: list[str] = []
    found = False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("export " + KEY_NAME + "=") or stripped.startswith(KEY_NAME + "="):
            prefix = "export " if stripped.startswith("export ") else ""
            out.append(f"{prefix}{KEY_NAME}={value}\n")
            found = True
        else:
            out.append(line if line.endswith("\n") else line + "\n")
    if not found:
        out.append(f"{KEY_NAME}={value}\n")
    return out


def atomic_write(path: Path, data: str, mode: int) -> None:
    dir_ = path.parent
    fd, tmp = tempfile.mkstemp(prefix=".env.", dir=dir_)
    try:
        with os.fdopen(fd, "w") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, mode)
        os.chown(tmp, path.stat().st_uid, path.stat().st_gid)
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def summarize(path: Path) -> None:
    for line in path.read_text().splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        k = k.strip()
        if k in ALLOWED_PRINT:
            print(f"{k}={v}")
        elif k == KEY_NAME:
            print(f"{k}=<present len={len(v)}>")
        else:
            print(f"{k}=<present>")


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--env", default="/opt/fanlink/.env")
    p.add_argument("--source", required=True, help="600 file with FANLINK_SESSION_KEY=...")
    p.add_argument("--backup")
    p.add_argument("--delete-source", action="store_true")
    args = p.parse_args()
    env_path = Path(args.env)
    src_path = Path(args.source)
    if not env_path.is_file() or not src_path.is_file():
        raise SystemExit("env or source file missing")
    mode = stat.S_IMODE(env_path.stat().st_mode)
    if mode != 0o600:
        print(f"warning: {env_path} mode is {oct(mode)}, will write 600", file=sys.stderr)
    value = parse_key(src_path.read_text())
    validate_key(value)
    if args.backup:
        bak = Path(args.backup)
        shutil.copy2(env_path, bak)
        os.chmod(bak, 0o600)
        os.chown(bak, env_path.stat().st_uid, env_path.stat().st_gid)
        print(f"backup={bak} mode=600 size={bak.stat().st_size}")
    new_lines = replace_key(load_env_lines(env_path), value)
    atomic_write(env_path, "".join(new_lines), 0o600)
    print(f"updated={env_path} mode=600 size={env_path.stat().st_size}")
    summarize(env_path)
    if args.delete_source:
        os.remove(src_path)
        print(f"deleted_source={src_path}")


if __name__ == "__main__":
    main()
