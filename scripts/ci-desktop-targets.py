#!/usr/bin/env python3
"""Select fixed native desktop runners without importing application code."""
import json
import os
from pathlib import Path
import sys

TARGETS = (
    ('linux-x86_64', 'ubuntu-24.04'),
    ('linux-aarch64', 'ubuntu-24.04-arm'),
    ('windows-x86_64', 'windows-2025'),
    ('windows-aarch64', 'windows-11-arm'),
    ('macos-x86_64', 'macos-15-intel'),
    ('macos-aarch64', 'macos-15'),
)


def make_matrix(event_name, target='all', *, real_tf2=False, publish_draft=False):
    if event_name != 'workflow_dispatch':
        target, real_tf2, publish_draft = 'all', False, False
    target = target or 'all'
    known = dict(TARGETS)
    if target != 'all' and target not in known:
        raise ValueError('Choose a supported native desktop target')
    if publish_draft and target != 'all':
        raise ValueError('Draft publication requires all six desktop targets')
    if real_tf2 and target not in ('all', 'linux-x86_64'):
        raise ValueError('Real TF2 validation requires the Linux x64 target')
    return {'include': [{'target': name, 'os': runner} for name, runner in TARGETS
                        if target == 'all' or name == target]}


def _flag(value):
    if value in ('', 'false'):
        return False
    if value == 'true':
        return True
    raise ValueError('Workflow boolean inputs must be true or false')


def main():
    try:
        matrix = make_matrix(
            os.environ.get('GITHUB_EVENT_NAME', 'workflow_dispatch'),
            os.environ.get('INPUT_VALIDATION_TARGET', 'all'),
            real_tf2=_flag(os.environ.get('INPUT_REAL_TF2', '')),
            publish_draft=_flag(os.environ.get('INPUT_PUBLISH_DRAFT', '')),
        )
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 2
    serialized = json.dumps(matrix, separators=(',', ':'))
    output = os.environ.get('GITHUB_OUTPUT')
    if output:
        with Path(output).open('a', encoding='utf-8') as stream:
            stream.write('matrix=' + serialized + '\n')
    print(serialized)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
