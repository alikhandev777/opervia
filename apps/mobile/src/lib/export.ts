import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { reportHtml } from './report-html.ts';

export async function sharePdf(name: string, content: string, subtitle: string) {
  if (!(await Sharing.isAvailableAsync()))
    throw new Error('File sharing is unavailable on this device.');
  const { printToFileAsync } = await import('expo-print');
  const result = await printToFileAsync({
    html: reportHtml(name.replaceAll('-', ' '), subtitle, content),
    width: 842,
    height: 595,
  });
  const temporary = new File(result.uri);
  const file = new File(Paths.cache, `${name}-${Date.now()}.pdf`);
  try {
    temporary.move(file);
    await Sharing.shareAsync(file.uri, {
      mimeType: 'application/pdf',
      UTI: 'com.adobe.pdf',
      dialogTitle: name,
    });
  } finally {
    if (file.exists) file.delete();
    if (temporary.exists) temporary.delete();
  }
}

export async function shareCsv(name: string, content: string) {
  if (!(await Sharing.isAvailableAsync()))
    throw new Error('File sharing is unavailable on this device.');
  const file = new File(Paths.cache, `${name}-${Date.now()}.csv`);
  try {
    file.create();
    file.write(`\uFEFF${content}`);
    await Sharing.shareAsync(file.uri, {
      mimeType: 'text/csv',
      UTI: 'public.comma-separated-values-text',
      dialogTitle: name,
    });
  } finally {
    if (file.exists) file.delete();
  }
}
