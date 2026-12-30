const path = require('path');
const ConnectComlibApp = require('mybricks-plugin-connect-comlib-app');

const root = path.resolve(__dirname, '..');
const manifest = process.argv[2] || 'mybricks.json';
const pluginModules = path.dirname(path.dirname(require.resolve('mybricks-plugin-connect-comlib-app')));

new ConnectComlibApp({
  mybricksJsonPath: path.resolve(root, manifest),
  alias: { '@': path.join(root, 'src') },
  webpackConfig: {
    // 与生产构建保持一致，关闭拆包。恢复拆包时注释整个 output 和 optimization 配置块。
    output: {
      asyncChunks: false // 禁止 import() 生成异步分包
    },
    optimization: {
      splitChunks: false, // 禁止公共依赖拆包
      runtimeChunk: false // 禁止单独提取 Webpack runtime
    },
    resolveLoader: { modules: ['node_modules', pluginModules] },
    module: {
      rules: [{ test: /\.md$/, use: 'raw-loader' }]
    }
  }
});
