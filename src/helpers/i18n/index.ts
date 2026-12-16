import globalContext from '../../mix/global-context'

function i18n<T>(langs: { zh: T; [language: string]: T | undefined }): T {
  return langs[globalContext.langType ?? 'zh'] || langs.zh
}

export default i18n
