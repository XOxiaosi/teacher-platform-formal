"""One checked document model for readable questions and editable exports."""


import hashlib


import json


import math


import re


from .equations import MATH, render_math


from .standard_figures import validate_scene, scene_svg


def digest(document):
    payload={k:document[k] for k in ('version','blocks','figures')}
    payload.update({k:document.get(k) for k in ('exam_minutes','exam_score','section_title')})
    if 'layout' in document:payload['layout']=document['layout']
    return hashlib.sha256(json.dumps(payload,ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def validate_document(document):
    if not isinstance(document,dict) or document.get('version')!=1:
        raise ValueError('标准文档版本无效')
    blocks,figures=document.get('blocks'),document.get('figures',{})
    for key in ('exam_minutes','exam_score'):
        if key in document and (type(document[key]) is not int or not 1<=document[key]<=1000):raise ValueError('考试时间或满分无效')
    if 'section_title' in document and (not isinstance(document['section_title'],str) or len(document['section_title'])>200):raise ValueError('题型标题无效')
    if not isinstance(blocks,list) or not 1<=len(blocks)<=100 or not isinstance(figures,dict) or len(figures)>20:
        raise ValueError('标准文档内容无效')
    texts=[]; used=set()
    for b in blocks:
        if not isinstance(b,dict):raise ValueError('标准文档块格式无效')
        if 'width_ratio' in b and (type(b['width_ratio']) not in (int,float) or not math.isfinite(b['width_ratio']) or not .1<=b['width_ratio']<=1):raise ValueError('题图宽度占比无效')
        if b.get('type')=='text': texts.append(b.get('text'))
        elif b.get('type')=='options':
            if type(b.get('columns',1)) is not int or b.get('columns',1) not in (1,2,3,4):raise ValueError('选项列数无效')
            items=b.get('items')
            if not isinstance(items,list) or not 1<=len(items)<=10: raise ValueError('选项数量无效')
            labels=[]
            for item in items:
                label=item.get('label','')
                if not re.fullmatch('[A-J]',label) or label in labels: raise ValueError('选项编号无效或重复')
                labels.append(label); texts.append(item.get('text'))
        elif b.get('type') in ('figure','figure_group'):
            keys=[b.get('key','')] if b['type']=='figure' else b.get('keys',[])
            if not isinstance(keys,list) or not 1<=len(keys)<=4: raise ValueError('题图组无效')
            for key in keys:
                if not isinstance(key,str) or not re.fullmatch('[a-zA-Z0-9_-]{1,80}',key) or key not in figures: raise ValueError('题图引用缺失')
                used.add(key)
        else: raise ValueError('标准文档块类型无效')
    if set(figures)!=used: raise ValueError('存在未放入正文的题图')
    if 'layout' in document:
        layout=document['layout']
        if not isinstance(layout,dict) or not isinstance(layout.get('rows'),list) or not 1<=len(layout['rows'])<=len(blocks):raise ValueError('题目布局无效')
        referenced=[]
        for row in layout['rows']:
            if not isinstance(row,dict):raise ValueError('布局行格式无效')
            indexes,widths=row.get('blocks'),row.get('widths')
            if not isinstance(indexes,list) or not 1<=len(indexes)<=4 or not isinstance(widths,list) or len(widths)!=len(indexes):raise ValueError('布局列数无效')
            if any(type(i) is not int or not 0<=i<len(blocks) for i in indexes):raise ValueError('布局引用无效')
            if any(type(w) not in (int,float) or not math.isfinite(w) or not .1<=w<=1 for w in widths) or abs(sum(widths)-1)>1e-6:raise ValueError('布局宽度占比无效')
            referenced.extend(indexes)
        if sorted(referenced)!=list(range(len(blocks))):raise ValueError('每个正文块必须在布局中出现且仅出现一次')
    count=0
    for text in texts:
        if not isinstance(text,str) or not text.strip() or len(text)>30000: raise ValueError('标准正文为空或过长')
        if '【题图' in text: raise ValueError('题图描述不能代替实际题图')
        if re.search(r'(?:答案|解析|解答|参考答案)\s*[：:]|【\s*(?:答案|解析|解答)\s*】',text):
            raise ValueError('标准题面不能包含答案或解析')
        for match in MATH.finditer(text):
            render_math(next(x for x in match.groups() if x is not None)); count+=1
        if '$' in MATH.sub('',text): raise ValueError('公式分隔符不完整')
    for scene in figures.values():
        validate_scene(scene); scene_svg(scene)
        for p in scene['primitives']:
            if p['type']=='text':
                for match in MATH.finditer(p['text']): render_math(next(x for x in match.groups() if x is not None))
    return {'status':'passed','sha256':digest(document),'equations':count,'figures':len(figures)}
