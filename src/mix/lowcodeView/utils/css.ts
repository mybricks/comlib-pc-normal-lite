const getLazyCss = (lazyCss) => {
  const css = lazyCss?.default?.locals || lazyCss

  if (css && typeof css === 'object') {
    Object.keys(css).forEach((key) => {
      const kebabKey = key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)
      if (kebabKey !== key) {
        css[kebabKey] = css[key]
      }
    })
  }

  return css
}

export { getLazyCss }
