"""Semantic exam figures shared by browser SVG and editable Word VML.

Coordinates are points. Scene data belongs to a question, never to this module.
Arrow tips terminate at the requested endpoint. Editable stealth polygons are
used in VML as LibreOffice omits the legacy stroke's stealth arrow attribute.
"""


import base64


import html


import io


import math


import re


from lxml import etree


from .equations import MATH


GREEN = '008100'


V = 'urn:schemas-microsoft-com:vml'


W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'


def label_bounds(p):
    """Conservative ink box, independent of the much wider editing textbox."""
    from .equations import render_math
    size=p.get('font_size',11)
    match=MATH.fullmatch(p['text'])
    if match:
        _,_,w,h,_=render_math(next(x for x in match.groups() if x is not None))
        w*=size/10.5;h*=size/10.5
    else:
        w=sum(size*(1 if ord(ch)>255 else .68) for ch in p['text'])
        h=size
    if p.get('align')=='center':
        return (p['x']+(p['w']-w)/2,p['y']+(p['h']-h)/2,w,h)
    return p['x'],p['y'],w,h


def line_intersects_box(line,box,gap=0):
    x,y,w,h=box;left,right=x-gap,x+w+gap;top,bottom=y-gap,y+h+gap
    dx=line['x2']-line['x1'];dy=line['y2']-line['y1'];low,high=0.,1.
    for p,q in ((-dx,line['x1']-left),(dx,right-line['x1']),(-dy,line['y1']-top),(dy,bottom-line['y1'])):
        if p==0:
            if q<0:return False
        elif p<0:low=max(low,q/p)
        else:high=min(high,q/p)
        if low>high:return False
    return True


def audit_geometry(scene):
    """Evaluate stored, primitive-referenced physical relationships."""
    from .equations import eq_code
    result=[]; ps=scene['primitives']
    def center(p): return p['x']+p['w']/2,p['y']+p['h']/2
    for i,p in enumerate(ps):
        if p['type']=='line' and p.get('arrow'):
            ok=math.hypot(p['x2']-p['x1'],p['y2']-p['y1'])>=7
            result.append(dict(rule='arrow_endpoint',primitive=i,passed=ok,detail='shaft ends at stealth notch; declared endpoint is arrow tip'))
        if p['type']=='text':
            try:
                for match in MATH.finditer(p['text']):eq_code(next(x for x in match.groups() if x is not None))
                ok=True
            except ValueError:ok=False
            result.append(dict(rule='formula',primitive=i,passed=ok))
    for c in scene.get('constraints',[]):
        a=ps[c['a']];b=ps[c['b']];rule=c['rule'];tol=c.get('tolerance',.2)
        if rule=='label_clearance':
            error=1 if line_intersects_box(b,label_bounds(a),c.get('gap',2)) else 0
            tol=0
        elif rule=='symbol_centered':
            error=math.dist(center(a),center(b))
            if a.get('align')!='center':error+=1
            x,y,w,h=label_bounds(a)
            if w>b['w']-2*c.get('padding',1) or h>b['h']-2*c.get('padding',1):error+=1
        elif rule=='line_starts_at_circle_edge':
            error=abs(math.dist((a['x1'],a['y1']),center(b))-b['w']/2)
            cx,cy=center(b)
            # A boundary start on the far side must not draw through the symbol.
            outward=(a['x1']-cx)*(a['x2']-a['x1'])+(a['y1']-cy)*(a['y2']-a['y1'])
            if outward<0:error+=1
        elif rule=='signed_curvature':
            values=[float(x) for x in re.findall(r'[-+]?\d*\.?\d+',a['d'])]
            if len(values)!=8:raise ValueError('曲率检查要求单段三次贝塞尔曲线')
            points=list(zip(values[::2],values[1::2]))
            def derivatives(t):
                velocity=tuple(3*((1-t)**2*(points[1][j]-points[0][j])+2*(1-t)*t*(points[2][j]-points[1][j])+t*t*(points[3][j]-points[2][j])) for j in (0,1))
                acceleration=tuple(6*((1-t)*(points[2][j]-2*points[1][j]+points[0][j])+t*(points[3][j]-2*points[2][j]+points[1][j])) for j in (0,1))
                return velocity,acceleration
            def cross(t):
                v,acc=derivatives(t);return c.get('sign',1)*(v[0]*acc[1]-v[1]*acc[0])
            # Cross(v,a) is quadratic for a cubic Bezier. Check its exact
            # minimum, including an interior vertex, instead of sampling.
            y0,ym,y1=cross(0),cross(.5),cross(1)
            qa=2*(y1+y0-2*ym);qb=y1-y0-qa
            candidates=[y0,y1]
            if qa>0 and 0<-qb/(2*qa)<1:candidates.append(cross(-qb/(2*qa)))
            v0,_=derivatives(0)
            ok=min(candidates)>1e-6 and v0[0]>0 and abs(v0[1]/v0[0])<=math.tan(math.radians(c.get('initial_max_angle',10)))
            error=0 if ok else 1
        elif rule=='point_on_cubic':
            values=[float(x) for x in re.findall(r'[-+]?\d*\.?\d+',b['d'])]
            t=c['t']; expected=tuple((1-t)**3*values[j]+3*(1-t)**2*t*values[2+j]+3*(1-t)*t*t*values[4+j]+t**3*values[6+j] for j in (0,1))
            error=math.dist(center(a),expected)
        elif rule=='point_on_circle':error=abs(math.dist(center(a),center(b))-b['w']/2)
        elif rule=='circle_tangent_line':
            x,y=center(a);dx=b['x2']-b['x1'];dy=b['y2']-b['y1']
            error=abs(abs(dx*(y-b['y1'])-dy*(x-b['x1']))/math.hypot(dx,dy)-a['w']/2)
        elif rule=='path_joins_circle':
            values=[float(x) for x in re.findall(r'[-+]?\d*\.?\d+',a['d'])]
            error=abs(math.dist(values[-2:],center(b))-b['w']/2)
        elif rule=='connection':
            ia=c.get('end_a',2);ib=c.get('end_b',1)
            error=math.dist((a[f'x{ia}'],a[f'y{ia}']),(b[f'x{ib}'],b[f'y{ib}']))
        elif rule=='parallel_level_ratio':
            baseline=c['baseline'];error=abs(abs((a['y1']-baseline)/(b['y1']-baseline))-c['ratio'])+abs(a['y1']-a['y2'])+abs(b['y1']-b['y2'])
        else:raise ValueError('未知几何约束')
        result.append(dict(rule=rule,passed=error<=tol,error=round(error,6),a=c['a'],b=c['b']))
    return result


def validate_scene(scene):
    def number(value):
        return type(value) in (int,float) and math.isfinite(value) and abs(value)<=2000
    if not all(number(scene.get(k)) and 0<scene[k]<=1000 for k in ('width','height')):
        raise ValueError('题图尺寸无效')
    if not isinstance(scene.get('primitives'),list) or len(scene['primitives'])>500:
        raise ValueError('题图对象数量无效')
    for p in scene['primitives']:
        if p['type'] not in ('line', 'path', 'ellipse', 'text', 'image'):
            raise ValueError('不支持的题图对象')
        keys=('x1','y1','x2','y2') if p['type']=='line' else ('x','y','w','h') if p['type'] in ('text','image','ellipse') else ()
        if not all(number(p.get(k)) for k in keys) or any(p[k]<=0 for k in keys if k in ('w','h')):
            raise ValueError('题图坐标无效')
        if p.get('arrow') not in (None,'end','both'):
            raise ValueError('箭头类型无效')
        if p['type']=='text' and (not isinstance(p.get('text'),str) or len(p['text'])>300):
            raise ValueError('题图标签无效')
        if p['type']=='text' and (p.get('align') not in (None,'center') or not number(p.get('font_size',11)) or not 4<=p.get('font_size',11)<=32):
            raise ValueError('题图标签对齐或字号无效')
        if p['type'] == 'image':
            from PIL import Image
            data=p.get('data','')
            if not isinstance(data,str) or not data.startswith('data:image/png;base64,') or len(data)>2000000:
                raise ValueError('仅接受内嵌PNG情境照片')
            try:
                raw=base64.b64decode(data.split(',',1)[1],validate=True)
                with Image.open(io.BytesIO(raw)) as image:
                    if image.format!='PNG' or image.width*image.height>4000000: raise ValueError('照片尺寸过大')
                    image.verify()
            except Exception as exc: raise ValueError('照片数据无效') from exc
        if p['type'] == 'path' and re.search(r'[^MLCZmlcz\d\s.,+\-]', p['d']):
            raise ValueError('曲线路径仅支持M/L/C/Z')
        if p['type']=='path' and (len(p['d'])>10000 or any(not number(float(v)) for v in re.findall(r'[-+]?\d*\.?\d+',p['d']))):
            raise ValueError('曲线坐标无效')
    if any(not r['passed'] for r in audit_geometry(scene)):
        raise ValueError('题图接触/连接/箭头/公式自检未通过')
    return scene


def _svg_text(p):
    from matplotlib import mathtext, rc_context
    from matplotlib.font_manager import FontProperties
    from .equations import LOCK, eq_code
    text=p['text']; match=MATH.fullmatch(text)
    if match:
        formula=next(x for x in match.groups() if x is not None)
        eq_code(formula)
        buf=io.BytesIO()
        with LOCK, rc_context({'mathtext.fontset':'stix','svg.fonttype':'path'}):
            mathtext.math_to_image('$'+formula+'$',buf,prop=FontProperties(size=p.get('font_size',11)),format='svg',color='#'+GREEN)
        root=etree.fromstring(buf.getvalue())
        root.set('x',str(p['x']));root.set('y',str(p['y']))
        # Convert physical dimensions to scene coordinate units.
        for dim in ('width','height'): root.set(dim,root.get(dim).replace('pt',''))
        return etree.tostring(root,encoding='unicode')
    if MATH.search(text): raise ValueError('题图标签须分开存储数学与文字')
    size=p.get('font_size',11)
    if p.get('align')=='center':
        return f'<text x="{p["x"]+p["w"]/2}" y="{p["y"]+p["h"]/2}" text-anchor="middle" dominant-baseline="central" fill="#{GREEN}" font-size="{size}" font-family="Cambria,SimSun,serif">{html.escape(text)}</text>'
    return f'<text x="{p["x"]}" y="{p["y"]+size}" fill="#{GREEN}" font-size="{size}" font-family="Cambria,SimSun,serif">{html.escape(text)}</text>'


def scene_svg(scene):
    validate_scene(scene)
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {scene["width"]} {scene["height"]}" role="img" aria-label="{html.escape(scene.get("title","题图"),quote=True)}">']
    for p in scene['primitives']:
        kind = p['type']; style = f'stroke="#{GREEN}" stroke-width="0.65" fill="none"'
        if p.get('dash'): style += ' stroke-dasharray="3 3"'
        if p.get('fill'): style = style.replace('fill="none"', 'fill="#FFC000" fill-opacity=".25"')
        if kind == 'text': out.append(_svg_text(p))
        elif kind == 'image': out.append(f'<image x="{p["x"]}" y="{p["y"]}" width="{p["w"]}" height="{p["h"]}" href="{p["data"]}"/>')
        elif kind == 'ellipse': out.append(f'<ellipse cx="{p["x"]+p["w"]/2}" cy="{p["y"]+p["h"]/2}" rx="{p["w"]/2}" ry="{p["h"]/2}" {style}/>')
        elif kind == 'path': out.append(f'<path d="{p["d"]}" {style}/>')
        elif kind == 'line':
            x1,y1,x2,y2=(p[k] for k in ('x1','y1','x2','y2'))
            dx,dy=x2-x1,y2-y1; length=math.hypot(dx,dy)
            if not length: continue
            ux,uy=dx/length,dy/length
            def arrow(x,y,dx,dy):
                pts=[(x,y),(x-5*dx+2*dy,y-5*dy-2*dx),(x-3.5*dx,y-3.5*dy),(x-5*dx-2*dy,y-5*dy+2*dx)]
                return '<polygon points="'+' '.join(f'{a},{b}' for a,b in pts)+f'" fill="#{GREEN}"/>'
            a=p.get('arrow')
            sx,sy=(x1+3.5*ux,y1+3.5*uy) if a=='both' else (x1,y1)
            ex,ey=(x2-3.5*ux,y2-3.5*uy) if a in ('end','both') else (x2,y2)
            out.append(f'<line x1="{sx}" y1="{sy}" x2="{ex}" y2="{ey}" {style}/>')
            if a in ('end','both'): out.append(arrow(x2,y2,ux,uy))
            if a=='both': out.append(arrow(x1,y1,-ux,-uy))
    return ''.join(out)+'</svg>'
