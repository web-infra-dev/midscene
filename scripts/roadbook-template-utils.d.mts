export declare const roadbookTemplateMagicString: string;
export declare const roadbookTemplateMaxBytes: number;
export declare const roadbookTemplateModulePaths: {
  cjs: string;
  esm: string;
};
export declare function validateRoadbookHtml(html: string): string;
export declare function renderRoadbookTemplateModules(html: string): {
  cjs: string;
  esm: string;
};
export declare function writeRoadbookTemplateModules(
  coreDistDir: string,
  html: string,
): string[];
export declare function syncCoreRoadbookTemplateModules(options?: {
  coreDistDir?: string;
  roadbookTemplatePath?: string;
}): string[];
export declare function validateCoreRoadbookTemplateModules(
  coreDistDir: string,
  options?: {
    roadbookTemplatePath?: string;
  },
): void;
