"""The collector is reproducible only on the pinned libraries: fail loudly on anything else."""

import re
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

REQUIREMENTS = Path(__file__).resolve().parents[1] / 'requirements.txt'


def test_installed_packages_match_the_pins():
    pins = dict(re.findall(r'^([A-Za-z0-9_.-]+)==(\S+)$', REQUIREMENTS.read_text(), re.MULTILINE))
    assert 'pyarrow' in pins and len(pins) > 10
    wrong = {}
    for name, pinned in pins.items():
        try:
            installed = version(name)
        except PackageNotFoundError:
            installed = None
        if installed != pinned:
            wrong[name] = f'pinned {pinned}, installed {installed}'
    assert not wrong, f'rebuild the image from requirements.txt (docker compose build dev): {wrong}'
