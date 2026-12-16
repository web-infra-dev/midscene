export declare const htmlTemplateMaxBytes: number;
export declare function validateHtmlDocument(
  html: string,
  options: { label: string; magicString: string; requireRoot?: boolean },
): string;
export declare function createTemplateModuleManager(options: {
  label: string;
  generator: string;
  exportName: string;
  magicString: string;
  modulePaths: { cjs: string; esm: string };
  templatePath: string;
  validateHtml(html: string): string;
}): {
  render(html: string): { cjs: string; esm: string };
  write(coreDistDir: string, html: string): string[];
  sync(options?: { coreDistDir?: string; templatePath?: string }): string[];
  validate(coreDistDir: string, options?: { templatePath?: string }): void;
};
