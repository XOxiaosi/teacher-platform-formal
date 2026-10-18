import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownContent } from './TurnContent';

describe('shared teaching Markdown formula delimiters', () => {
  it('renders both dollar and standard TeX delimiters returned by teaching assistants', () => {
    const { container } = render(<MarkdownContent content={'行内：$R=\\frac{U}{I}$ 与 \\(v=\\frac{s}{t}\\)。\n\n\\[\na=\\sqrt{x^2+y^2}\n\\]'} collapseDuplicates={false} />);
    expect(container.querySelectorAll('.katex')).toHaveLength(3);
    expect(container.querySelectorAll('.katex-display')).toHaveLength(1);
    expect(container.textContent).not.toContain('\\(');
    expect(container.textContent).not.toContain('\\[');
  });

  it('keeps unsafe TeX commands and HTML inert', () => {
    const { container } = render(<MarkdownContent content={'<img src=x onerror="alert(1)"> $\\href{javascript:alert(1)}{点击}$'} collapseDuplicates={false} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
  });
});
