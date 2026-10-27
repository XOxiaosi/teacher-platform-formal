"""I1/2 producer packages with explicit I1/1 historical compatibility.

The validator proves integrity and recorded coverage, never the truth of a review.
See docs/I1.md for the wire format, canonical JSON and trust boundary.
"""




import hashlib


import io


import json


import math




import re






import unicodedata




import zipfile


import zlib




from datetime import datetime, timezone


from decimal import Decimal




CONTRACT = 'I1/2'


LEGACY_CONTRACT = 'I1/1'


CONTROL_VERSION = 'I1-availability/2'


MAX_PACKAGE = 80 * 1024 * 1024


CHECKS = {'structure', 'source', 'transcription', 'figures', 'physics', 'answer', 'isolation', 'concepts'}


REQUIRED = CHECKS - {'answer', 'concepts'}


STATES = {'available', 'withdrawn', 'access_revoked', 'access_restored'}


class ContractError(ValueError):
    def __init__(self, code, field, message):
        super().__init__(message)
        self.code, self.field = code, field

    def detail(self):
        return {'code': self.code, 'field': self.field, 'message': str(self)}


def fail(code, field, message):
    raise ContractError(code, field, message)


def canonical(value):
    """QB-CJSON-1: UTF-8/NFC, sorted keys, decimal numbers, no whitespace."""
    def encode(v):
        if v is None: return 'null'
        if type(v) is bool: return 'true' if v else 'false'
        if isinstance(v, str): return json.dumps(unicodedata.normalize('NFC', v), ensure_ascii=False)
        if type(v) in (int, float):
            if not math.isfinite(v) or abs(v) > 9007199254740991:
                fail('number', '$', '数值须有限且不超过安全整数范围')
            s = format(Decimal(str(v)), 'f')
            if '.' in s: s = s.rstrip('0').rstrip('.')
            return '0' if s == '-0' else s
        if isinstance(v, list): return '[' + ','.join(encode(x) for x in v) + ']'
        if isinstance(v, dict):
            if any(not isinstance(k, str) for k in v): fail('json', '$', '对象键必须是字符串')
            normalized = {unicodedata.normalize('NFC', k): x for k, x in v.items()}
            if len(normalized) != len(v): fail('json', '$', '规范化后键重复')
            return '{' + ','.join(encode(k) + ':' + encode(normalized[k]) for k in sorted(normalized)) + '}'
        fail('json', '$', '不支持的JSON值')
    return encode(value).encode('utf-8')


def sha(data): return hashlib.sha256(data).hexdigest()


def digest(value): return sha(canonical(value))


def now(): return datetime.now(timezone.utc).isoformat()


def loads(data):
    def pairs(items):
        result = {}; normalized = set()
        for k, v in items:
            nk = unicodedata.normalize('NFC', k)
            if nk in normalized: fail('json', '$', 'JSON重复键或NFC规范化后重复键')
            normalized.add(nk)
            result[k] = v
        return result
    try:
        if isinstance(data, bytes): data = data.decode('utf-8')
        if data.startswith('\ufeff'): fail('json', '$', 'UTF-8 BOM不受支持')
        return json.loads(data, object_pairs_hook=pairs,
                          parse_constant=lambda x: fail('json', '$', '非有限数值'))
    except (UnicodeError, json.JSONDecodeError) as exc:
        fail('json', '$', str(exc))


def publication_key(ref): return digest(ref)


def figure_svg(scene):
    """Stable SVG using the existing renderer, removing Matplotlib wall-clock metadata."""
    from .standard_figures import scene_svg
    from lxml import etree
    root = etree.fromstring(scene_svg(loads(canonical(scene))).encode('utf-8'))
    for node in root.xpath('//*[local-name()="metadata"]'):
        node.getparent().remove(node)
    # Matplotlib uses random SVG IDs. Rename each nested SVG's IDs and references
    # in traversal order, without acquiring its non-reentrant renderer lock.
    for index, svg in enumerate([root] + list(root.xpath('.//*[local-name()="svg"]'))):
        nodes = [n for n in svg.iter() if n is svg or not any(a is not svg and a.tag.endswith('}svg') for a in n.iterancestors() if a is not root)] if svg is root else list(svg.iter())
        names = {n.get('id'):f'i1-{index}-{i}' for i,n in enumerate(nodes) if n.get('id')}
        for node in nodes:
            for name,value in list(node.attrib.items()):
                if name == 'id': node.set(name,names[value])
                else:
                    for old,new in names.items():
                        value = value.replace('url(#'+old+')','url(#'+new+')')
                        if value == '#'+old:value='#'+new
                    node.set(name,value)
    return etree.tostring(root, encoding='utf-8')


def dependencies(p):
    q, s = p['question'], p['sourceSnapshot']
    assets = {a['assetId']: a for a in p['resources']}
    def resources(ids):
        return [assets.get(key, {'missing': key}) for key in sorted(set(ids))]
    origin_ids = [s['originalAssetId']] + [x['assetId'] for x in s['pages']] + [x['assetId'] for x in s['locators']]
    parts = {
        'standard': q['standardContent'], 'answer': q['answer'],
        'raw': {k: q[k] for k in ('stem', 'options', 'subitems', 'originalLocator', 'sourceExcerpt', 'visualAssets')},
        'figures': q['standardContent'].get('figures', {}),
        'origin': {'location':{k: s[k] for k in ('sourceRef', 'fileDigest', 'locators')}, 'resources':resources(origin_ids)},
        'source': {'snapshot':s,'resources':resources(origin_ids)},
        'basis': {'records':p['answerBasis'],'resources':resources(x['assetId'] for x in p['answerBasis'])},
        'mapping': {'tags': q['tags'], 'conceptRefs': p['conceptRefs']},
    }
    scopes = {'structure': ['standard'], 'source': ['source'],
              'transcription': ['standard', 'raw', 'origin'],
              'figures': ['figures', 'origin'], 'physics': ['standard', 'answer'],
              'answer': ['answer', 'basis', 'standard'],
              'isolation': ['standard'], 'concepts': ['mapping']}
    if p['contractVersion'] == CONTRACT:
        parts['questionIdentity'] = {'sourceId':q['sourceId'], 'originalNumber':q['originalNumber']}
        for check in ('source', 'transcription', 'answer'):
            scopes[check].append('questionIdentity')
    return {check: {k: digest(parts[k]) for k in keys} for check, keys in scopes.items()}


def validate_payload(p, blobs, at=None, allow_legacy=False):
    """Strict supported structure + asset verification + purpose-specific evidence."""
    try:
        return _validate_payload(p, blobs, at, allow_legacy)
    except ContractError:
        raise
    except (KeyError, TypeError, ValueError, AttributeError, IndexError) as exc:
        fail('schema', '$', '结构无效: ' + str(exc))


def _validate_payload(p, blobs, at, allow_legacy):
    from .standard_document import validate_document
    fields = {'contractVersion', 'producer', 'permissionScope', 'questionRef', 'questionPublicationRef',
              'contentSchemaVersion', 'question', 'sourceSnapshot', 'answerBasis', 'conceptRefs',
              'resources', 'qualityEvidence'}
    if p.get('contractVersion') == LEGACY_CONTRACT and not allow_legacy:
        fail('legacy_contract', 'contractVersion', 'I1/1仅供历史回读；新归档/新用须复核后创建I1/2新发布修订')
    if set(p) != fields or p['contractVersion'] not in (CONTRACT, LEGACY_CONTRACT) or p['contentSchemaVersion'] != 'QB-standard/1':
        fail('unsupported_schema', '$', '不支持的契约、内容结构或字段')
    # Explicit historical validation preserves I1/1 semantics, including defects
    # accepted then. It never authorizes registration or new use (checked separately).
    legacy_history = p['contractVersion'] == LEGACY_CONTRACT
    ref, pub, q, s = p['questionRef'], p['questionPublicationRef'], p['question'], p['sourceSnapshot']
    if set(ref) != {'system', 'id', 'questionRevision'} or set(pub) != set(ref) | {'publicationRevision'}:
        fail('identity', 'questionPublicationRef', '身份字段无效')
    if any(pub[k] != v for k, v in ref.items()) or ref['system'] != p['producer']:
        fail('identity', 'questionPublicationRef', '生产者或题内容身份不一致')
    for name in ('system', 'id'):
        if not isinstance(ref[name], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', ref[name]):
            fail('identity', name, '无效身份')
    for name in ('questionRevision', 'publicationRevision'):
        if type(pub[name]) is not int or pub[name] < 1: fail('identity', name, '修订必须是正整数')
    if not isinstance(p['permissionScope'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', p['permissionScope']):
        fail('scope', 'permissionScope', '缺少资源权限范围')
    if p['conceptRefs'] != []:
        fail('unsupported_concepts', 'conceptRefs', '当前仅支持待核粗标签；正式概念快照适配尚未实现')
    if set(q) != {'sourceId', 'originalNumber', 'originalLocator', 'sourceExcerpt', 'visualAssets', 'stem', 'options', 'subitems', 'tags', 'answer', 'standardContent', 'issues'}:
        fail('unsupported_schema', 'question', '题内容字段不支持')
    if not legacy_history and (not isinstance(q['originalNumber'],str) or not q['originalNumber'].strip()):
        fail('source','question.originalNumber','原题号必须是非空字符串')
    if q['issues']: fail('quality_issue', 'question.issues', '题目仍有未解决疑点')
    doc = q['standardContent']
    if set(doc) - {'version', 'blocks', 'figures', 'layout', 'exam_minutes', 'exam_score', 'section_title'}:
        fail('unsupported_schema', 'standardContent', '未知标准文档字段')
    ids = set()
    for i, block in enumerate(doc['blocks']):
        allowed = {'text': {'id','type','text'}, 'options': {'id','type','items','columns'},
                   'figure': {'id','type','key','width_ratio','alt'},
                   'figure_group': {'id','type','keys','width_ratio'}}.get(block.get('type'))
        if not allowed or set(block) - allowed: fail('unsupported_schema', f'blocks[{i}]', '未知块或属性')
        if not isinstance(block.get('id'), str) or not block['id'] or block['id'] in ids:
            fail('child_identity', f'blocks[{i}].id', '子块ID缺失或重复')
        ids.add(block['id'])
        if block['type'] == 'options':
            for option in block['items']:
                if set(option) != {'id','label','text'} or not option['id'] or option['id'] in ids:
                    fail('child_identity', 'options', '选项ID缺失或重复')
                ids.add(option['id'])
    for item in q['subitems']:
        if set(item) != {'id','blockIds'} or not item['id'] or item['id'] in ids or not item['blockIds']:
            fail('child_identity', 'subitems', '小问ID或正文引用无效')
        ids.add(item['id'])
        if any(b not in {x['id'] for x in doc['blocks']} for b in item['blockIds']):
            fail('ownership', 'subitems.blockIds', '小问脱离本大题')
    for key, scene in doc.get('figures', {}).items():
        if set(scene) - {'question','key','width','height','title','placement','primitives','constraints'}:
            fail('unsupported_schema', 'figures.'+key, '未知场景字段')
        for primitive in scene['primitives']:
            common = {'type','dash','fill','arrow'}
            allowed = {'line':{'x1','y1','x2','y2'}, 'path':{'d'}, 'ellipse':{'x','y','w','h'},
                       'text':{'x','y','w','h','text','font_size','align'},'image':{'x','y','w','h','data'}}.get(primitive.get('type'))
            if allowed is None or set(primitive) - common - allowed:
                fail('unsupported_schema', 'figures.'+key, '未知图元或属性')
    # The existing renderer validates formulas, layout, geometry and supported primitives.
    validate_document(doc)
    if set(s) != {'sourceRef','sourceMetadataRevision','fileDigest','sourceMetadataSnapshot','originalAssetId','pages','locators'}:
        fail('schema', 'sourceSnapshot', '来源快照字段无效')
    if s['sourceRef'] != {'system': p['producer'], 'id': q['sourceId']}:
        fail('source', 'sourceRef', '来源不匹配')
    if type(s['sourceMetadataRevision']) is not int or s['sourceMetadataRevision'] < 1:
        fail('source','sourceMetadataRevision','来源元信息修订必须是正整数')
    meta = s['sourceMetadataSnapshot']
    if not meta.get('title') or (meta.get('kind') in ('handout','lesson') and not meta.get('teacher')):
        fail('source', 'sourceMetadataSnapshot', '缺少资料名或整理教师')
    assets = {}; pdf_page_counts = {}
    for i, asset in enumerate(p['resources']):
        if set(asset) != {'assetId','digest','mime','size','role','dimensions','locator'}:
            fail('resource', f'resources[{i}]', '资源字段无效')
        key = asset['assetId']
        if asset['role'] not in {'original','source_page','question_crop','standard_figure','evidence'}:
            fail('resource', key, '未知资源用途')
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', key) or key in assets:
            fail('resource', f'resources[{i}].assetId', '资源ID无效或重复')
        if not re.fullmatch('[0-9a-f]{64}', asset['digest']): fail('digest', key, '摘要无效')
        data = blobs.get(asset['digest'])
        if data is None: fail('missing_asset', key, '缺少资源')
        if len(data) != asset['size'] or sha(data) != asset['digest']: fail('asset_digest', key, '资源大小或摘要不一致')
        if asset['mime'] == 'image/png':
            from PIL import Image
            with Image.open(io.BytesIO(data)) as im:
                if im.format != 'PNG' or list(im.size) != asset['dimensions']: fail('image', key, '图像尺寸或格式不一致')
                im.verify()
        elif asset['mime'] == 'application/pdf':
            from pypdf import PdfReader
            pdf_page_counts[key] = len(PdfReader(io.BytesIO(data)).pages)
            if not pdf_page_counts[key]: fail('pdf', key, '原卷不可读取')
        elif asset['mime'] == 'application/json': loads(data)
        elif asset['mime'] == 'text/plain': data.decode('utf-8')
        elif asset['mime'] != 'image/svg+xml':
            fail('unsupported_asset', key, '不支持的资源格式')
        assets[key] = asset
    def asset(key, role=None):
        if key not in assets or (role and assets[key]['role'] != role): fail('asset_reference', str(key), '资源引用或用途无效')
        return assets[key]
    original = asset(s['originalAssetId'], 'original')
    if original['digest'] != s['fileDigest']:
        fail('source', 'fileDigest', '原件摘要不一致')
    physical_pages = pdf_page_counts.get(s['originalAssetId'], 1 if original['mime']=='image/png' else 0)
    if not legacy_history and not physical_pages: fail('source','originalAssetId','原件只支持PDF或单页PNG')
    def physical_page(number, field):
        if legacy_history: return  # I1/1 did not enforce actual physical page bounds.
        if type(number) is not int or not 1 <= number <= physical_pages:
            fail('page_out_of_range',field,f'物理页必须位于原件1—{physical_pages}页范围内；印刷页码另存')
    pages = {}
    for i, page in enumerate(s['pages']):
        n = page['page']
        physical_page(n,f'sourceSnapshot.pages[{i}].page')
        if type(n) is not int or n < 1 or n in pages: fail('locator', 'pages', '原页重复或无效')
        asset(page['assetId'], 'source_page'); pages[n] = page
    if not s['locators']: fail('locator', 'locators', '缺少原页定位')
    for i, loc in enumerate(s['locators']):
        physical_page(loc['page'],f'sourceSnapshot.locators[{i}].page')
        bbox = loc['bbox']
        if loc['order'] != i + 1 or loc['page'] not in pages or len(bbox) != 4 or any(type(v) not in (int,float) or not math.isfinite(v) for v in bbox) or not (0 <= bbox[0] < bbox[2] <= 1 and 0 <= bbox[1] < bbox[3] <= 1):
            fail('locator', f'locators[{i}]', '原页区域或顺序无效')
        asset(loc['assetId'], 'question_crop')
    for i, visual in enumerate(q['visualAssets'] if not legacy_history else []):
        physical_page(visual['page'],f'question.visualAssets[{i}].page')
    for key, resource in (assets.items() if not legacy_history else []):
        if resource['locator'] is not None:
            physical_page(resource['locator']['page'],f'resources.{key}.locator.page')
    expected_visuals = [{'assetId':loc['assetId'],'digest':assets[loc['assetId']]['digest'],
                         'page':loc['page'],'bbox':loc['bbox']} for loc in s['locators']]
    if q['visualAssets'] != expected_visuals:
        fail('ownership','question.visualAssets','题内容原图引用与发布定位不一致；改图或定位须增加题修订')
    for key, scene in doc['figures'].items():
        a = asset('figure-' + key, 'standard_figure')
        if a['mime'] != 'image/svg+xml' or blobs[a['digest']] != figure_svg(scene):
            fail('figure_digest', key, '题图资源不是该场景的规范渲染')
    if any(a['mime'] == 'image/svg+xml' and a['assetId'] not in {'figure-'+k for k in doc['figures']} for a in assets.values()):
        fail('unsupported_asset', 'resources', '不接受未经场景重建的SVG')
    answer = q['answer']
    if answer.get('origin') not in {'none','original','web','ai'}: fail('answer', 'answer.origin', '未知答案身份')
    for i, basis in enumerate(p['answerBasis']):
        a = asset(basis['assetId'])
        if basis.get('origin') != answer['origin']: fail('answer', 'answerBasis', '答案依据身份不匹配')
        if basis['origin'] == 'original': physical_page(basis.get('page'),f'answerBasis[{i}].page')
        if basis['origin'] == 'original' and (basis.get('page') not in pages or pages[basis['page']]['assetId'] != basis['assetId']):
            fail('answer', 'answerBasis.page', '答案原页缺失或资源不匹配')
        if 'bbox' in basis:
            box = basis['bbox']
            if not isinstance(box,list) or len(box)!=4 or any(type(v) not in (int,float) or not math.isfinite(v) for v in box) or not (0<=box[0]<box[2]<=1 and 0<=box[1]<box[3]<=1):
                fail('answer','answerBasis.bbox','答案依据区域无效；实际覆盖仍需图文核对')
    expected = dependencies(p)
    checks = {}
    for check in p['qualityEvidence']:
        kind = check['checkType']
        if kind not in CHECKS or kind in checks: fail('quality', 'qualityEvidence', '检查类型未知或重复')
        if check['dependencies'] != expected[kind]: fail('stale_evidence', kind, '证据与当前依赖摘要不一致')
        if check['result'] not in {'passed','pending','failed','not_applicable'}: fail('quality', kind, '未知检查结果')
        for field in ('reviewMethod','actor','checkedAt','limitations'):
            if not check.get(field): fail('quality', kind+'.'+field, '检查记录不完整')
        datetime.fromisoformat(check['checkedAt'])
        if check.get('expiresAt') and datetime.fromisoformat(check['expiresAt']) <= (at or datetime.now(timezone.utc)):
            fail('expired_evidence', kind, '检查证据已过期')
        if check['result'] == 'passed':
            if not check.get('evidenceAssetIds'): fail('quality', kind, '通过检查必须有可恢复证据')
            if kind != 'structure' and check['reviewMethod'] == 'automated_structure':
                fail('quality', kind, '结构校验不能代替内容核对')
        for key in check.get('evidenceAssetIds', []): asset(key, 'evidence')
        checks[kind] = check
    if set(checks) != CHECKS: fail('quality', 'qualityEvidence', '须逐项明确检查结果')
    for kind in REQUIRED:
        if checks[kind]['result'] != 'passed': fail('review_required', kind, '该题检查未通过，退回该题')
    teacher = checks['answer']['result'] == 'passed' and bool(answer.get('text')) and bool(p['answerBasis'])
    if checks['answer']['result'] == 'passed' and not teacher: fail('answer', 'answerBasis', '答案检查通过但缺少答案或依据')
    capabilities = {'student': True, 'teacher': teacher,
                    'conceptRecommendation': checks['concepts']['result'] == 'passed' and bool(p['conceptRefs'])}
    if legacy_history:
        capabilities.update(historicalOnly=True, validationBasis='I1/1-archived-semantics',
                            reviewNotice='仅验证旧契约记录及完整性；可能保留旧语义缺陷，未按I1/2重新审核，不得新用')
    return capabilities


def unpack(data, check_expiry=True, allow_legacy=False):
    if len(data) > MAX_PACKAGE: fail('size', '$', '包超出80MiB限制')
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = z.infolist(); names = [i.filename for i in infos]
            if len(names) > 500 or len(set(names)) != len(names) or sum(i.file_size for i in infos) > MAX_PACKAGE:
                fail('archive', '$', '重复条目或解压大小超限')
            if any(n not in ('payload.json','envelope.json') and not re.fullmatch('assets/[0-9a-f]{64}', n) for n in names):
                fail('archive_path', '$', '未知条目或路径越界')
            p, e = loads(z.read('payload.json')), loads(z.read('envelope.json'))
            if set(e) != {'contractVersion','payloadDigest','transferId'} or e['contractVersion'] != p.get('contractVersion') or not isinstance(e['transferId'], str) or not 1 <= len(e['transferId']) <= 100:
                fail('envelope', '$', '运输信封无效')
            if digest(p) != e['payloadDigest']: fail('payload_digest', '$', '包摘要不一致')
            expected = {'assets/'+a['digest'] for a in p['resources']}
            if set(names) != expected | {'payload.json','envelope.json'}: fail('missing_asset', 'resources', '资源清单与包条目不一致')
            blobs = {n[7:]: z.read(n) for n in expected}
    except ContractError: raise
    except (KeyError, TypeError, ValueError, zipfile.BadZipFile, RuntimeError, zlib.error, EOFError) as exc: fail('archive', '$', str(exc))
    capabilities = validate_payload(p, blobs, at=None if check_expiry else datetime.min.replace(tzinfo=timezone.utc),allow_legacy=allow_legacy)
    return p, e, blobs, capabilities
