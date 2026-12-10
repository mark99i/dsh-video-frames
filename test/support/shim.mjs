/**
 * Test-only module-resolution shim: the plugin imports `@deepseek-ai/dsh-*`
 * packages the Harness provides at runtime, which are absent from the plugin's
 * own `node_modules`. Mapping them to the installed Harness checkout keeps the
 * suite runnable without a symlinked dev hack; `test/manifest.test.js` proves
 * those imports are the only undeclared bare specifiers.
 *
 * Run with: node --import ./test/support/shim.mjs --test test/
 */

import { registerHooks } from 'node:module'

const DSH_INSTALL = process.env.DSH_TEST_INSTALL ?? '/usr/local/lib/node_modules/@deepseek-ai/dsh'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@deepseek-ai/dsh-')) {
      return { url: `file://${DSH_INSTALL}/node_modules/${specifier}/lib/index.js`, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
