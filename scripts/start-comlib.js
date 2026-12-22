const path = require('path');
const ConnectComlibApp = require('mybricks-plugin-connect-comlib-app');

const root = path.resolve(__dirname, '..');
const manifest = process.argv[2] || 'mybricks.json';
const pluginModules = path.dirname(path.dirname(require.resolve('mybricks-plugin-connect-comlib-app')));

new ConnectComlibApp({
  mybricksJsonPath: path.resolve(root, manifest),
  alias: { '@': path.join(root, 'src') },
  webpackConfig: {
    resolveLoader: { modules: ['node_modules', pluginModules] },
    module: {
      rules: [{ test: /\.md$/, use: 'raw-loader' }]
    }
  }
});
