"""Scan tracked dependencies, Git history and Compose images without loading .env."""
import argparse
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from init_env import ROOT, create_env

TRIVY = 'ghcr.io/aquasecurity/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb'
GITLEAKS = 'ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f'


def command(*args, **kwargs):
    return subprocess.run(args, cwd=ROOT, check=True, text=True, **kwargs)


def compose_policy(config):
    for name, service in config['services'].items():
        if service.get('privileged') or service.get('network_mode') == 'host':
            raise RuntimeError(f'{name}: privileged container or host networking')
        for port in service.get('ports', []):
            if name != 'web' or port.get('host_ip') != '127.0.0.1' or port['target'] != 80:
                raise RuntimeError(f'{name}: unexpected published port')
        for volume in service.get('volumes', []):
            if 'docker.sock' in str(volume):
                raise RuntimeError(f'{name}: Docker socket mount')


def main(output, config_only):
    tracked = command('git', 'ls-files', '-z', capture_output=True).stdout.split('\0')
    names = [Path(path).name for path in tracked]
    if any(name == '.env' or (name.startswith('.env.') and not name.endswith('.example'))
           for name in names):
        raise RuntimeError('An environment file is tracked')
    dockerignore = set((ROOT / '.dockerignore').read_text().splitlines())
    if not {'**/.env', '**/.env.*'} <= dockerignore:
        raise RuntimeError('Environment files must be excluded from the Docker build context')

    with tempfile.TemporaryDirectory(prefix='cowhealth-security-') as directory:
        work = Path(directory)
        env_file = work / '.env'
        values = create_env(env_file)
        environment = os.environ | {key: str(value) for key, value in values.items()}
        compose = ['docker', 'compose', '--file', str(ROOT / 'compose.yaml'),
                   '--env-file', str(env_file), '-p', 'cowhealth-security-scan']
        command(*compose, 'config', '-q', env=environment)
        config = json.loads(command(*compose, 'config', '--format', 'json',
                                    env=environment, capture_output=True).stdout)
        compose_policy(config)
        print('PASS Compose and .env policy', flush=True)
        if config_only:
            return

        output.mkdir(parents=True, exist_ok=True)
        output = Path(tempfile.mkdtemp(prefix='scan-', dir=output))
        print(f'Security reports: {output}', flush=True)
        source = work / 'source'
        for path in ('services/go.mod', 'services/go.sum', 'services/ml-service/requirements.txt',
                     'frontend/package-lock.json'):
            target = source / path
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / path, target)
        cache = output.parent / '.trivy-cache'
        cache.mkdir(exist_ok=True)
        trivy = ['docker', 'run', '--rm', '-v', f'{cache}:/cache', '-v', f'{output}:/reports',
                 TRIVY, '--cache-dir', '/cache']
        options = ['--scanners', 'vuln', '--format', 'json', '--no-progress']
        failures = []

        def scan(label, *args):
            try:
                command(*args)
            except subprocess.CalledProcessError:
                failures.append(label)

        scan('Git secrets', 'docker', 'run', '--rm', '-v', f'{ROOT / ".git"}:/repo/.git:ro',
             '-v', f'{ROOT / ".gitleaksignore"}:/gitleaksignore:ro',
             '-v', f'{output}:/reports', '-e', 'GIT_CONFIG_COUNT=1',
             '-e', 'GIT_CONFIG_KEY_0=safe.directory', '-e', 'GIT_CONFIG_VALUE_0=/repo',
             GITLEAKS, 'git', '--redact=100', '--log-opts=--all', '--exit-code=3',
             '--gitleaks-ignore-path=/gitleaksignore',
             '--report-format=json', '--report-path=/reports/secrets.json', '/repo')
        scan('dependencies', *trivy[:3], '-v', f'{source}:/source:ro', *trivy[3:],
             'fs', *options, '--include-dev-deps', '--output', '/reports/dependencies.json', '/source')
        command(*compose, 'pull', '--ignore-buildable', env=environment)
        command(*compose, 'build', env=environment)
        archived = work / 'images'
        archived.mkdir()
        for name, service in config['services'].items():
            image = service.get('image', f'{config["name"]}-{name}')
            command('docker', 'image', 'save', '--output', str(archived / 'image.tar'), image)
            scan(f'image {name}', *trivy[:3], '-v', f'{archived}:/images:ro', *trivy[3:],
                 'image', *options, '--output', f'/reports/image-{name}.json',
                 '--input', '/images/image.tar')
            (archived / 'image.tar').unlink()

        counts = {}
        for path in [output / 'dependencies.json', *output.glob('image-*.json')]:
            if not path.is_file():
                continue
            report = json.loads(path.read_text(encoding='utf-8'))
            for result in report.get('Results') or []:
                for finding in result.get('Vulnerabilities') or []:
                    severity = finding['Severity']
                    counts[severity] = counts.get(severity, 0) + 1
        print(f'Vulnerability counts across scan targets: {counts}', flush=True)
        if failures or counts.get('HIGH') or counts.get('CRITICAL'):
            raise SystemExit(f'Security check failed. Failed scans or secret findings: {failures}. See {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('security-reports'))
    parser.add_argument('--config-only', action='store_true')
    args = parser.parse_args()
    main(args.output.resolve(), args.config_only)
