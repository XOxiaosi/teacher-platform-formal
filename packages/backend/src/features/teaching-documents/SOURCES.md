# 教学文档公共能力来源

职责：给资料库、学情与练习提供可追溯的本地读取、识别队列桥接及下载，并将已保存的讲评课大纲导出为可编辑 PPTX。此模块不生成教案，也不拥有原件存储、账号权限或模型凭据。接口在 `index.ts`；HTTP、确认和持久化由既有平台装配。新文件按压缩包校验、Office/PDF读取、识别桥接和导出职责分开，避免把格式细节混入业务服务。

2026-10-18 核验官方仓库及 npm 发行包，固定版本与发行 integrity 记录在根 `package-lock.json`，未修改第三方源码：

| 组件 | 版本 / 许可 | 官方来源与用途 |
| --- | --- | --- |
| Mozilla PDF.js / pdfjs-dist | 6.4.299 / Apache-2.0 | https://github.com/mozilla/pdf.js ，物理页文本提取；自带本地 CMap、字体和WASM。 |
| @napi-rs/canvas | 1.0.11 / MIT | https://github.com/Brooooooklyn/canvas ，把扫描PDF页渲染成PNG；不作为OCR引擎。 |
| fflate | 0.8.3 / MIT | https://github.com/101arrowz/fflate ，预检限额后读取OOXML和生成DOCX。 |
| fast-xml-parser | 5.11.2 / MIT | https://github.com/NaturalIntelligence/fast-xml-parser ，拒绝DTD/实体后解析Office/MathML；另有节点/深度限额。 |
| PDFKit | 0.20.2 / MIT | https://github.com/foliojs/pdfkit ，分页、表格和PDF输出。 |
| @embedpdf/fonts-sc | 1.0.0 / OFL-1.1 | https://github.com/embedpdf/embed-pdf-viewer/tree/main/packages/fonts/sc ，固定静态NotoSansHans-Regular.otf约8.36MB；发行包约42MB含其余字重，PDF只嵌入用到的字形。字体原作者Adobe/Google，上游LICENSE随npm包保留；不依赖用户字体。 |
| fontkit | 2.0.4 / MIT | https://github.com/foliojs/fontkit ，核实字库覆盖字符并明确提示缺字；与PDFKit采用同一版本。 |
| MathJax | mathjax-full 3.2.2 / Apache-2.0 | https://github.com/mathjax/MathJax-src/tree/3.2.2 ，固定稳定的Node模块API，本地base/ams转SVG/MathML；未引入V4额外完整字库。只编译自包含公式，不加载远端扩展。 |
| SVG-to-PDFKit | 0.1.8 / MIT | https://github.com/alafr/SVG-to-PDFKit ，仅插入本模块MathJax生成的路径SVG；外部图片/文档回调拒绝。 |
| @types/pdfkit / @types/svg-to-pdfkit | 0.17.6 / 0.1.4 / MIT | https://github.com/DefinitelyTyped/DefinitelyTyped ，开发时类型。 |
| KaTeX / @types/katex | 0.19.0 / 0.16.8 / MIT | https://github.com/KaTeX/KaTeX ，由整合负责人接入网页公式渲染；本模块统一安装依赖，未改布局。 |
| PptxGenJS | 4.0.1 / MIT | https://github.com/gitbrent/PptxGenJS ，用本地文本框导出讲评课件，不加载外部资源。保存的学情报告正文不写入课件。 |

MathJax的未启用语音依赖 `speech-rule-engine@4.1.4` 锁定有公告的 xmldom 0.9.10，因此根package对其精确覆盖为 MIT `@xmldom/xmldom@0.9.12`；来源 https://github.com/xmldom/xmldom 。不是执行全库audit fix；既有Prisma、proxy-addr和source-map-js公告由整合负责人评估。

字体选型经真实PDF栅格核验：原评估Fontsource 5.3.1变量及静态WOFF2子集可回读文字但嵌入后部分字形不可绘制，已移除；改用静态OTF后必须重新核验中文、数字、表格与数学向量，不能仅凭文本回读判定可打印。

复用自有 `D:/xiaosi/teaching-resource-library/src/processing.py` 的安全与状态方法：压缩包限额、拒绝宏/外链、扫描页明确未识别、原件保留和失败可重试。该项目是Python/LibreOffice/RapidOCR，未复制其运行环境或访问业务资料；本实现使用Node组件，未改该项目。对标网站未取得源码再利用许可，本模块没有复制其业务源码。

本模块限制：输入25MB、Office解压80MB/2000条/单条12MB、最多100页、250000正文字符。识别队列每份最多5物理页；先预检再交既有加密媒体/账号隔离/预算OCR处理，默认解析不联网。文字层、OCR与正式业务数据分别表达，不把OCR内容直接当成绩写入。Word/PPT图片和复杂二维结构保留核对提示；Word不推测打印页码。DOCX支持常用可编辑OMML（分式、根式、上下标、矩阵）；PDF用向量数学排版。遇不支持公式保留原文并在下载及响应中提示，不返回伪成功。讲评 PPTX 使用统一的文本版式，保留手工改字和调整布局的能力。

合成验证：`tests/functional/teaching-documents.test.ts`、`teaching-document-recognition.test.ts`、`teaching-document-math.test.ts`。真实OCR、教师原件、云服务或模型均未调用。整体检查和发布事实由唯一PROJECT_LOG记录。
