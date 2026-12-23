/** 字符数按 Unicode 码点统计，换行符也计入字符数。 */
export default function count(file: string, source: string) {
  if (typeof file !== 'string' || typeof source !== 'string') {
    throw new Error('file 和 source 必须是字符串')
  }

  return {
    file,
    lines: source === '' ? 0 : source.split(/\r\n|\r|\n/).length,
    characters: Array.from(source).length,
  }
}
