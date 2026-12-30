const fs = require('fs');
const path = require('path');
const webpack = require('webpack');

const root = path.resolve(__dirname, '..');
const manifestPath = path.resolve(root, process.argv[2] || 'mybricks.json');
const manifest = require(manifestPath);
const pkg = require('../package.json');
// Reuse the generator and loaders already installed by the development command.
const pluginRoot = path.dirname(require.resolve('mybricks-plugin-connect-comlib-app'));
const pluginModules = path.dirname(pluginRoot);
const fromPlugin = name => require(require.resolve(name, { paths: [pluginRoot] }));
const generate = fromPlugin('generate-mybricks-component-library-code');
const { merge } = fromPlugin('webpack-merge');
const name = manifest.name || pkg.description;
const version = manifest.version || pkg.version;
const externals = { react: 'React', 'react-dom': 'ReactDOM' };
for (const { name, library, urls } of manifest.externals || []) {
  if (name && library && Array.isArray(urls)) externals[name] = library;
}

// The old proposal plugins have been promoted to transform plugins in the
// installed Babel version. Keep their individual loose options and the original
// preset-env defaults. Resolve them from preset-env's dependency directory.
function webpackConfig(entry, outputPath) {
  const configPath = typeof manifest.webpackConfig === 'string'
    ? manifest.webpackConfig : manifest.webpackConfig?.prod;
  const custom = configPath ? require(path.resolve(root, configPath)) : {};
  const presetRoot = path.dirname(require.resolve('@babel/preset-env/package.json'));
  const renamedPlugins = new Set([
    '@babel/plugin-proposal-class-properties',
    '@babel/plugin-proposal-private-methods',
    '@babel/plugin-proposal-private-property-in-object'
  ]);
  const rules = (custom.module?.rules || []).map(rule => ({
    ...rule,
    use: Array.isArray(rule.use) ? rule.use.map(loader => {
      if (loader.loader !== 'babel-loader' || !loader.options?.plugins) return loader;
      return {
        ...loader,
        options: {
          ...loader.options,
          plugins: loader.options.plugins.map(plugin => {
            if (!Array.isArray(plugin) || !renamedPlugins.has(plugin[0])) return plugin;
            const [name, ...options] = plugin;
            return [require.resolve(name.replace('plugin-proposal-', 'plugin-transform-'), { paths: [presetRoot] }), ...options];
          })
        }
      };
    }) : rule.use
  }));
  return getWebpackConfig({ entry, outputPath, externals: [externals] }, {
    ...custom, module: { ...custom.module, rules }
  });
}

function getWebpackConfig({ entry, output = {}, outputPath, externals = [] }, webpackMergeConfig) {
  let rules = [
    {
      test: /\.jsx?$/,
      use: [
        {
          loader: 'babel-loader',
          options: {
            presets: [
              '@babel/preset-env',
              '@babel/preset-react'
            ],
            cacheDirectory: true
          }
        }
      ]
    },
    {
      test: /\.tsx?$/,
      use: [
        {
          loader: 'babel-loader',
          options: {
            presets: [
              '@babel/preset-env',
              '@babel/preset-react'
            ],
            cacheDirectory: true
          }
        },
        {
          loader: 'ts-loader',
          options: {
              silent: true,
              transpileOnly: true,
          },
        },
      ]
    },
    {
      test: /\.css$/i,
      use: ['style-loader', 'css-loader'],
      sideEffects: true
    },
    {
      test: /^(?!.*\.lazy\.less$).*\.less$/i,
      use: [
        {
          loader: 'style-loader',
          options: {attributes: {title: 'less'}}
        },
        {
          loader: 'css-loader',
          options: {
            modules: {
              localIdentName: '[local]-[hash:5]'
            }
          }
        },
        {
          loader: 'less-loader',
          options: {
            lessOptions: {
              javascriptEnabled: true
            },
          },
        }
      ],
      exclude: /node_modules/
    },
    {
      test: /^(?!.*\.lazy\.less$).*\.less$/i,
      use: [
        {
          loader: 'style-loader',
          options: {attributes: {title: 'less'}}
        },
        {
          loader: 'css-loader',
          options: {
            modules: {
              localIdentName: '[local]'
            }
          }
        },
        {
          loader: 'less-loader',
          options: {
            lessOptions: {
              javascriptEnabled: true
            },
          },
        }
      ],
      include: /node_modules/
    },
    {
      test: /\.lazy.less$/i,
      use: [
        {
          loader: 'style-loader',
          options: {
            injectType: "lazyStyleTag",
            insert: function insertIntoTarget(element, options) {
              (options.target || document.head).appendChild(element)
            },
          },
        },
        {
          loader: 'css-loader',
          options: {
            modules: {
              localIdentName: '[local]-[hash:5]'
            }
          }
        },
        {
          loader: 'less-loader',
          options: {
            lessOptions: {
              javascriptEnabled: true,
            }
          }
        }
      ]
    },
    {
      test: /\.(gif|png|jpe?g|webp|svg|woff|woff2|eot|ttf)$/i,
      use: [
        {
          loader: 'url-loader',
          options: {
            esModule: false,
          },
        }
      ]
    },
    {
      test: /\.d.ts$/i,
      use: [{ loader: 'raw-loader' }]
    },
    {
      test: /\.(xml|txt|html|cjs|theme)$/i,
      use: [{ loader: 'raw-loader' }]
    }
  ];

  let mergeRules = webpackMergeConfig?.module?.rules;
  if (Array.isArray(mergeRules)) {
    if (entry.rt) {
      // 运行时代码
      // 删除默认的less
      const mergeRuleTestStrs = [];
      mergeRules.forEach(({ test }) => {
        const testStr = test.toString();
        if (testStr.includes('.less')) {
          mergeRuleTestStrs.push('.less');
        }
      });
      rules = rules.filter(({ test }) => {
        return !mergeRuleTestStrs.find((mergeTest) => test.toString().includes(mergeTest));
      });
    } else {
      // 编辑时代码
      // 删除传入的less
      mergeRules = webpackMergeConfig.module.rules.filter(({ test }) => {
        return !test.toString().includes('.less');
      });
    }
  }

  if (!Array.isArray(mergeRules)) {
    mergeRules = [];
  }

  return merge({...webpackMergeConfig, module: {...webpackMergeConfig.module, rules: mergeRules }}, {
    context: root,
    mode: 'production',
    entry,
    output: Object.assign({
      path: outputPath,
      filename: '[name].js',
      // 禁止 import() 生成异步分包，确保内嵌到 rtCom.js 的运行时代码可独立执行。
      // 恢复拆包时，注释下一行及下方整个 optimization 配置块。
      asyncChunks: false,
      libraryTarget: 'umd',
      library: 'MybricksComDef'
    }, output),
    // 禁止提取公共依赖和 Webpack 运行时代码，恢复拆包时注释整个配置块。
    optimization: {
      splitChunks: false, // 禁止公共依赖拆包
      runtimeChunk: false // 禁止单独提取 Webpack runtime
    },
    resolve: {
      alias: {},
      extensions: ['.js', '.jsx', '.ts', '.tsx'],
    },
    resolveLoader: { modules: [path.join(root, 'node_modules'), pluginModules] },
    externals,
    module: {
      rules
    }
  });
}

function compile(entry, outputPath) {
  return new Promise((resolve, reject) => {
    webpack(webpackConfig(entry, outputPath), (error, stats) => {
      if (error) return reject(error);
      console.log(stats.toString({ colors: process.stdout.isTTY, assets: false, modules: false, chunks: false }));
      if (stats.hasErrors()) return reject(new Error('Webpack 编译失败'));
      resolve();
    });
  });
}

async function build() {
  const tempRoot = path.join(root, '.temp');
  fs.mkdirSync(tempRoot, { recursive: true });
  const temp = fs.mkdtempSync(path.join(tempRoot, 'build-'));
  const output = path.join(temp, 'dist');
  const dist = path.join(root, 'dist');
  try {
    const { editCode, runtimeCode, components } = generate({
      name, version, mybricksJsonPath: manifestPath
    }, { useTestComponentLibrary: false, collectionStyleTags: true });
    const edit = path.join(temp, 'edit.js');
    const rt = path.join(temp, 'rt.js');
    fs.writeFileSync(edit, editCode);
    fs.writeFileSync(rt, runtimeCode);
    const entries = {};
    for (const component of components) {
      for (const [key, value] of Object.entries(component)) {
        if (key === 'target') {
          for (const [target, file] of Object.entries(value)) {
            if (!path.isAbsolute(file) || !fs.existsSync(file)) continue;
            const entry = `${component.namespace}-target-${target}`;
            entries[entry] = file;
          }
        } else if (typeof value === 'string' && path.isAbsolute(value) && fs.existsSync(value)) {
          const entry = `${component.namespace}-${key}`;
          entries[entry] = value;
        }
      }
    }
    console.log(`编译 ${path.basename(manifestPath)} @${version}`);
    await compile({ edit }, output);
    await compile({ rt, ...entries }, output);
    const runtimeMap = {};
    for (const { namespace, version } of components) {
      const entry = `${namespace}-runtime`;
      if (!entries[entry]) continue;
      const code = fs.readFileSync(path.join(output, `${entry}.js`), 'utf8');
      runtimeMap[`${namespace}@${version}`] = {
        runtime: encodeURIComponent(`(function(){${code}\nreturn MybricksComDef.default;})()`),
        version
      };
    }
    fs.writeFileSync(path.join(output, 'rtCom.js'), JSON.stringify(runtimeMap));
    // Only replace the previous build after the new one is complete.
    const previous = path.join(temp, 'previous-dist');
    if (fs.existsSync(dist)) fs.renameSync(dist, previous);
    try {
      fs.renameSync(output, dist);
    } catch (error) {
      if (fs.existsSync(previous)) fs.renameSync(previous, dist);
      throw error;
    }
    console.log(`编译产物已保存至 ${dist}`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

build().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
