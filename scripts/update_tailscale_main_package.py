#!/usr/bin/env python3
"""Auto-update the bundled Tailscale official static amd64 binaries to the
latest stable release, so every firmware build ships the newest main package.

- Query https://pkgs.tailscale.com/stable/?mode=json&os=linux for TarballsVersion.
- Compare to the version committed in tailscale/Makefile (PKG_VERSION).
- If upstream is newer: download the amd64 tgz, replace tailscale/binary/ with the
  fresh static Go binaries, bump PKG_VERSION in the Makefile, and regenerate
  binary/*.sha1 (verified by Build/Prepare at compile time).

Idempotent: if the committed version already matches upstream latest, it does
nothing and exits 0. The surrounding `git add .` commit step in auto_repo.yml
will pick up the changed files.
"""
import json
import os
import re
import subprocess
import sys
import urllib.request
import urllib.error
import tempfile
import tarfile

REPO_ROOT = os.environ.get("REPO_ROOT", ".")
MAKEFILE = os.path.join(REPO_ROOT, "tailscale", "Makefile")
BIN_DIR = os.path.join(REPO_ROOT, "tailscale", "binary")
MANIFEST_URL = "https://pkgs.tailscale.com/stable/?mode=json&os=linux"


def log(msg):
    print(f"[tailscale-autoupdate] {msg}")


def fetch_latest_version():
    req = urllib.request.Request(MANIFEST_URL, headers={"User-Agent": "zxm-autorepo"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.load(r)
    # TarballsVersion is the field the luci-app-tailscale updater itself reads;
    # fall back to the amd64 tarball filename if it's missing.
    ver = data.get("TarballsVersion")
    if not ver:
        m = re.search(r"tailscale_([0-9]+(?:\.[0-9]+)*)_amd64\.tgz", data.get("Tarballs", {}).get("amd64", ""))
        if not m:
            raise RuntimeError("cannot determine latest Tailscale version from manifest")
        ver = m.group(1)
    return ver


def committed_version():
    with open(MAKEFILE) as f:
        text = f.read()
    m = re.search(r"^PKG_VERSION:=(.+)$", text, re.M)
    if not m:
        raise RuntimeError("PKG_VERSION not found in tailscale/Makefile")
    return m.group(1).strip()


def version_tuple(v):
    parts = []
    for p in v.split("."):
        digits = re.match(r"^[0-9]+", p)
        parts.append(int(digits.group()) if digits else 0)
    return tuple(parts)


def download_and_replace(version):
    url = f"https://pkgs.tailscale.com/stable/tailscale_{version}_amd64.tgz"
    log(f"downloading {url}")
    req = urllib.request.Request(url, headers={"User-Agent": "zxm-autorepo"})
    with tempfile.NamedTemporaryFile(suffix=".tgz", delete=False) as tmp:
        tmp_path = tmp.name
    with urllib.request.urlopen(req, timeout=300) as r, open(tmp_path, "wb") as out:
        out.write(r.read())

    # The tgz extracts to tailscale_<ver>_amd64/{tailscale,tailscaled}
    # (older releases used a bin/ prefix; handle both).
    extract_to = {}
    with tarfile.open(tmp_path, "r:gz") as tf:
        for m in tf.getmembers():
            if m.isfile() and m.name.endswith("/tailscale"):
                extract_to["tailscale"] = m
            elif m.isfile() and m.name.endswith("/tailscaled"):
                extract_to["tailscaled"] = m
        if "tailscale" not in extract_to or "tailscaled" not in extract_to:
            raise RuntimeError("expected tailscale + tailscaled binaries not found in tgz")
        for name, member in extract_to.items():
            log(f"extracting {member.name} -> binary/{name}")
            fobj = tf.extractfile(member)
            with open(os.path.join(BIN_DIR, name), "wb") as out:
                out.write(fobj.read())
    os.unlink(tmp_path)

    # chmod +x (the official tgz ships them executable, but be explicit)
    for name in ("tailscale", "tailscaled"):
        p = os.path.join(BIN_DIR, name)
        os.chmod(p, 0o755)


def bump_makefile_version(version):
    with open(MAKEFILE) as f:
        text = f.read()
    new_text, n = re.subn(r"^PKG_VERSION:=[0-9.]+$", f"PKG_VERSION:={version}", text, count=1, flags=re.M)
    if n != 1:
        raise RuntimeError("could not update PKG_VERSION in Makefile")
    with open(MAKEFILE, "w") as f:
        f.write(new_text)
    log(f"bumped PKG_VERSION to {version}")


def write_sha1():
    for name in ("tailscale", "tailscaled"):
        p = os.path.join(BIN_DIR, name)
        out = os.path.join(BIN_DIR, f"{name}.sha1")
        # Standard "<hash>  <filename>" format so `sha1sum -c` works against it
        # (the filename must be inside the .sha1 file, else sha1sum -c finds no target).
        h = subprocess.run(["sha1sum", p], capture_output=True, text=True, check=True).stdout.split()[0]
        with open(out, "w") as f:
            f.write(f"{h}  {name}\n")
        log(f"{name}.sha1 = {h}")
    # Sanity: sha1sum -c must pass against the fresh binaries in binary/
    subprocess.run(
        ["sha1sum", "-c", "tailscale.sha1", "tailscaled.sha1"],
        cwd=BIN_DIR, capture_output=True, text=True, check=True,
    )
    log("SHA1 verification passed")


def main():
    latest = fetch_latest_version()
    committed = committed_version()
    log(f"upstream latest = {latest}, committed = {committed}")

    if version_tuple(latest) <= version_tuple(committed):
        log(f"upstream is not newer than committed ({latest} <= {committed}); nothing to do")
        return 0

    log(f"updating {committed} -> {latest}")
    download_and_replace(latest)
    bump_makefile_version(latest)
    write_sha1()
    log("tailscale main package updated to latest stable")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except urllib.error.URLError as e:
        log(f"network error (non-fatal, keeping committed version): {e}")
        # A transient network failure must not fail the whole auto-sync; the
        # firmware will simply keep the previously committed version.
        sys.exit(0)
