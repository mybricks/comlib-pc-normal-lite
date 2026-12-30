const fs = require('fs');
const path = require('path');
const webpack = require('webpack');
const TerserPlugin = require(require.resolve('terser-webpack-plugin', {
  paths: [path.dirname(require.resolve('webpack'))]
}));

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

function getWebpackConfig({ entry, outputPath, externals = [] }, webpackMergeConfig) {
  const rules = [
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

  // 编辑态使用默认的 Less 规则。
  const mergeRules = (webpackMergeConfig.module?.rules || []).filter(({ test }) => {
    return !test.toString().includes('.less');
  });

  return merge({...webpackMergeConfig, module: {...webpackMergeConfig.module, rules: mergeRules }}, {
    context: root,
    mode: 'production',
    entry,
    output: {
      path: outputPath,
      filename: 'edit.js',
      // 将异步模块合并到 edit.js。
      asyncChunks: false,
      libraryTarget: 'umd',
      library: 'MybricksComDef'
    },
    optimization: {
      splitChunks: false,
      runtimeChunk: false,
      minimizer: [new TerserPlugin({
        extractComments: false,
        terserOptions: { compress: { passes: 2 } }
      })]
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
    const { editCode } = generate({
      name, version, mybricksJsonPath: manifestPath
    }, { useTestComponentLibrary: false, collectionStyleTags: true });
    const edit = path.join(temp, 'edit.js');
    fs.writeFileSync(edit, editCode);
    console.log(`编译 ${path.basename(manifestPath)} @${version}`);
    await compile({ edit }, output);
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
