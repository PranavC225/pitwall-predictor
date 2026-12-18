"""The frozen r3 model is reproducible only on the pinned libraries: fail loudly on anything else."""

import re
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

import sklearn
from packaging.version import Version
from sklearn.linear_model import LogisticRegression

REQUIREMENTS = Path(__file__).resolve().parents[1] / 'requirements.txt'


def test_scikit_learn_is_new_enough_for_the_frozen_model():
    installed = Version(sklearn.__version__)
    assert installed >= Version('1.10'), (
        f'scikit-learn {installed} is installed, but the frozen r3 model needs 1.10 or later: '
        'LogisticRegression(alpha=...) does not exist before 1.10 (1.8 and 1.9 reject it). '
        'Rebuild the image from requirements.txt (docker compose build dev).')
    LogisticRegression(alpha=10.0)


def test_installed_packages_match_the_pins():
    pins = dict(re.findall(r'^([A-Za-z0-9_.-]+)==(\S+)$', REQUIREMENTS.read_text(), re.MULTILINE))
    assert 'scikit-learn' in pins and len(pins) > 10
    wrong = {}
    for name, pinned in pins.items():
        try:
            installed = version(name)
        except PackageNotFoundError:
            installed = None
        if installed != pinned:
            wrong[name] = f'pinned {pinned}, installed {installed}'
    assert not wrong, f'rebuild the image from requirements.txt (docker compose build dev): {wrong}'
