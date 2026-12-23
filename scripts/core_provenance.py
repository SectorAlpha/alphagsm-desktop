"""Maintainer-only GitHub/Sigstore verification; cryptography stays in official gh."""
import re
import subprocess

GH_VERSION = '2.83.2'
REPOSITORY = 'SectorAlpha/AlphaGSM'
WORKFLOW = REPOSITORY + '/.github/workflows/release.yml'
ISSUER = 'https://token.actions.githubusercontent.com'
REQUIRED_FLAGS = ('--bundle', '--repo', '--signer-workflow', '--source-digest',
                  '--source-ref', '--deny-self-hosted-runners', '--cert-oidc-issuer')


def require_gh():
    try:
        version = subprocess.run(['gh', '--version'], check=True, capture_output=True, text=True, timeout=30)
        help_text = subprocess.run(['gh', 'attestation', 'verify', '--help'], check=True,
                                   capture_output=True, text=True, timeout=30).stdout
        if not re.search(r'^gh version ' + re.escape(GH_VERSION) + r'\b', version.stdout):
            raise ValueError('Use the reviewed GitHub CLI version ' + GH_VERSION)
        if not all(flag in help_text for flag in REQUIRED_FLAGS):
            raise ValueError('GitHub CLI lacks required provenance policy capabilities')
    except (subprocess.SubprocessError, OSError) as error:
        raise ValueError('GitHub provenance verifier is unavailable') from None


def verify_subject(artifact, bundle, *, revision, source_ref, version,
                   repository=REPOSITORY, workflow=WORKFLOW, default_branch='master'):
    # These values originate in reviewed caller policy, never downloaded metadata.
    if (not re.fullmatch('[0-9a-f]{40}', revision or '')
            or source_ref not in ('refs/heads/' + default_branch, 'refs/tags/v' + version)):
        raise ValueError('Untrusted provenance source revision or ref')
    if not artifact.is_file() or artifact.is_symlink() or not bundle.is_file() or bundle.is_symlink():
        raise ValueError('Missing provenance subject or proof')
    require_gh()
    command = ['gh', 'attestation', 'verify', str(artifact), '--bundle', str(bundle),
               '--repo', repository, '--signer-workflow', workflow,
               '--source-digest', revision, '--source-ref', source_ref,
               '--cert-oidc-issuer', ISSUER, '--deny-self-hosted-runners',
               '--predicate-type', 'https://slsa.dev/provenance/v1', '--hostname', 'github.com']
    try:
        subprocess.run(command, check=True, capture_output=True, text=True, timeout=300)
    except (subprocess.SubprocessError, OSError):
        # Never echo provider/verifier stderr or credentials. Never weaken policy on retry.
        raise ValueError('Release provenance verification failed for ' + artifact.name) from None
