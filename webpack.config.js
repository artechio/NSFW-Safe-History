const path = require('path');
const webpack = require('webpack');
const CopyPlugin = require('copy-webpack-plugin');

// `webpack --env e2e` makes a test build in dist-e2e/ with a classifier hook the end-to-end
// tests use to get a positive result. The normal build (dist/) has the hook compiled out.
module.exports = (env = {}) => {
  const e2e = Boolean(env.e2e);
  const outDir = e2e ? 'dist-e2e' : 'dist';
  const patterns = [
    { from: 'manifest.json', to: 'manifest.json' },
    { from: '_locales', to: '_locales' },
    { from: 'offscreen.html', to: 'offscreen.html' },
    { from: 'safe.html', to: 'safe.html' },
    { from: 'content.css', to: 'content.css' },
    // Icon sources and spare sets stay in the repo (npm run generate-icons) but aren't shipped.
    { from: 'assets', to: 'assets', globOptions: { ignore: ['**/assets/style.css', '**/assets/icon.png', '**/assets/icon.svg', '**/assets/icon-red.png', '**/assets/icons/**'] } },
    { from: 'node_modules/nsfwjs/dist/browser/nsfwjs.min.js', to: 'assets/vendor/nsfwjs.min.js' }
  ];
  if (e2e) {
    // Reuse the popup and settings pages from the normal build.
    patterns.push({ from: 'dist/*.html', to: '[name][ext]', globOptions: { ignore: ['**/offscreen.html', '**/safe.html'] } });
    patterns.push({ from: 'dist/popup.js', to: 'popup.js' });
    patterns.push({ from: 'dist/options.js', to: 'options.js' });
    patterns.push({ from: 'dist/ui-chunks', to: 'ui-chunks' });
    // The pages' stylesheet too, so the UI tests see the real layout.
    patterns.push({ from: 'dist/assets/ui', to: 'assets/ui' });
  }

  return {
    mode: 'production',
    devtool: false,
    entry: {
      background: './src/background.js',
      contentScript: './src/contentScript.js',
      offscreen: './src/offscreen.js',
      safe: './src/safe.js'
    },
    output: {
      path: path.resolve(__dirname, outDir),
      filename: '[name].js',
      clean: true
    },
    optimization: {
      splitChunks: false,
      runtimeChunk: false
    },
    plugins: [
      new webpack.DefinePlugin({ __E2E__: JSON.stringify(e2e) }),
      new CopyPlugin({ patterns })
    ]
  };
};
