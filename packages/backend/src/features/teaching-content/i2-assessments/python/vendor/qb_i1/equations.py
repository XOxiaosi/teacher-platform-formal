"""Bounded LaTeX subset -> editable EQ, with a rendered field-result cache.

Unknown syntax fails explicitly. Mathtext never executes TeX or shell commands.
"""


import io


import re


import threading


from functools import lru_cache


LOCK = threading.Lock()


SYMBOLS = dict(alpha='α', beta='β', gamma='γ', delta='δ', theta='θ', mu='μ',
              pi='π', omega='ω', lambda_='λ', rho='ρ', sigma='σ', phi='φ',
              Delta='Δ', Omega='Ω', times='×', cdot='·', pm='±', le='≤', leq='≤',
              ge='≥', geq='≥', ne='≠', neq='≠', approx='≈', infty='∞', degree='°',
              to='→', rightarrow='→', perp='⊥', parallel='∥')


SYMBOLS['lambda'] = SYMBOLS.pop('lambda_')


SYMBOLS.update(varphi='φ', circ='°', sim='∼')


class Parser:
    def __init__(self, text):
        self.text, self.i, self.depth = text, 0, 0

    def group(self):
        while self.i < len(self.text) and self.text[self.i].isspace():
            self.i += 1
        if self.i >= len(self.text) or self.text[self.i] != '{':
            raise ValueError('公式参数需用花括号包围')
        self.i += 1
        self.depth += 1
        if self.depth > 20:
            raise ValueError('公式嵌套过深')
        value = self.read('}')
        self.depth -= 1
        return value

    def read(self, stop=None):
        out = []
        while self.i < len(self.text):
            ch = self.text[self.i]
            if ch == stop:
                self.i += 1
                return ''.join(out)
            if ch == '{':
                out.append(self.group())
                continue
            self.i += 1
            if ch == '}':
                raise ValueError('公式花括号不配对')
            if ch in '^_':
                scripts = {}
                while True:
                    if ch in scripts:
                        raise ValueError('重复的同类上下标')
                    while self.i < len(self.text) and self.text[self.i].isspace(): self.i += 1
                    if self.i == len(self.text):
                        raise ValueError('公式上下标缺少内容')
                    if self.text[self.i] == '{':
                        scripts[ch] = self.group()
                    elif self.text[self.i].isalnum():
                        scripts[ch] = self.text[self.i]; self.i += 1
                    else:
                        raise ValueError('复杂上下标需用花括号包围')
                    while self.i < len(self.text) and self.text[self.i].isspace(): self.i += 1
                    if self.i == len(self.text) or self.text[self.i] not in '^_': break
                    ch = self.text[self.i]; self.i += 1
                if len(scripts) == 2:
                    out.append('\\s(' + scripts['^'] + ',' + scripts['_'] + ')')
                else:
                    out.append(('\\s\\up(' if '^' in scripts else '\\s\\do(') + next(iter(scripts.values())) + ')')
            elif ch == '\\':
                match = re.match(r'[A-Za-z]+', self.text[self.i:])
                if not match:
                    if self.i < len(self.text) and self.text[self.i] in ',;! ':
                        self.i += 1
                        out.append(' ')
                        continue
                    raise ValueError('不支持的公式转义')
                command = match[0]; self.i += len(command)
                if command in ('frac', 'dfrac', 'tfrac'):
                    top, bottom = self.group(), self.group()
                    out.append('\\f(' + top + ',' + bottom + ')')
                elif command == 'sqrt':
                    out.append('\\r(,' + self.group() + ')')
                elif command in ('mathrm', 'mathit', 'text'):
                    out.append(self.group())
                elif command in ('left', 'right'):
                    pass
                elif command in ('sin', 'cos', 'tan', 'log', 'ln'):
                    out.append(command)
                elif command in SYMBOLS:
                    out.append(SYMBOLS[command])
                else:
                    raise ValueError('暂不支持公式命令：\\' + command)
            elif ch in '(),':
                out.append('\\' + ch)
            elif ch in '$&%#':
                raise ValueError('不支持的公式字符')
            else:
                out.append(ch)
        if stop:
            raise ValueError('公式花括号不配对')
        return ''.join(out)


def eq_code(text):
    if not text.strip() or len(text) > 2000:
        raise ValueError('公式为空或超过2000字符')
    if re.search(r'[\u3400-\u9fff]', text):
        raise ValueError('公式中的中文请移到普通文字，当前公式渲染不能保证中文字形')
    if '/' in re.sub(r'\\(?:mathrm|text)\{[^{}]*\}', '', text):
        raise ValueError('非单位分式请用\\frac{分子}{分母}，单位斜线请放在\\mathrm{...}中')
    return ' EQ ' + Parser(text).read() + ' '


@lru_cache(maxsize=256)
def render_math(text, color='black'):
    if color not in ('black','#008100'): raise ValueError('公式颜色无效')
    from matplotlib import mathtext, rc_context
    from matplotlib.font_manager import FontProperties
    from PIL import Image
    # Parser and renderer must both support the expression, before writing a field.
    code = eq_code(text)
    display = text.replace(r'\dfrac', r'\frac').replace(r'\tfrac', r'\frac')
    display = re.sub(r'\\(le|ge|ne)(?![A-Za-z])', lambda m: {'le':r'\leq','ge':r'\geq','ne':r'\neq'}[m[1]], display)
    with LOCK, rc_context({'mathtext.fontset': 'stix', 'text.usetex': False}):
        prop = FontProperties(size=10.5)
        try:
            width, height, depth, *_ = mathtext.MathTextParser('path').parse('$'+display+'$', dpi=72, prop=prop)
            if width > 470 or height > 100:
                raise ValueError('公式过长或过高，请拆为多行公式')
            buf = io.BytesIO()
            mathtext.math_to_image('$'+display+'$', buf, prop=prop, dpi=240, format='png',color=color)
        except Exception as exc:
            raise ValueError('公式无法保真排版：'+text[:100]) from exc
    raw = buf.getvalue()
    with Image.open(io.BytesIO(raw)) as im:
        width, height = im.width * 72/240, im.height * 72/240
    return code, raw, width, height, depth


MATH = re.compile(r'\\\((.+?)\\\)|\\\[(.+?)\\\]|\$\$(.+?)\$\$|\$([^$\n]+)\$', re.S)
