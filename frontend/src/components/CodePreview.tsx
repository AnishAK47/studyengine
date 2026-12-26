import { useMemo } from 'react';
import Prism from 'prismjs';
import 'prismjs/components/prism-clike';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';

interface CodePreviewProps {
  code: string;
  language: 'C' | 'CPP';
}

export function CodePreview({ code, language }: CodePreviewProps) {
  const highlighted = useMemo(() => {
    const langKey = language === 'CPP' ? 'cpp' : 'c';
    const grammar = Prism.languages[langKey] ?? Prism.languages.clike;
    return Prism.highlight(code || '// Code preview will appear here', grammar, langKey);
  }, [code, language]);

  return (
    <div className="overflow-hidden rounded-lg border border-[#E7E5E0] bg-[#FAF9F6] dark:border-[#2E2B27] dark:bg-[#141312]">
      <div className="flex items-center justify-between border-b border-[#E7E5E0] bg-[#F2F0EB] px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-[#57534E] dark:border-[#2E2B27] dark:bg-[#252320] dark:text-[#A39E93]">
        <span>Syntax Preview</span>
        <span>{language === 'CPP' ? 'C++17' : 'C11'}</span>
      </div>
      <pre className="prism-code max-h-60 overflow-auto p-3.5" tabIndex={0}>
        <code dangerouslySetInnerHTML={{ __html: highlighted }} />
      </pre>
    </div>
  );
}
