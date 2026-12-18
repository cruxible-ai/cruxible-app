"""Check the console's pinned contract without starting a daemon or rewriting the pin."""

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

API = Path(__file__).resolve().parents[1] / "api"

# Import the requested checkout even when --python points at another environment.
PROBE = """
import json
import sys

sys.path[:0] = sys.argv[1:]
from cruxible_client.contracts.authoring.models import AUTHORING_SDK_CONTRACT_SNAPSHOT_DIGEST
from cruxible_core import __version__
from cruxible_core.server.app import create_app

json.dump({
    "core_version": __version__,
    "sdk_contract_snapshot_digest": AUTHORING_SDK_CONTRACT_SNAPSHOT_DIGEST,
    "openapi": create_app().openapi(),
}, sys.stdout)
"""


def probe(core: Path, python: Path) -> dict:
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch)
        env = {"PATH": os.environ.get("PATH", os.defpath)}
        for name in (
            "HOME",
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
            "XDG_CACHE_HOME",
            "XDG_STATE_HOME",
            "XDG_RUNTIME_DIR",
            "CRUXIBLE_STATE_ROOT",
        ):
            directory = root / name
            directory.mkdir(mode=0o700)
            env[name] = str(directory)
        output = subprocess.check_output(
            [
                python,
                "-I",
                "-B",
                "-c",
                PROBE,
                core / "src",
                core / "packages/cruxible-client/src",
            ],
            env=env,
            cwd=root,
        )
        return json.loads(output)


def openapi_diff(expected: dict, actual: dict) -> str:
    """Summarize changed entries without normalizing any ordered arrays."""
    lines = ["OpenAPI differs from api/openapi.json"]
    for label, old, new in (
        ("paths", expected.get("paths", {}), actual.get("paths", {})),
        (
            "schemas",
            expected.get("components", {}).get("schemas", {}),
            actual.get("components", {}).get("schemas", {}),
        ),
        ("top-level keys", expected, actual),
    ):
        keys = sorted(
            k
            for k in old.keys() | new.keys()
            if k not in old or k not in new or old[k] != new[k]
        )
        if keys:
            lines.append(f"  {label} ({len(keys)}): {', '.join(keys[:8])}")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--print-pin", action="store_true", help="emit GitHub step outputs"
    )
    parser.add_argument("--core-dir", type=Path)
    parser.add_argument(
        "--python", type=Path, help="defaults to CORE_DIR/.venv/bin/python"
    )
    parser.add_argument("--mode", choices=("exact", "minor"), default="exact")
    args = parser.parse_args()

    pin = json.loads((API / "pin.json").read_bytes())
    commit = pin["core_commit"]
    version = pin["core_version"]
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        parser.error("core_commit must be a 40-character lowercase hexadecimal SHA")
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        parser.error("core_version must be MAJOR.MINOR.PATCH")
    if args.print_pin:
        print(f"core_commit={commit}")
        print(f"core_version={version}")
        return
    if not args.core_dir:
        parser.error("--core-dir is required unless using --print-pin")

    core = args.core_dir.resolve(strict=True)
    if args.mode == "exact":
        head = subprocess.check_output(
            ["git", "-C", core, "rev-parse", "HEAD"], text=True
        ).strip()
        if head != commit:
            sys.exit(f"Core HEAD {head} differs from pinned commit {commit}")

    python = args.python.absolute() if args.python else core / ".venv/bin/python"
    actual = probe(core, python)
    observed = actual["core_version"]
    errors = []
    if args.mode == "exact":
        matches = observed == version
    else:
        matches = observed.split(".")[:2] == version.split(".")[:2]
    if not matches:
        errors.append(
            f"Core version {observed} differs from pin {version} ({args.mode} mode)"
        )
    digest = "sdk_contract_snapshot_digest"
    if actual[digest] != pin[digest]:
        errors.append(f"{digest}: expected {pin[digest]}, got {actual[digest]}")
    expected = json.loads((API / "openapi.json").read_bytes())
    if actual["openapi"] != expected:
        errors.append(openapi_diff(expected, actual["openapi"]))
    if errors:
        sys.exit("\n".join(errors))
    print(
        f"Core {observed} matches pin {version} ({args.mode} mode), OpenAPI and SDK digest"
    )


if __name__ == "__main__":
    main()
