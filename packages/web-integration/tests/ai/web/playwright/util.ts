import fs from 'node:fs';
import path from 'node:path';
import { streamDumpScriptsSync } from '@midscene/core/dump';

export function getLastModifiedReportHTMLFile(dirPath: string) {
  let latestFile = null;
  let latestMtime = 0;

  function traverse(currentPath: string) {
    const files = fs.readdirSync(currentPath);

    files
      .filter((file) => /merged/.test(file))
      .forEach((file) => {
        const filePath = path.join(currentPath, file);
        const stats = fs.statSync(filePath);

        if (stats.isDirectory()) {
          traverse(filePath);
        } else if (
          stats.isFile() &&
          path.extname(file).toLowerCase() === '.html' &&
          !file.toLowerCase().startsWith('latest')
        ) {
          let matched = false;
          if (stats.mtimeMs > latestMtime) {
            streamDumpScriptsSync(filePath, ({ content }) => {
              if (
                /groupDescription":".*\/playwright\/ai-auto-todo/i.test(content)
              ) {
                matched = true;
                return true;
              }
              return false;
            });
          }
          if (matched) {
            latestMtime = stats.mtimeMs;
            latestFile = filePath;
          } else {
            console.log('file not matching', filePath);
          }
        }
      });
  }

  traverse(dirPath);
  return latestFile;
}
