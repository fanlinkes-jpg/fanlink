#!/usr/bin/env python3
"""Genera deploy/seccomp/chrome.json a partir del perfil seccomp por defecto de Docker.

Base: deploy/seccomp/docker-default.json, copia literal de
https://github.com/moby/profiles/blob/main/seccomp/default.json
(commit 9ee3204f0d0cfa19ca2c6a7b0fcf5a2b353954ae).

Único cambio: permitir clone, unshare y setns sin exigir CAP_SYS_ADMIN, para que
el sandbox de namespaces de Chrome pueda crear su user namespace sin --no-sandbox.
clone3 se deja como en Docker (ENOSYS sin CAP_SYS_ADMIN): glibc y Chrome vuelven a clone.
Uso: python3 deploy/seccomp/build-chrome-json.py
"""
import json
import pathlib

here = pathlib.Path(__file__).resolve().parent
profile = json.loads((here / "docker-default.json").read_text())
profile["syscalls"].append(
    {
        "names": ["clone", "setns", "unshare"],
        "action": "SCMP_ACT_ALLOW",
        "comment": "fanlink: sandbox de namespaces de Chrome (CLONE_NEWUSER/NEWPID/NEWNET) sin CAP_SYS_ADMIN",
    }
)
(here / "chrome.json").write_text(json.dumps(profile, indent="\t") + "\n")
