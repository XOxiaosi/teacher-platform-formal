import { ContentWorkbench, type ContentStudent } from './teaching-content/ContentWorkbench';
import { externalResourceLibraryUrl } from './ResourceLibraryEntry';

export type TeachingContentSection = 'resources' | 'assessments' | 'results';
export function isTeachingContentSection(page: string): page is TeachingContentSection {
  return page === 'resources' || page === 'assessments' || page === 'results';
}
const pages = {
  resources: { title: '教学资料', description: '整理教材、试卷和参考资料，按目录查找与核对原件。' },
  assessments: { title: '测评分析', description: '记录试卷与逐题作答，查看学生得分和知识点表现。' },
  results: { title: '教学成果', description: '查看、修订和导出学情报告与每日练习。' },
};

/** Account, section and student changes reset private editor state. */
export function TeachingContentPage({ section, teacherId, students, initialStudentId, initialDocumentId, initialDocumentVersion }: {
  section: TeachingContentSection; teacherId: string; students: ContentStudent[]; initialStudentId?: string; initialDocumentId?: string; initialDocumentVersion?: number;
}) {
  const student = initialStudentId ? students.find(row => row.id === initialStudentId) : undefined;
  const page = pages[section];
  return <section className="page preview-page teaching-content-page">
    <header className="page-header"><div><h1>{page.title}</h1><p>{page.description}</p></div>
      {student && <a className="button secondary" href={`#/students/${encodeURIComponent(student.id)}`}>返回{student.name}的档案</a>}
    </header>
    {initialStudentId && !student ? <div className="white-card"><p role="alert">当前账号无法找到该学生，请重新选择。</p><a href={`#/${section}`}>查看全部{page.title}</a></div>
      : <ContentWorkbench key={`${teacherId}:${section}:${initialStudentId ?? ''}`} section={section} teacherId={teacherId}
        students={students} initialStudentId={initialStudentId} initialDocumentId={initialDocumentId} initialDocumentVersion={initialDocumentVersion} externalUrl={section === 'resources' ? externalResourceLibraryUrl() : undefined} />}
  </section>;
}
