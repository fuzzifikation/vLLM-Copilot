/**
 * @vscode/test-cli configuration for the Spike A extension-host rail.
 * Downloads a throwaway VS Code stable, loads THIS extension from out/
 * (extensionDevelopmentPath defaults to this file's directory), and runs the
 * compiled scenarios in test/e2e inside the real extension host with a fresh
 * profile under .vscode-test/. Kept out of `npm run build` on purpose.
 */
export default {
  tests: [
    {
      label: 'spike-a',
      files: 'out-e2e/**/*.e2e.js',
      // Empty scratch folder, not the repo: the suite opens a real window and
      // must not drag the entire workspace through the extension host. It lives
      // beside the downloaded editor under .vscode-test/ — already git-ignored,
      // already out of the VSIX — and NOT under temp/, which is worth keeping in
      // mind before renaming it: a security layer on the machine this rail runs
      // on refuses EVERY write whose path contains the substring "temp", and it
      // applies that to the editor process this rail launches (measured
      // 2026-12-17: repo root writable, `.vscode-test` writable, `temp/…` EPERM,
      // `%TEMP%` EPERM, a folder named anything else writable). Every scenario
      // here reads, so none of them noticed. A scenario that has to observe
      // something a product writes — a fixture, a prompt recording — needs this
      // folder to be writable, and on a `temp` path it fails before its first
      // assertion with an EPERM that reads like a product bug.
      workspaceFolder: '.vscode-test/e2e-workspace',
      launchArgs: ['--disable-workspace-trust', '--disable-updates'],
      // ui MUST be stated: @vscode/test-cli's runner defaults to 'tdd'
      // (suite/test), and a bdd file then dies with "describe is not defined"
      // (bit us 2026-10-05; the same trap reads like an ESM loader bug).
      // Same trap family: keep fixtures wire-accurate — a fixture that splits
      // a tool name "proved" a bug vLLM cannot produce (name is sent whole,
      // exactly once). The mock lying is worse than the mock missing.
      mocha: { ui: 'bdd', timeout: 240000 },
    },
  ],
};
