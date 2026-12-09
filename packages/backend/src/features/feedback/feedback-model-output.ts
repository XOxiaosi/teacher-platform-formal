/** Reject model protocol fragments at AI save boundaries. Teacher editing remains unrestricted. */
export function hasFeedbackControlMarkup(value: string): boolean {
  const text = value.normalize('NFKC');
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\|\|\s*DSML\s*\|\||<\|[^\n<>]{1,100}\|>|<\/?\s*(?:tool[_:-]?(?:calls?|result|output)|function[_:-]?(?:calls?|result)|invoke|parameter|think|reasoning|analysis|assistant|system)\b/iu.test(text);
}
