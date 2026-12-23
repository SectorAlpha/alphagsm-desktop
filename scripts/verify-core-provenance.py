#!/usr/bin/env python3
"""Verify an upstream core release subject using the reviewed maintainer policy."""
import argparse
from pathlib import Path
from core_provenance import verify_subject

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('artifact', type=Path)
    parser.add_argument('--bundle', type=Path, required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--version', required=True)
    parser.add_argument('--source-ref', required=True)
    args = parser.parse_args()
    verify_subject(args.artifact, args.bundle, revision=args.revision,
                   version=args.version, source_ref=args.source_ref)
    print('Verified core release provenance for ' + args.artifact.name)
