const Babel = require('@babel/standalone')

module.exports = function (source) {
  return Babel.transform(source, {
    filename: this.resourcePath,
    presets: ['react'],
    plugins: [['transform-typescript', { isTSX: this.resourcePath.endsWith('.tsx') }]],
  }).code
}
