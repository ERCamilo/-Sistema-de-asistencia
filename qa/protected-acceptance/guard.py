"""Trusted pack verifier; run from the pinned checkout, never the candidate."""
import argparse, hashlib, json, os, pathlib, shutil, sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
MANIFEST = ROOT / 'qa/protected-acceptance/manifest.json'

def safe(root, name):
    rel = pathlib.PurePosixPath(name)
    if rel.is_absolute() or '..' in rel.parts or not rel.parts:
        raise ValueError(f'Unsafe path: {name}')
    cur = root
    for part in rel.parts:
        cur = cur / part
        if cur.is_symlink():
            raise ValueError(f'Symlink rejected: {cur}')
    return cur

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def load():
    data = json.loads(MANIFEST.read_text())
    if data['schema'] != 1 or not data['files']:
        raise ValueError('Invalid manifest')
    for name, expected in data['files'].items():
        if digest(safe(ROOT, name)) != expected:
            raise ValueError(f'Integrity mismatch: {name}')
    for suite in data['suites'].values():
        for name, count in suite.items():
            if name not in data['files'] or not isinstance(count, int) or count < 1:
                raise ValueError(f'Invalid suite: {name}')
    print(f"Trusted pack: {len(data['files'])} SHA-256 verified files", flush=True)
    return data

def prepare(data, candidate):
    candidate = candidate.resolve()
    if candidate == ROOT or ROOT in candidate.parents or candidate in ROOT.parents:
        raise ValueError('Use separate disposable candidate checkout')
    # Do not execute candidate npm scripts or use candidate test setup.
    for name in data['overlay']:
        if name not in data['files']:
            raise ValueError(f'Unverified overlay: {name}')
        dest = safe(candidate, name)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(safe(ROOT, name), dest)
        if digest(dest) != data['files'][name]:
            raise ValueError(f'Copy mismatch: {name}')
    print('Trusted test/config overlay installed', flush=True)

def result(data, suite, candidate, file):
    expected = data['suites'][suite]
    report = json.loads(file.read_text())
    actual = {}
    for item in report['testResults']:
        name = pathlib.Path(item['name']).relative_to(candidate.resolve()).as_posix()
        if name in actual:
            raise ValueError(f'Duplicate suite: {name}')
        assertions = item['assertionResults']
        if item['status'] != 'passed' or any(a['status'] != 'passed' for a in assertions):
            raise ValueError(f'Failed or skipped assertions: {name}')
        actual[name] = len(assertions)
    if not report['success'] or actual != expected or report['numTotalTests'] != sum(expected.values()):
        raise ValueError(f'Unexpected tests: expected {expected}; got {actual}')
    print(f'{suite}: exact {sum(expected.values())} passed tests, no skips')

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['verify','prepare','result','paths'])
    parser.add_argument('--candidate', type=pathlib.Path)
    parser.add_argument('--suite', choices=['jest','emulator'])
    parser.add_argument('--report', type=pathlib.Path)
    args = parser.parse_args()
    data = load()
    if args.action == 'prepare':
        prepare(data, args.candidate)
    elif args.action == 'result':
        result(data, args.suite, args.candidate, args.report)
    elif args.action == 'paths':
        print('\n'.join(data['suites'][args.suite]))
if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, TypeError) as error:
        sys.exit(str(error))
