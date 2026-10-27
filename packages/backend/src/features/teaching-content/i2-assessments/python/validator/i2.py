"""Candidate I2 immutable closure verifier; no network or content logging."""
import base64
import json
import io
import re
import sys
from datetime import datetime, timezone
from vendor.qb_i1.publications import canonical, loads, digest, sha
from validator.cli import verify, evidence_expiry

LIMIT=256*1024*1024
CONTRACT='I2/1-candidate'
UUID=re.compile(r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$')
DIGEST=re.compile(r'^[0-9a-f]{64}$')
def require(v):
    if not v: raise ValueError('invalid I2')
def keys(v,allowed): require(type(v) is dict and set(v)==set(allowed.split()))
def uid(v):return type(v) is str and bool(UUID.fullmatch(v))
def dig(v):return type(v) is str and bool(DIGEST.fullmatch(v))
def integer(v,lo,hi):return type(v) is int and lo<=v<=hi
def date(v):
    require(type(v) is str);d=datetime.fromisoformat(v);require(d.tzinfo is not None);return d

def safe_pdf(data):
    from pypdf import PdfReader
    from pypdf.generic import IndirectObject, DictionaryObject, ArrayObject
    reader=PdfReader(io.BytesIO(data));require(not reader.is_encrypted)
    seen=set();count=0
    forbidden={'/JS','/JavaScript','/Launch','/EmbeddedFiles','/EmbeddedFile','/RichMedia','/RichMediaContent','/RichMediaSettings','/OpenAction','/AA','/URI','/GoToR','/GoToE','/SubmitForm','/ImportData','/XFA','/Movie','/Sound','/Rendition','/3DD','/3DA','/AF','/EF','/RF','/AcroForm','/Collection'}
    actions={'/JavaScript','/Launch','/GoToR','/GoToE','/URI','/SubmitForm','/ImportData','/Thread','/Sound','/Movie','/Rendition','/GoTo3DView','/Hide','/Named','/ResetForm','/SetOCGState','/Trans'}
    subtypes={'/Movie','/Sound','/Screen','/FileAttachment','/Widget','/3D','/RichMedia','/PS'}
    def walk(v):
        nonlocal count
        if isinstance(v,IndirectObject):
            key=(v.idnum,v.generation)
            if key in seen:return
            seen.add(key);v=v.get_object()
        count+=1;require(count<=200000)
        if isinstance(v,DictionaryObject):
            require(not (set(v)&forbidden))
            if v.get('/S') is not None:require(str(v.get('/S')) not in actions)
            require(str(v.get('/Type')) not in ('/Filespec','/EmbeddedFile') and str(v.get('/Subtype')) not in subtypes)
            # /F on a stream is an external file; numeric annotation flags /F
            # are unrelated and remain allowed on passive annotations.
            require(not ('/F' in v and hasattr(v,'get_data')))
            for value in v.values():walk(value)
        elif isinstance(v,ArrayObject):
            for value in v:walk(value)
    walk(reader.trailer)

def validate(pack):
    keys(pack,'payload payloadDigest resources');p=pack['payload']
    keys(p,'contractVersion canonicalVersion producer assessmentRef contentDigest fixedAt rendererRef releaseSnapshot conceptMappings resourceManifest')
    require(p['contractVersion']==CONTRACT and p['canonicalVersion']=='QB-CJSON-1' and p['producer']=='question-bank-c2' and p['rendererRef']=='c2-i2-builder/1')
    require(dig(pack['payloadDigest']) and digest(p)==pack['payloadDigest'])
    ar=p['assessmentRef'];keys(ar,'system id releaseVersion');require(ar['system']==p['producer'] and uid(ar['id']) and integer(ar['releaseVersion'],1,2147483647))
    fixed=date(p['fixedAt']);require(fixed<=datetime.now(timezone.utc))
    s=p['releaseSnapshot'];keys(s,'schemaVersion canonicalVersion draftId draftRevision type title purpose template scoring items totalScoreTenths totalScore')
    require(s['schemaVersion']=='C2-release/1' and s['canonicalVersion']=='QB-CJSON-1' and s['type']=='quiz' and s['purpose']=='scored' and uid(s['draftId']) and integer(s['draftRevision'],1,2147483647))
    require(type(s['title']) is str and 1<=len(s['title'].strip())<=80)
    require(digest(s)==p['contentDigest'])
    require(s['scoring']=={'ruleVersion':'c2-scored-local/1','unit':'tenth','mode':'whole-item'})
    t=s['template'];keys(t,'schemaVersion ref version name rendering layout scoring answers')
    require(t['schemaVersion']=='C2-quiz-template/1' and type(t['ref']) is str and 1<=len(t['ref'])<=100 and integer(t['version'],1,2147483647) and type(t['name']) is str)
    require(t['rendering']=={'web':'c2-fixed-preview/1','math':'katex-0.19.0','standardContent':'QB-standard/1','figureRole':'standard_figure'} and t['layout']=={'itemOrder':'items-array','displayNumbers':'continuous-one-based','answerSpace':{'unit':'ruled-line','min':0,'max':30}} and t['scoring']=={'mode':'whole-item','unit':'tenth','maxScoreTenths':1000} and t['answers']=='separate-on-demand')
    require(type(s['items']) is list and 1<=len(s['items'])<=100)
    require(type(pack['resources']) is list and len(pack['resources'])<=50000)
    blobs={};total=0
    for a in pack['resources']:
        keys(a,'digest bytesBase64');require(dig(a['digest']) and a['digest'] not in blobs and type(a['bytesBase64']) is str)
        data=base64.b64decode(a['bytesBase64'],validate=True);require(base64.b64encode(data).decode()==a['bytesBase64'] and sha(data)==a['digest'])
        total+=len(data);require(total<=160*1024*1024);blobs[a['digest']]=data
    expected={};ids=set();stable=set();score=0;checked={};checked_pdf=set()
    for index,i in enumerate(s['items']):
        keys(i,'itemId sourceDraftItemId stableKey publicationId questionRef questionPublicationRef addedSequence scoreTenths maxScore blankLines subitemScores displayNumber order source classification')
        require(uid(i['itemId']) and i['itemId']==i['sourceDraftItemId'] and i['itemId'] not in ids and uid(i['publicationId']) and i['stableKey'] not in stable)
        ids.add(i['itemId']);stable.add(i['stableKey'])
        require(integer(i['addedSequence'],1,2147483647) and integer(i['scoreTenths'],1,1000) and type(i['maxScore']) in (int,float) and i['maxScore']==i['scoreTenths']/10 and integer(i['blankLines'],0,30) and i['subitemScores']==[] and type(i['displayNumber']) is int and i['displayNumber']==index+1 and type(i['order']) is int and i['order']==index)
        score+=i['scoreTenths'];source=i['source'];keys(source,'mapping payload capabilities');m=source['mapping'];sp=source['payload']
        keys(m,'publicationId sourceId publicationKey scope producer questionDigest payloadDigest zipDigest receipt')
        require(m['publicationId']==i['publicationId'] and type(m['sourceId']) is str and re.fullmatch(r'[a-zA-Z0-9_-]{1,40}',m['sourceId']) and dig(m['zipDigest']) and m['zipDigest'] in blobs)
        if m['zipDigest'] not in checked:checked[m['zipDigest']]=verify(blobs[m['zipDigest']],history=True)
        result,assets=checked[m['zipDigest']]
        require(source['capabilities']==result['capabilities'] and digest(sp)==result['payloadDigest'] and m['payloadDigest']==result['payloadDigest'] and m['questionDigest']==result['questionDigest'] and m['publicationKey']==result['publicationKey'] and sp==result['payload'])
        require(m['scope']==sp['permissionScope'] and m['producer']==sp['producer'] and i['questionRef']==sp['questionRef'] and i['questionPublicationRef']==sp['questionPublicationRef'])
        require(loads(i['stableKey'])==[sp['questionRef']['system'],sp['questionRef']['id']])
        receipt=m['receipt'];keys(receipt,'consumer localPublicationId payloadDigest publicationKey questionPublicationRef questionRef receiptId receivedAt resourceCount status zipDigest')
        require(receipt['consumer']=='question-bank-c2' and receipt['status']=='accepted' and uid(receipt['receiptId']) and date(receipt['receivedAt'])<=fixed and type(receipt['resourceCount']) is int and receipt['resourceCount']==len(sp['resources']) and receipt['questionRef']==i['questionRef'] and receipt['questionPublicationRef']==i['questionPublicationRef'])
        require(receipt['localPublicationId']==m['publicationId'] and receipt['zipDigest']==m['zipDigest'] and receipt['payloadDigest']==m['payloadDigest'] and receipt['publicationKey']==m['publicationKey'])
        cls=i['classification'];keys(cls,'type mappingVersion')
        types={'单选':'single','单选题':'single','多选':'multiple','多选题':'multiple','填空':'fill','填空题':'fill','解答':'written','解答题':'written','计算':'written','计算题':'written'}
        require(cls['mappingVersion']=='c2-types/1' and cls['type'] in ('single','multiple','fill','written') and types.get(sp['question'].get('tags',{}).get('question_type'))==cls['type'])
        knowledge=sp['question'].get('tags',{}).get('knowledge');require(type(knowledge) is list and 1<=len(knowledge)<=20 and all(type(x) is str and 1<=len(x.strip())<=120 for x in knowledge) and len({x.strip() for x in knowledge})==len(knowledge))
        require(source['capabilities'].get('teacher') and type(sp['question'].get('answer',{}).get('text')) is str and sp['question']['answer']['text'].strip() and sp['answerBasis'] and any(e['checkType']=='answer' and e['result']=='passed' for e in sp['qualityEvidence']))
        expiry=evidence_expiry(sp['qualityEvidence']);require(expiry is None or fixed.timestamp()*1000<expiry)
        require(all(date(e['checkedAt'])<=fixed for e in sp['qualityEvidence']))
        def use(d,size,asset,role,mime):
            require(d in blobs and len(blobs[d])==size)
            a=expected.setdefault(d,{'digest':d,'size':size,'uses':[]});require(a['size']==size)
            a['uses'].append({'itemId':i['itemId'],'assetId':asset,'role':role,'mimeType':mime})
        use(m['zipDigest'],len(blobs[m['zipDigest']]),'source-package','teacher-source-package','application/zip')
        for a in sp['resources']:
            require(blobs.get(a['digest'])==assets[a['digest']])
            if a['mime']=='application/pdf' and a['digest'] not in checked_pdf:
                safe_pdf(blobs[a['digest']]);checked_pdf.add(a['digest'])
            use(a['digest'],a['size'],a['assetId'],a['role'],a.get('mimeType',a.get('mime')))
    require(integer(s['totalScoreTenths'],1,100000) and s['totalScoreTenths']==score and type(s['totalScore']) in (int,float) and s['totalScore']==score/10)
    require(set(blobs)==set(expected) and p['resourceManifest']==[expected[d] for d in sorted(expected)])
    require(p['conceptMappings']==[{'itemId':i['itemId'],'status':'unverified','conceptRefs':[]} for i in s['items']])
    return {'payloadDigest':pack['payloadDigest'],'itemIds':[i['itemId'] for i in s['items']],'resourceCount':len(blobs),'rawBytes':total}

if __name__=='__main__':
    try:
        raw=sys.stdin.buffer.read(LIMIT+1);require(len(raw)<=LIMIT);value=loads(raw)
        if sys.argv[1:] == ['canonical']:sys.stdout.buffer.write(canonical(value))
        elif sys.argv[1:] == ['validate']:print(json.dumps(validate(value)))
        else:raise ValueError()
    except (MemoryError, OSError, ImportError):
        print('I2 validator infrastructure unavailable',file=sys.stderr);raise SystemExit(3)
    except Exception:
        print('I2 invalid input',file=sys.stderr);raise SystemExit(1)
