/**
 * 将 sourceKey 编码为 URL-safe Base64，保证在 Markdown href 中不含特殊字符
 */
export function encodeSourceKey(key: string): string {
  return btoa(encodeURIComponent(key))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/**
 * 解码 URL-safe Base64 的 sourceKey
 */
export function decodeSourceKey(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/')
  const rem = padded.length % 4
  const padding = rem === 0 ? '' : '='.repeat(4 - rem)
  return decodeURIComponent(atob(padded + padding))
}

/**
 * 把文档正文中的引用标记转换为 Markdown 链接。
 *
 * 格式：[^[sourceKey]] — 使用 [^[ 开头、]] 结尾作为唯一定界符。
 * - [^[ 和 ]] 在 CommonMark/GFM 中不构成任何合法语法，冲突概率极低。
 * - 终止符 ]] 使用负向前瞻匹配，sourceKey 中即使含 ] 也能正确解析。
 *
 * 向前兼容旧格式 {{^key}} / {{^数字}}（通过第二段正则处理）。
 */
export function parseCitationMarkers(content: string) {
  // 新格式：[^[sourceKey]]
  let result = content.replace(/\[\^\[((?:(?!\]\]).)*?)\]\]/g, (_, key: string) => {
    const trimmedKey = key.trim()
    const encoded = encodeSourceKey(trimmedKey)
    return `[ref](#__citation__${encoded})`
  })
  // 旧格式向前兼容：{{^key}} / {{^数字}}
  result = result.replace(/\{\{\^((?:(?!\}\}).)*?)\}\}/g, (_, key: string) => {
    const trimmedKey = key.trim()
    const encoded = encodeSourceKey(trimmedKey)
    return `[ref](#__citation__${encoded})`
  })
  return result
}
