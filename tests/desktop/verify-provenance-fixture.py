"""GitHub-only standard-bundle interoperability; never authorizes a release."""
import base64
import json
import os
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
from core_provenance import verify_subject

root = Path('provenance-fixture')
bundle = root / 'proof.sigstore.json'
revision, source_ref = os.environ['GITHUB_SHA'], os.environ['GITHUB_REF']
repository = 'SectorAlpha/alphagsm-desktop'
workflow = repository + '/.github/workflows/release-trust.yml'
policy = dict(revision=revision, source_ref=source_ref, version='1.2.3',
              repository=repository, workflow=workflow,
              default_branch=source_ref.removeprefix('refs/heads/'))
for name in ('fixture.dat', 'manifest.json'):
    verify_subject(root / name, bundle, **policy)

# These are real cryptographic/policy failures through the official verifier,
# not fake claims that a test workflow has the production release identity.
for field, wrong in [('repository', 'SectorAlpha/AlphaGSM'),
                     ('workflow', repository + '/.github/workflows/desktop-release.yml'),
                     ('revision', '0' * 40), ('source_ref', 'refs/tags/v1.2.3')]:
    rejected = False
    try:
        verify_subject(root / 'fixture.dat', bundle, **{**policy, field: wrong})
    except ValueError:
        rejected = True
    if not rejected:
        raise SystemExit('Verifier accepted incorrect ' + field)
(root / 'fixture.dat').write_bytes(b'changed fixture bytes')
try:
    verify_subject(root / 'fixture.dat', bundle, **policy)
except ValueError:
    pass
else:
    raise SystemExit('Verifier accepted altered subject bytes')
# Public diagnostic only, inspected after both authentic subjects verified.
record = json.loads(bundle.read_text())
statement = json.loads(base64.b64decode(record['dsseEnvelope']['payload'], validate=True))
print('Standard verified subject names:', sorted(subject['name'] for subject in statement['subject']))
print('Correct identity accepted; wrong repository/workflow/source/ref and altered bytes rejected.')
