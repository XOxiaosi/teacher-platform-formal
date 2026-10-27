"""Process-isolated strict verifier. Output remains private to the consuming server."""
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from datetime import datetime

from vendor.qb_i1.publications import (
    ContractError, canonical, digest, fail, publication_key, sha, unpack, MAX_PACKAGE, loads,
)

VERSION = 'c2-i1-validator/2'


def evidence_expiry(evidence):
    """Use the exact I1 Python date grammar; do not reinterpret dates in JS."""
    values = []
    if not isinstance(evidence, list):
        fail('quality', 'qualityEvidence', '检查记录须为数组')
    for item in evidence:
        if not isinstance(item, dict):
            fail('quality', 'qualityEvidence', '检查记录无效')
        if item.get('expiresAt'):
            date = datetime.fromisoformat(item['expiresAt'])
            if date.tzinfo is None:
                fail('quality', 'qualityEvidence.expiresAt', '证据到期日期必须有时区')
            values.append(int(date.timestamp() * 1000))
    return min(values) if values else None


def verify(data, history=False):
    # History only exempts calendar expiry. I1/2, all dependencies, bytes,
    # structure and deterministic SVG remain strict; the server binds this
    # result to an existing authorized publication, never to a new registration.
    payload, envelope, blobs, capabilities = unpack(data, check_expiry=not history, allow_legacy=False)
    return {
        'validatorVersion': VERSION,
        'evidenceExpiresAt': evidence_expiry(payload['qualityEvidence']),
        'payload': payload, 'envelope': envelope, 'capabilities': capabilities,
        'publicationKey': publication_key(payload['questionPublicationRef']),
        'questionDigest': digest(payload['question']),
        'payloadDigest': envelope['payloadDigest'], 'zipDigest': sha(data),
        'resources': payload['resources'],
    }, blobs


def write_verified(zip_path, output_path, history=False):
    target = Path(output_path).absolute()
    if target.exists():
        fail('output_exists', 'output', '输出目录必须不存在')
    if not target.parent.is_dir():
        fail('output_parent', 'output', '输出父目录必须存在')
    with Path(zip_path).open('rb') as stream:
        data = stream.read(MAX_PACKAGE + 1)
    result, blobs = verify(data, history=history)
    staging = Path(tempfile.mkdtemp(prefix='.i1-stage-', dir=target.parent))
    try:
        (staging / 'assets').mkdir()
        files = [(staging / 'payload.json', canonical(result['payload']))]
        files += [(staging / 'assets' / key, blob) for key, blob in blobs.items()]
        for path, content in files:
            with path.open('xb') as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
        # Same-filesystem publication; never merge partial extraction into a target.
        if target.exists():
            fail('output_exists', 'output', '输出目录已存在')
        staging.rename(target)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return result


def main(argv=None):
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    args = sys.argv[1:] if argv is None else argv
    try:
        if args == ['--expiry']:
            data = sys.stdin.buffer.read(MAX_PACKAGE + 1)
            if len(data) > MAX_PACKAGE:
                fail('size', 'qualityEvidence', '证据输入过大')
            print(json.dumps({'evidenceExpiresAt': evidence_expiry(loads(data))}, allow_nan=False))
            return 0
        history = len(args) == 3 and args[2] == '--history'
        if history:
            args = args[:2]
        if len(args) != 2:
            fail('usage', '$', 'python -m validator.cli <zip路径> <新输出目录> [--history]')
        result = write_verified(*args, history=history)
    except ContractError as exc:
        print(json.dumps({'error': exc.detail()}, ensure_ascii=False))
        return 2
    except OSError:
        print(json.dumps({'error': {'code': 'storage', 'field': '$', 'message': '私有输入或暂存文件访问失败'}}))
        return 3
    except Exception as exc:
        # No absolute paths, tokens or payload fragments in unexpected diagnostics.
        print(json.dumps({'error': {'code': 'validation', 'field': '$', 'message': type(exc).__name__}}))
        return 2
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
