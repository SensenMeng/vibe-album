#!/usr/bin/env python3
"""Install the same versioned source directory behind the three local entries."""

import argparse
import hashlib
import json
import os
import shutil
import tempfile
import uuid
from pathlib import Path


project = Path(__file__).resolve().parents[1]
home = Path.home()
support = home / "Library/Application Support/Vibe Album"
runtime = support / "runtime"
current = runtime / "current"
version = json.loads((project / "package.json").read_text())["version"]


def replace_link(path, target):
    temporary = path.parent / (".vibe-album-" + uuid.uuid4().hex)
    temporary.symlink_to(target)
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def fingerprint(directory, additional):
    digest = hashlib.sha256()
    for file in sorted(directory.rglob("*")):
        if file.is_file():
            digest.update(file.relative_to(directory).as_posix().encode())
            digest.update(bytes(1))
            digest.update(hashlib.sha256(file.read_bytes()).digest())
    for file in additional:
        if file.is_file():
            digest.update(file.name.encode())
            digest.update(hashlib.sha256(file.read_bytes()).digest())
    return digest.hexdigest()[:16]


def check_alias(alias, target):
    if alias.is_symlink():
        if os.readlink(alias) == str(target):
            return
        raise SystemExit(f"Unexpected existing link: {alias}")
    if not alias.is_dir() or not (alias / "gallery.js").is_file():
        raise SystemExit(f"Existing Vibe Album entry not found: {alias}")


def install(aliases, config, native):
    if current.exists() and not current.is_symlink():
        raise SystemExit(f"Expected a version link at {current}")
    target = current / "src"
    for alias in aliases:
        check_alias(alias,target)
    name = version + "-" + fingerprint(project / "src", [config, native / "Contents/MacOS/Vibe Album"])
    releases = runtime / "versions"
    release = releases / name
    releases.mkdir(mode=0o700,parents=True,exist_ok=True)
    if not release.exists():
        with tempfile.TemporaryDirectory(prefix=".stage-",dir=releases) as staging:
            content = Path(staging) / name
            shutil.copytree(project / "src",content / "src")
            if native.is_dir():
                shutil.copytree(native,content / "native/Vibe Album.app",symlinks=True)
            if config.is_file():
                shutil.copy2(config,content / "config.local.json")
                (content / "config.local.json").chmod(0o600)
            os.rename(content,release)

    previous = os.readlink(current) if current.is_symlink() else None
    backup_root = runtime / "backups" / uuid.uuid4().hex
    moved = []
    try:
        replace_link(current,release)
        for index,alias in enumerate(aliases):
            if alias.is_symlink():
                continue
            backup_root.mkdir(mode=0o700,parents=True,exist_ok=True)
            backup = backup_root / f"{index}-src"
            os.rename(alias,backup)
            moved.append((alias,backup))
            replace_link(alias,target)
        for alias in aliases:
            if alias.resolve(strict=True) != release / "src":
                raise RuntimeError(f"Entry does not resolve to the shared runtime: {alias}")
    except Exception:
        for alias,backup in reversed(moved):
            if alias.is_symlink():
                alias.unlink()
            os.rename(backup,alias)
        if previous is None:
            current.unlink(missing_ok=True)
        else:
            replace_link(current,previous)
        raise
    print(release)
    if moved:
        (backup_root / "paths.json").write_text(json.dumps({str(backup):str(alias) for alias,backup in moved}))
        print(f"Previous sources: {backup_root}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("codex_plugin",type=Path,help="Installed Codex MCP plugin directory")
    parser.add_argument("antigravity_plugin",type=Path,help="Installed Antigravity plugin directory")
    args = parser.parse_args()
    aliases = [support / "Codex Auto Start/src",args.codex_plugin / "src",args.antigravity_plugin / "src"]
    native = project / "native/Vibe Album.app"
    config = project / "config.local.json"
    if not config.is_file():
        config = support / "Codex Auto Start/config.local.json"
    os.umask(0o077)
    install(aliases,config,native)


if __name__ == "__main__":
    main()
