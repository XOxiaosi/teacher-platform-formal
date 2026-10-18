/** Local suggestions are explicitly tentative; DSH may refine them using the
 * actual source text before the teacher saves the classification. */
export function suggestContentClassification(input: { fileName?: string; text?: string }) {
  const corpus = `${input.fileName ?? ''}\n${input.text ?? ''}`.slice(0, 60000);
  const subjectWords: Record<string, RegExp> = {
    物理: /物理|牛顿|欧姆|电流|电压|力学|电磁|热学/, 数学: /数学|函数|方程|几何|代数|概率/,
    语文: /语文|古诗|文言文|阅读理解|作文/, 英语: /英语|English|grammar|vocabulary/i,
    化学: /化学|化合物|元素周期|酸碱|氧化还原/, 生物: /生物|细胞|遗传|生态/,
    历史: /历史|朝代|史料/, 地理: /地理|经纬|气候|地形/,
  };
  const subjects = Object.entries(subjectWords).filter(([, pattern]) => pattern.test(corpus)).map(([subject]) => subject);
  const grade = corpus.match(/(?:[一二三四五六七八九]年级|初[一二三]|高[一二三])/u)?.[0];
  const volume = corpus.match(/必修[一二三123]|选择性必修[一二三123]|[上下]册/u)?.[0];
  const documentType = /试卷|测试|考试|测验/u.test(corpus) ? '试卷'
    : /讲义|知识点|复习资料/u.test(corpus) ? '讲义' : /练习|习题|作业/u.test(corpus) ? '练习' : '其他资料';
  return { suggested: { subject: subjects.length === 1 ? subjects[0] : null, grade: grade ?? null, volume: volume ?? null, documentType,
    tags: [subjects.length === 1 ? subjects[0] : null, grade, volume, documentType].filter((v): v is string => Boolean(v)) },
    candidates: subjects, method: '本地关键词规则建议，未修改资料；缺失字段请根据正文判断，多个学科命中时不自动选定。' };
}
