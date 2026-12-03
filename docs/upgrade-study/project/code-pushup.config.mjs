import jsPackagesPlugin from '@code-pushup/js-packages-plugin';

export default {
  plugins: [await jsPackagesPlugin({ packageManager: 'npm', checks: ['outdated'], dependencyGroups: ['prod', 'dev'] })],
};
