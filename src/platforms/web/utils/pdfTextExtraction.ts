import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { mortgagePdfPageText } from '../../../common/utils/pdfTextLayout';
// @ts-ignore Vite resolves the worker URL and emits it as a local build asset.
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export const extractTextFromMortgagePdf = async (file: File): Promise<string> => {
  const task = pdfjsLib.getDocument({ data: await file.arrayBuffer() });
  const pages: string[] = [];
  try {
    const pdf = await task.promise;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push(mortgagePdfPageText(content.items));
    }

    return pages.join('\n\n');
  } finally {
    await task.destroy();
  }
};
